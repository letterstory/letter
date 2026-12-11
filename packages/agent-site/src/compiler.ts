import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_VISITOR_SCRIPT_URL,
  VISITOR_KEY_RE,
  type CustomActionConfig,
  type ResolvedAgentSiteConfig,
} from "./config.js";
import { detectSourceDrift, type AgentSiteManifest, type DriftReport, type ManifestPageEntry } from "./drift.js";
import { crawlPublicSite } from "./sources/crawl.js";
import { fetchEvidenceSources } from "./sources/evidence.js";
import { extractOpenApiSources } from "./sources/openapi.js";
import { loadCuratedOverrides } from "./sources/overrides.js";
import { extractRepoSources, sha256, type SourceDocument } from "./sources/repo.js";

export interface PassageRecord {
  id: string;
  route: string;
  title: string;
  canonicalUrl: string;
  owner: "generated" | "curated" | "evidence";
  origin?: "website" | "curated" | "evidence";
  sourceHash?: string;
  evidenceHash?: string;
  signedAt?: string;
  expiresAt?: string;
  verified?: boolean;
  text: string;
}

export interface CompiledBundle {
  manifest: AgentSiteManifest;
  files: Record<string, string>;
  passages: PassageRecord[];
  drift: DriftReport;
}

const BUILTIN_ACTIONS = [
  {
    name: "ask",
    description: "Answer a question strictly from this site's published pages and curated answers, with exact citations.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Question to answer from the site." },
      },
      required: ["query"],
    },
  },
  {
    name: "send_feedback",
    description: "Report missing information, broken links, or agent friction on this site.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Feedback details." },
        path: { type: "string", description: "Optional page path." },
      },
      required: ["message"],
    },
  },
];

function routeToMarkdownPath(route: string): string {
  if (route === "/") return "pages/index.md";
  if (route === "/index") return "pages/index/index.md";
  return `pages/${route.replace(/^\/+|\/+$/g, "")}.md`;
}

function splitIntoPassages(doc: SourceDocument, maxChars = 900): PassageRecord[] {
  const blocks = doc.markdown
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const passages: PassageRecord[] = [];
  let buf = "";
  let idx = 0;

  const flush = () => {
    const text = buf.trim();
    if (!text) return;
    const origin =
      doc.origin ?? (doc.owner === "curated" ? "curated" : doc.owner === "evidence" ? "evidence" : "website");
    passages.push({
      id: `${doc.route}#p${idx++}`,
      route: doc.route,
      title: doc.title,
      canonicalUrl: doc.canonicalUrl,
      owner: doc.owner,
      origin,
      sourceHash: doc.sourceHash,
      ...(doc.evidenceHash ? { evidenceHash: doc.evidenceHash } : {}),
      ...(doc.signedAt ? { signedAt: doc.signedAt } : {}),
      ...(doc.expiresAt ? { expiresAt: doc.expiresAt } : {}),
      ...(doc.verified !== undefined ? { verified: doc.verified } : {}),
      text,
    });
    buf = "";
  };

  for (const block of blocks) {
    if (buf.length + block.length + 2 > maxChars && buf.length > 0) {
      flush();
    }
    buf = buf ? `${buf}\n\n${block}` : block;
  }
  flush();
  return passages;
}

function mergeActionSchemas(
  configActions: CustomActionConfig[],
  openApiTools: CustomActionConfig[],
): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> = [];
  for (const a of [...BUILTIN_ACTIONS, ...configActions, ...openApiTools]) {
    if (seen.has(a.name)) continue;
    seen.add(a.name);
    out.push({ name: a.name, description: a.description, inputSchema: a.inputSchema });
  }
  return out;
}

