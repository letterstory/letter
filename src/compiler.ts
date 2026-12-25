import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_VISITOR_SCRIPT_URL,
  VISITOR_KEY_RE,
  type CustomActionConfig,
  type ResolvedAgentSiteConfig,
} from "./config.js";
import { detectSourceDrift, type AgentSiteManifest, type DriftReport, type ManifestPageEntry } from "./drift.js";
import { dropRepeatedChrome } from "./sources/chrome.js";
import { crawlDynamicRoutes, crawlPublicSite, type RenderPage, type ThinPage } from "./sources/crawl.js";
import { fetchEvidenceSources } from "./sources/evidence.js";
import { extractOpenApiSources } from "./sources/openapi.js";
import { loadCuratedOverrides } from "./sources/overrides.js";
import { parsePublicOrigin } from "./sources/detect.js";
import { extractRepoSources, sha256, type DynamicRoute, type SourceDocument } from "./sources/repo.js";
import { applyBrandOverride, DEFAULT_BRAND_KIT, extractBrandKit, type BrandKit } from "./sources/brand.js";
import { DESIGNED_PAGE, PLAIN_PAGE } from "./home.js";
import { buildAgentSitePage, buildPlainPage, type AgentSitePageInput, type ExampleAnswer, type PageEntry } from "./page.js";
import { answerQuestion } from "./runtime/ask.js";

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
  /** The brand kit the page was themed with (also written as brand.json). */
  brand?: BrandKit;
  /** Live-site pages whose raw HTML had almost no text, and whether a rendered read filled them. */
  thinPages?: ThinPage[];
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

/** Paths `buildDiscoveryFiles` writes. They are served before any twin, so no twin may take one. */
const DISCOVERY_PATHS = [
  "llms.txt",
  "agents.md",
  "openapi.json",
  ".well-known/mcp.json",
  "mcp/server-card",
  ".well-known/ai-catalog.json",
  ".well-known/poppy.json",
  "sitemap.xml",
];