function buildDiscoveryFiles(
  config: ResolvedAgentSiteConfig,
  pages: ManifestPageEntry[],
  actions: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>,
): Record<string, string> {
  const agentOrigin = `https://${config.agentHost}`;

  const llmsTxt = [
    `# ${config.name}`,
    ``,
    `> Agent-native site for ${config.siteUrl}`,
    ``,
    `## Ask`,
    `- GET ${agentOrigin}/ask?q=<url-encoded-question>`,
    `- POST ${agentOrigin}/ask  {"query":{"text":"What does ${config.name} offer?"}}`,
    `- MCP (Streamable HTTP): ${agentOrigin}/mcp`,
    ``,
    `## Pages`,
    ...pages.map((p) => `- [${p.title}](${agentOrigin}/${p.markdownPath.replace(/^pages\//, "")}): ${p.canonicalUrl}`),
    ``,
  ].join("\n");

  const agentsMd = [
    `# ${config.name} — Agent Guide`,
    ``,
    `- Canonical site: ${config.siteUrl}`,
    `- Agent site: ${agentOrigin}`,
    `- Grounded Q&A: \`${agentOrigin}/ask?q=...\``,
    `- MCP server: \`${agentOrigin}/mcp\``,
    `- Available tools: ${actions.map((a) => `\`${a.name}\``).join(", ")}`,
    ``,
  ].join("\n");

  const mcpJson = JSON.stringify(
    {
      name: config.name,
      url: `${agentOrigin}/mcp`,
      transport: "streamable-http",
      tools: actions.map((a) => a.name),
    },
    null,
    2,
  );

  const serverCard = JSON.stringify(
    {
      serverInfo: { name: config.name, version: "1.0.0" },
      endpoint: `${agentOrigin}/mcp`,
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
    },
    null,
    2,
  );

  const openApi = JSON.stringify(
    {
      openapi: "3.1.0",
      info: { title: `${config.name} Agent API`, version: "1.0.0" },
      servers: [{ url: agentOrigin }],
      paths: {
        "/ask": {
          get: {
            summary: "Ask a grounded question",
            parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Grounded answer" } },
          },
          post: {
            summary: "Ask a grounded question (NLWeb compatible)",
            responses: { "200": { description: "NLWeb v0.55 grounded response" } },
          },
        },
        "/mcp": {
          post: {
            summary: "Streamable HTTP MCP endpoint",
            responses: { "200": { description: "JSON-RPC 2.0 response" } },
          },
        },
      },
    },
    null,
    2,
  );

  const aiCatalog = JSON.stringify(
    {
      version: "1.0",
      site: config.siteUrl,
      agentOrigin,
      endpoints: {
        ask: `${agentOrigin}/ask`,
        mcp: `${agentOrigin}/mcp`,
        llms: `${agentOrigin}/llms.txt`,
        openapi: `${agentOrigin}/openapi.json`,
      },
    },
    null,
    2,
  );

  const poppyJson = JSON.stringify(
    {
      name: config.name,
      origin: config.siteUrl,
      agent_origin: agentOrigin,
      mcp: `${agentOrigin}/mcp`,
      ask: `${agentOrigin}/ask`,
      llms_txt: `${agentOrigin}/llms.txt`,
    },
    null,
    2,
  );

  return {
    "llms.txt": llmsTxt,
    "agents.md": agentsMd,
    "openapi.json": openApi,
    ".well-known/mcp.json": mcpJson,
    "mcp/server-card": serverCard,
    ".well-known/ai-catalog.json": aiCatalog,
    ".well-known/poppy.json": poppyJson,
  };
}

export const VISITORS_TAG_WAIT_MS = 300;

/**
 * Builds the canonical non-blocking Letter visitor script loader (`lettervisit.com/v.js`)
 * for inclusion in `<head>`. Matches Letterstory's `visitorsSnippet` contract so site
 * verification and A/B test pre-paint guards work identically.
 */
export function buildVisitorScriptTag(visitorKey: string, scriptUrl = DEFAULT_VISITOR_SCRIPT_URL): string {
  const key = typeof visitorKey === "string" ? visitorKey.trim() : "";
  if (!VISITOR_KEY_RE.test(key)) {
    throw new Error("Invalid Letter visitor key; expected a Letter publishable key (e.g. lv_pub_...)");
  }
  let parsed: URL;
  try {
    parsed = new URL(scriptUrl);
  } catch {
    throw new Error(`Invalid Letter visitor script URL: "${scriptUrl}"`);
  }
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]"))
  ) {
    throw new Error(`Refusing insecure visitor script URL: "${scriptUrl}"`);
  }
  parsed.searchParams.set("k", key);
  const src = parsed.toString();
  const k = JSON.stringify(key);
  return (
    `<script>(function(w,d){var h=null;` +
    `try{var l=w.localStorage,p=JSON.parse(l.getItem("lv:vp:"+${k})||"[]"),` +
    `q=(location.pathname||"/").replace(/\\/{2,}/g,"/").replace(/(.)\\/+$/,"$1");` +
    `if(p.indexOf(q)>=0){w.__lvHeld=1;` +
    `h=d.createElement("style");h.textContent="html{opacity:0!important}";d.head.appendChild(h)}` +
    `}catch(e){}` +
    `w.__lvReveal=function(){if(h&&h.parentNode)h.parentNode.removeChild(h);h=null};` +
    `setTimeout(function(){if(h)w.__lvLate=1;w.__lvReveal()},${VISITORS_TAG_WAIT_MS});` +
    `var s=d.createElement("script");s.src=${JSON.stringify(src)};s.async=true;s.setAttribute("data-key",${k});` +
    `s.onerror=w.__lvReveal;d.head.appendChild(s)})(window,document)</script>`
  );
}

function buildDirectoryHtml(config: ResolvedAgentSiteConfig, pages: ManifestPageEntry[]): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const listItems = pages
    .map((p) => `<li><a href="/${esc(p.markdownPath.replace(/^pages\//, ""))}">${esc(p.title)}</a> (${esc(p.route)})</li>`)
    .join("\n");
  const visitorScriptLine = config.visitorKey ? `\n${buildVisitorScriptTag(config.visitorKey)}` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(config.name)} — Agent Site</title>
<link rel="canonical" href="${esc(config.siteUrl)}">${visitorScriptLine}
</head>
<body>
<h1>${esc(config.name)}</h1>
<p>Ask a question: <code>GET /ask?q=your+question</code> or connect MCP at <code>/mcp</code>.</p>
<ul>
${listItems}
</ul>
<script>
if (typeof navigator !== "undefined" && navigator.modelContext && typeof navigator.modelContext.registerTool === "function") {
  navigator.modelContext.registerTool({
    name: "ask",
    description: "Ask a grounded question about ${esc(config.name)}",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    execute: async ({ query }) => {
      const res = await fetch("/ask?via=webmcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: { text: query } }),
      });
      return res.json();
    },
  });
}
</script>
</body>
</html>
`;
}