/** A page's twin path; a page whose twin would be a discovery file's (/agents → /agents.md) takes /agents/index.md. */
function twinPath(route: string, discovery: readonly string[] = DISCOVERY_PATHS): string {
  const p = routeToMarkdownPath(route);
  return discovery.includes(p.replace(/^pages\//, "")) ? `pages/${route.replace(/^\/+|\/+$/g, "")}/index.md` : p;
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
  summary?: string,
): Record<string, string> {
  const agentOrigin = `https://${config.agentHost}`;

  const llmsTxt = [
    `# ${config.name}`,
    ``,
    `> ${summary?.replace(/\s+/g, " ").trim() || `Agent-native site for ${config.siteUrl}`}`,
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

  const escapeXml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  const sitemapRoutes = ["/", ...pages.map((p) => p.route).filter((r) => r !== "/")];
  const sitemapXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    sitemapRoutes.map((route) => `<url><loc>${escapeXml(`${agentOrigin}${route}`)}</loc></url>`).join("\n") +
    "\n</urlset>\n";

  return {
    "llms.txt": llmsTxt,
    "agents.md": agentsMd,
    "openapi.json": openApi,
    ".well-known/mcp.json": mcpJson,
    "mcp/server-card": serverCard,
    ".well-known/ai-catalog.json": aiCatalog,
    ".well-known/poppy.json": poppyJson,
    "sitemap.xml": sitemapXml,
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

/** Questions a visitor might ask any site; the ones this site answers best become the page's example chips. */
function candidateQuestions(name: string, pages: Array<Pick<ManifestPageEntry, "route" | "title">>): string[] {
  const qs = [
    `What is ${name}?`,
    `How much does ${name} cost?`,
    `How do I get started with ${name}?`,
    `Who uses ${name}?`,
    `Does ${name} have an API?`,
    `Is ${name} secure?`,
    `What does ${name} integrate with?`,
    `How do I contact ${name}?`,
    `Is there a free trial?`,
    `What's new at ${name}?`,
    `Is ${name} open source?`,
    `Where is the documentation?`,
  ];
  const topics: Array<[RegExp, string]> = [
    [/pricing|plans/i, `How much does ${name} cost?`],
    [/security|trust|compliance/i, `Is ${name} SOC 2 compliant?`],
    [/integration/i, `What integrations does ${name} have?`],
    [/customer|case stud/i, `Which companies use ${name}?`],
    [/changelog|release/i, `What changed recently in ${name}?`],
    [/careers|jobs/i, `Is ${name} hiring?`],
    [/about|company/i, `Who is behind ${name}?`],
    [/docs|documentation|guide/i, `How do I set up ${name}?`],
  ];
  const titles = pages.map((p) => `${p.title} ${p.route}`).join("\n");
  for (const [re, q] of topics) if (re.test(titles) && !qs.includes(q)) qs.push(q);
  return qs;
}

function readsAsProse(quote: string): boolean {
  const words = quote.split(/\s+/).filter(Boolean);
  if (words.length < 5 || words.length > 80) return false;
  const capitalized = words.filter((w) => /^[A-Z0-9$]/.test(w)).length;
  return capitalized / words.length < 0.45 && /[.!?:)]$/.test(quote.trim());
}

/** Up to three example questions: the best-answered ones, plus one the site can't answer when fewer than three are. */
async function pickExamples(
  name: string,
  pages: Array<Pick<ManifestPageEntry, "route" | "title">>,
  passages: PassageRecord[],
): Promise<Array<{ question: string; answer: ExampleAnswer }>> {
  const scored: Array<{ question: string; answer: ExampleAnswer; score: number; top: string }> = [];
  const unanswered: string[] = [];
  const candidates = candidateQuestions(name, pages);
  const nameWords = new Set(name.toLowerCase().split(/\W+/));
  for (const [idx, question] of candidates.entries()) {
    const r = await answerQuestion({ question, passages });
    // Only quotes that read as sentences: a table or nav dump is a poor first impression.
    const citations = r.citations
      .filter((c) => readsAsProse(c.quote))
      .slice(0, 3)
      .map((c) => ({ route: c.route, title: c.title, canonicalUrl: c.canonicalUrl, quote: c.quote }));
    if (r.outcome !== "answered" || r.citations.length === 0) {
      unanswered.push(question);
      continue;
    }
    if (citations.length === 0) continue;
    const routes = new Set(citations.map((c) => c.route)).size;
    const quoteLen = citations[0].quote.length;
    // A source page named for the question (pricing for "cost") is the answer people expect.
    const terms = question.toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !nameWords.has(w) && !/^(what|does|have|there|with|where|which)$/.test(w)) ?? [];
    const topic = `${citations[0].title} ${citations[0].route}`.toLowerCase();
    const onTopic = terms.some((t) => topic.includes(t.slice(0, 5))) || (/cost|price/.test(question.toLowerCase()) && /pric|plan/.test(topic));
    const score =
      citations.length + routes * 0.5 + (quoteLen >= 60 && quoteLen <= 320 ? 1 : 0) + (onTopic ? 2 : 0) + (candidates.length - idx) * 0.05;
    scored.push({ question, answer: { outcome: "answered", citations }, score, top: citations[0].route + citations[0].quote.slice(0, 40) });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked: Array<{ question: string; answer: ExampleAnswer }> = [];
  const seenTop = new Set<string>();
  for (const s of scored) {
    if (picked.length >= 3) break;
    if (seenTop.has(s.top)) continue;
    seenTop.add(s.top);
    picked.push({ question: s.question, answer: s.answer });
  }
  // The first example is shown answered on load, so an unanswered one only ever follows an answered one.
  if (picked.length > 0 && picked.length < 3 && unanswered.length) picked.push({ question: unanswered[0], answer: { outcome: "not_in_sources", citations: [] } });
  return picked;
}

/**
 * The Agent Site's two pages (plain `index.html` and designed `preview.html`, see home.ts) with their Markdown twins and
 * passages, for a host that publishes Agent Sites from pages it already holds (Letter's app) rather than from a repo or
 * a crawl: the same pages, twins and passages `compileAgentSite` writes. The plain page is left out when the host
 * already writes its own (`index.html` in `taken`).
 * A doc's twin is at its route (`pages/<route>.md`) unless it names its own `markdownPath`, and is left out when that
 * path is in `taken` (a file the host already serves there) or is a discovery file's. With no `examples`, they are picked from the passages as
 * the CLI picks them. No network.
 */
export async function buildPageBundle(input: {
  name: string;
  siteUrl: string;
  agentHost: string;
  kit: BrandKit;
  docs: Array<SourceDocument & { markdownPath?: string }>;
  examples?: Array<{ question: string; answer: ExampleAnswer }>;
  discovery: string[];
  links?: AgentSitePageInput["links"];
  claimable?: boolean;
  taken?: ReadonlySet<string>;
}): Promise<{ files: Record<string, string>; passages: PassageRecord[] }> {
  const files: Record<string, string> = {};
  const passages: PassageRecord[] = [];
  const pages: PageEntry[] = [];
  const seen = new Set<string>();
  for (const doc of [...input.docs].sort((a, b) => a.route.localeCompare(b.route))) {
    const mdPath = doc.markdownPath ?? twinPath(doc.route, input.discovery);
    const served = mdPath.replace(/^pages\//, "");
    // A discovery file's address (/agents.md) is served before any twin, so a twin named there would open the wrong file.
    if (seen.has(doc.route) || input.taken?.has(served) || input.taken?.has(mdPath) || input.discovery.includes(served)) continue;
    seen.add(doc.route);
    files[mdPath] = doc.markdown;
    pages.push({
      route: doc.route,
      title: doc.title,
      markdownPath: mdPath,
      canonicalUrl: doc.canonicalUrl,
      words: doc.markdown.split(/\s+/).filter(Boolean).length,
    });
    passages.push(...splitIntoPassages(doc));
  }
  const examples = input.examples?.length ? input.examples : await pickExamples(input.name, pages, passages);
  const page = {
    name: input.name,
    siteUrl: input.siteUrl,
    pages,
    examples,
    discovery: input.discovery,
    ...(input.links ? { links: input.links } : {}),
  };
  files[DESIGNED_PAGE] = buildAgentSitePage({
    ...page,
    agentHost: input.agentHost,
    kit: input.kit,
    ...(input.claimable === false ? { claimable: false } : {}),
  });
  if (!input.taken?.has(PLAIN_PAGE)) files[PLAIN_PAGE] = buildPlainPage(page);
  files["index/passages.json"] = JSON.stringify(passages);
  return { files, passages };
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
  /** Reads a live-site page whose raw HTML is thin as a browser renders it (the CLI's hosted read when signed in). */
  renderPage?: RenderPage;
}): Promise<CompiledBundle> {
  const { config, rootDir } = options;
  const thinPages: ThinPage[] = [];
  const crawlLive = () =>
    crawlPublicSite({
      siteUrl: config.siteUrl,
      maxPages: config.maxPages,
      fetchImpl: options.fetchImpl,
      renderPage: options.renderPage,
      onThinPage: (page) => thinPages.push(page),
    });
  let primaryDocs: SourceDocument[];
  let openApiTools: CustomActionConfig[] = [];
  let source = config.source;
  const skipLive = options.offline || (!options.fetchImpl && process.env.LETTER_PAGE_FETCH === "0");
  if (config.source === "repo") {
    const dynamicRoutes: DynamicRoute[] = [];
    const repoDocs = await extractRepoSources({
      rootDir,
      siteUrl: config.siteUrl,
      contentDirs: config.contentDirs,
      openApi: { enabled: false },
      dynamicRoutes,
    });
    const openApiResult = await extractOpenApiSources({
      rootDir,
      siteUrl: config.siteUrl,
      openApi: config.openApi,
    });
    const seenRoutes = new Set(repoDocs.map((d) => d.route));
    primaryDocs = [...repoDocs, ...openApiResult.docs.filter((d) => !seenRoutes.has(d.route))];
    // `[slug]` pages have no text in the repo: read them from the live site. LETTER_PAGE_FETCH=0 skips it (tests).
    if (dynamicRoutes.length > 0 && !skipLive) {
      const live = await crawlDynamicRoutes({
        siteUrl: config.siteUrl,
        routes: dynamicRoutes,
        skipRoutes: new Set(primaryDocs.map((d) => d.route)),
        maxPages: Math.max(0, config.maxPages - primaryDocs.length),
        fetchImpl: options.fetchImpl,
      }).catch(() => []);
      primaryDocs.push(...live);
    }
    openApiTools = openApiResult.tools;
  } else {
    if (options.offline) {
      throw new Error("Cannot crawl public site when offline: true; use checkManifestEvidence or run `letter build` first.");
    }
    primaryDocs = await crawlLive();
  }
  // Lines most pages share (footer, sign-up form, repeated calls to action) are kept once, not on every page.
  primaryDocs = dropRepeatedChrome(primaryDocs);

  const overrides = await loadCuratedOverrides({
    rootDir,
    overridesDir: config.overridesDir,
    siteUrl: config.siteUrl,
  });
  // No public pages in the repo (a Shopify theme, a Worker, a login-only or browser-rendered app): read the live site.
  // A failed crawl fails the build, as in crawl mode, so a redeploy never drops the published live-site pages.
  if (source === "repo" && primaryDocs.length === 0 && !skipLive && parsePublicOrigin(config.siteUrl)) {
    primaryDocs = dropRepeatedChrome(
      await crawlLive(),
    );
    source = "crawl";
  }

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
    const mdPath = twinPath(doc.route);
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
  // The llms.txt summary is the homepage's own description, when it has one.
  const discovery = buildDiscoveryFiles(config, pages, actions, mergedByRoute.get("/")?.description ?? primaryDocs.find((d) => d.route === "/")?.description);
  Object.assign(files, discovery);
  const brand = await brandKitFor(config, options);
  files["brand.json"] = JSON.stringify(brand, null, 2);
  const wordsByRoute = new Map(sortedDocs.map((d) => [d.route, d.markdown.split(/\s+/).filter(Boolean).length]));
  const pageEntries: PageEntry[] = pages.map((p) => ({
    route: p.route,
    title: p.title,
    markdownPath: p.markdownPath,
    canonicalUrl: p.canonicalUrl,
    words: wordsByRoute.get(p.route) ?? 0,
  }));
  const page = {
    name: config.name,
    siteUrl: config.siteUrl,
    pages: pageEntries,
    examples: await pickExamples(config.name, pages, passages),
    discovery: Object.keys(discovery),
  };
  // Both pages ship; where the site is served picks one (home.ts): the designed page only on the preview link.
  files[DESIGNED_PAGE] = buildAgentSitePage({
    ...page,
    agentHost: config.agentHost,
    kit: brand,
    ...(config.visitorKey ? { visitorScriptTag: buildVisitorScriptTag(config.visitorKey) } : {}),
  });
  files[PLAIN_PAGE] = buildPlainPage(page);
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
    source,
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

  // One page reported once, however many addresses it was reached by.
  const thin = [...new Map(thinPages.map((p) => [p.url, p])).values()];
  return { manifest, files, passages, drift, brand, thinPages: thin };
}

/**
 * The site's brand kit, read from its homepage, with `brand:` from the config over it. Offline builds and
 * LETTER_BRAND_FETCH=0 skip the fetch and use the default kit (still with the config's overrides).
 */
async function brandKitFor(
  config: ResolvedAgentSiteConfig,
  options: { offline?: boolean; fetchImpl?: typeof fetch },
): Promise<BrandKit> {
  if (config.brand === false) return applyBrandOverride(DEFAULT_BRAND_KIT, false);
  const skip = options.offline || process.env.LETTER_BRAND_FETCH === "0";
  const found = skip
    ? structuredClone(DEFAULT_BRAND_KIT)
    : await extractBrandKit({ siteUrl: config.siteUrl, name: config.name, fetchImpl: options.fetchImpl }).catch(() => structuredClone(DEFAULT_BRAND_KIT));
  return applyBrandOverride(found, config.brand);
}