export async function compileAgentSite(options: {
  config: ResolvedAgentSiteConfig;
  rootDir: string;
  writeToDisk?: boolean;
  fetchImpl?: typeof fetch;
  /** Skip all network fetches (including signed Evidence) when true. */
  offline?: boolean;
  /** Override Evidence fail-closed signature verification (e.g. false during `letter check`). */
  failClosedEvidence?: boolean;
}): Promise<CompiledBundle> {
  const { config, rootDir } = options;
  let primaryDocs: SourceDocument[];
  let openApiTools: CustomActionConfig[] = [];
  if (config.source === "repo") {
    const repoDocs = await extractRepoSources({
      rootDir,
      siteUrl: config.siteUrl,
      contentDirs: config.contentDirs,
      openApi: { enabled: false },
    });
    const openApiResult = await extractOpenApiSources({
      rootDir,
      siteUrl: config.siteUrl,
      openApi: config.openApi,
    });
    const seenRoutes = new Set(repoDocs.map((d) => d.route));
    primaryDocs = [...repoDocs, ...openApiResult.docs.filter((d) => !seenRoutes.has(d.route))];
    openApiTools = openApiResult.tools;
  } else {
    if (options.offline) {
      throw new Error("Cannot crawl public site when offline: true; use checkManifestEvidence or run `letter build` first.");
    }
    primaryDocs = await crawlPublicSite({
      siteUrl: config.siteUrl,
      maxPages: config.maxPages,
      fetchImpl: options.fetchImpl,
    });
  }

  const overrides = await loadCuratedOverrides({
    rootDir,
    overridesDir: config.overridesDir,
    siteUrl: config.siteUrl,
  });

  const evidenceDocs: SourceDocument[] =
    config.evidence && !options.offline
      ? await fetchEvidenceSources({
          config: config.evidence,
          siteUrl: config.siteUrl,
          fetchImpl: options.fetchImpl,
          failClosed: options.failClosedEvidence,
        })
      : [];

  // Load previous manifest (if present) for drift reporting.
  let previousManifest: AgentSiteManifest | null = null;
  const outDirAbs = path.resolve(rootDir, config.outDir);
  try {
    const rawPrev = await readFile(path.join(outDirAbs, "manifest.json"), "utf8");
    previousManifest = JSON.parse(rawPrev) as AgentSiteManifest;
  } catch {
    previousManifest = null;
  }

  const drift = detectSourceDrift({
    primaryDocs,
    overrides,
    evidenceDocs,
    evidenceFetched: Boolean(config.evidence && !options.offline),
    previousManifest,
  });

  // Merge: curated overrides beat primary docs, and signed Evidence takes highest trust provenance.
  const mergedByRoute = new Map<string, SourceDocument>();
  for (const doc of primaryDocs) mergedByRoute.set(doc.route, doc);
  for (const ov of overrides) mergedByRoute.set(ov.route, ov);
  for (const ev of evidenceDocs) mergedByRoute.set(ev.route, ev);

  const sortedDocs = [...mergedByRoute.values()].sort((a, b) => a.route.localeCompare(b.route));
  const files: Record<string, string> = {};
  const pages: ManifestPageEntry[] = [];
  const passages: PassageRecord[] = [];

  for (const doc of sortedDocs) {
    const mdPath = routeToMarkdownPath(doc.route);
    files[mdPath] = doc.markdown;
    const origin =
      doc.origin ?? (doc.owner === "curated" ? "curated" : doc.owner === "evidence" ? "evidence" : "website");
    pages.push({
      route: doc.route,
      title: doc.title,
      markdownPath: mdPath,
      canonicalUrl: doc.canonicalUrl,
      owner: doc.owner,
      origin,
      sourceRef: doc.sourceRef,
      sourceHashes: doc.sourceHashes ?? { [doc.sourceRef]: doc.sourceHash },
      ...(doc.basedOnHashes ? { basedOnHashes: doc.basedOnHashes } : {}),
      ...(doc.owner === "evidence" || doc.verified !== undefined ? { verified: Boolean(doc.verified) } : {}),
      ...(doc.signedAt ? { signed_at: doc.signedAt } : {}),
      ...(doc.expiresAt ? { expires_at: doc.expiresAt } : {}),
      ...(doc.evidenceHash ? { evidence_hash: doc.evidenceHash } : {}),
    });
    passages.push(...splitIntoPassages(doc));
  }

  const actions = mergeActionSchemas(config.actions, openApiTools);
  const discovery = buildDiscoveryFiles(config, pages, actions);
  Object.assign(files, discovery);
  files["index.html"] = buildDirectoryHtml(config, pages);
  files["index/passages.json"] = JSON.stringify(passages);

  const bundleHash = sha256(
    Object.keys(files)
      .sort()
      .map((k) => `${k}:${sha256(files[k])}`)
      .join("\n"),
  );

  const manifest: AgentSiteManifest = {
    version: 1,
    name: config.name,
    siteUrl: config.siteUrl,
    agentHost: config.agentHost,
    source: config.source,
    builtAt: new Date().toISOString(),
    bundleHash,
    pages,
    discovery: Object.keys(discovery).sort(),
    actions,
    passthroughPrefixes: config.passthroughPrefixes,
  };
  files["manifest.json"] = JSON.stringify(manifest, null, 2);

  if (options.writeToDisk !== false) {
    for (const [relPath, content] of Object.entries(files)) {
      const target = path.resolve(outDirAbs, relPath);
      if (target !== outDirAbs && !target.startsWith(`${outDirAbs}${path.sep}`)) {
        throw new Error(`Refusing to write bundle file outside outDir: "${relPath}"`);
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
  }

  return { manifest, files, passages, drift };
}
