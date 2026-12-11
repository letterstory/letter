import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  answerQuestion,
  checkManifestEvidence,
  compileAgentSite,
  createJsonlEventStore,
  defaultAgentHost,
  resolveConfig,
} from "@letterstory/agent-site";
import { createNodeServer } from "@letterstory/agent-site/node";

const DEFAULT_API_URL = process.env.LETTER_API_URL || "https://app.letterstory.com";
const CONFIG_FILE = "letter.config.mjs";

function printHelp() {
  console.log(`letter — Open-source Agent Site CLI

Usage:
  letter init [url]              Create letter.config.mjs (repo mode or public URL crawl)
  letter build                   Compile .letter/dist (Markdown twins, discovery files, index)
  letter dev [--port 4321]       Run local Agent Site server (/ask, /mcp, Markdown twins)
  letter deploy [--target ...]   Deploy to Letter (default, zero-auth preview) or self-host (docker, node, worker, vercel)
  letter connect <domain>        Print DNS/CAA setup for a custom domain (e.g. letter.acme.com)
  letter test "<question>"       Test grounded /ask locally against the compiled bundle
  letter check [--offline]       Verify source-hash lineage and flag stale curated overrides offline
  letter login --key <ls_...>    Save a Letter API key to ~/.letter/config.json
`);
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const [k, inlineVal] = a.slice(2).split("=", 2);
      if (inlineVal !== undefined) {
        flags[k] = inlineVal;
      } else if (i + 1 < args.length && !args[i + 1].startsWith("--")) {
        flags[k] = args[++i];
      } else {
        flags[k] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function loadProjectConfig(cwd) {
  const configPath = path.join(cwd, CONFIG_FILE);
  try {
    await stat(configPath);
  } catch {
    throw new Error(`Missing ${CONFIG_FILE} in ${cwd}. Run \`letter init\` first.`);
  }
  const mod = await import(`${pathToFileURL(configPath).href}?t=${Date.now()}`);
  return resolveConfig(mod.default ?? mod.config);
}

async function readSavedAuth() {
  if (process.env.LETTER_API_KEY) {
    return { apiKey: process.env.LETTER_API_KEY, apiUrl: DEFAULT_API_URL };
  }
  try {
    const raw = await readFile(path.join(os.homedir(), ".letter", "config.json"), "utf8");
    const parsed = JSON.parse(raw);
    return { apiKey: parsed.apiKey || null, apiUrl: parsed.apiUrl || DEFAULT_API_URL };
  } catch {
    return { apiKey: null, apiUrl: DEFAULT_API_URL };
  }
}

async function cmdInit(cwd, positional, flags) {
  const maybeUrl = positional[0];
  const isCrawl = Boolean(maybeUrl && /^https?:\/\//i.test(maybeUrl));
  const siteUrl = isCrawl ? new URL(maybeUrl).origin : String(flags.url || "https://example.com");
  const name = String(flags.name || new URL(siteUrl).hostname.replace(/^www\./, ""));
  const agentHost = defaultAgentHost(siteUrl);

  const template = `export default {
  name: ${JSON.stringify(name)},
  siteUrl: ${JSON.stringify(siteUrl)},
  agentHost: ${JSON.stringify(agentHost)},
  source: ${JSON.stringify(isCrawl ? "crawl" : "repo")},
  contentDirs: ["docs", "content", "src/content", "pages", "src/pages", "app", "src/app"],
  overridesDir: "agent-site",
  outDir: ".letter/dist",
};
`;

  const outPath = path.join(cwd, CONFIG_FILE);
  if (!flags.force) {
    try {
      await stat(outPath);
      console.error(`${CONFIG_FILE} already exists. Pass --force to overwrite.`);
      return 1;
    } catch {
      // File does not exist; safe to create.
    }
  }
  await writeFile(outPath, template, "utf8");
  console.log(`Created ${CONFIG_FILE} (source: ${isCrawl ? "crawl" : "repo"}, agentHost: ${agentHost})`);
  return 0;
}

async function cmdBuild(cwd) {
  const config = await loadProjectConfig(cwd);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: true });
  console.log(
    `Built ${bundle.manifest.pages.length} page(s) and ${bundle.manifest.discovery.length} discovery files -> ${config.outDir} (hash: ${bundle.manifest.bundleHash.slice(0, 12)})`,
  );
  if (bundle.drift.staleOverrides.length > 0) {
    console.warn(`Warning: ${bundle.drift.staleOverrides.length} curated override(s) are stale. Run \`letter check\`.`);
  }
  return 0;
}

async function cmdCheck(cwd, flags = {}) {
  const config = await loadProjectConfig(cwd);
  if (flags.offline && config.source === "crawl") {
    const manifestPath = path.resolve(cwd, config.outDir, "manifest.json");
    try {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      if (!manifest || !Array.isArray(manifest.pages)) {
        console.error(`Invalid manifest at ${manifestPath}`);
        return 1;
      }
      const evidenceIssues = checkManifestEvidence(manifest);
      if (evidenceIssues.length > 0) {
        for (const issue of evidenceIssues) {
          console.error(
            `${issue.reason === "expired" ? "EXPIRED EVIDENCE" : "INVALID EVIDENCE SIGNATURE"}: ${issue.message}`,
          );
        }
        return 1;
      }
      console.log(`OK (offline): verified ${manifest.pages.length} built page(s) in ${config.outDir}/manifest.json.`);
      return 0;
    } catch {
      console.error(`OFFLINE CHECK FAILED: no built manifest found at ${manifestPath}. Run \`letter build\` first.`);
      return 1;
    }
  }
  const bundle = await compileAgentSite({
    config,
    rootDir: cwd,
    writeToDisk: false,
    offline: Boolean(flags.offline),
    failClosedEvidence: false,
  });
  if (bundle.drift.ok) {
    console.log(
      flags.offline
        ? "OK (offline): no source drift, stale curated overrides, or expired Evidence detected."
        : "OK: no source drift, stale curated overrides, or invalid/expired Evidence detected.",
    );
    return 0;
  }
  for (const s of bundle.drift.staleOverrides) {
    console.error(
      `STALE OVERRIDE: ${s.overrideRef} (route ${s.route}) cites ${s.sourceRef} at ${s.recordedHash.slice(0, 8)}, now ${s.currentHash.slice(0, 8)}`,
    );
  }
  for (const r of bundle.drift.missingRoutes) {
    console.error(`UNBUILT ROUTE: ${r} is not in the last built manifest`);
  }
  for (const c of bundle.drift.changedSources) {
    console.error(`CHANGED SOURCE: ${c} changed since last build`);
  }
  for (const issue of bundle.drift.evidenceIssues ?? []) {
    console.error(
      `${issue.reason === "expired" ? "EXPIRED EVIDENCE" : "INVALID EVIDENCE SIGNATURE"}: ${issue.message}`,
    );
  }
  return 1;
}

async function cmdTest(cwd, positional) {
  const question = positional.join(" ").trim();
  if (!question) {
    console.error('Usage: letter test "<question>"');
    return 1;
  }
  const config = await loadProjectConfig(cwd);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: false });
  const res = await answerQuestion({ question, passages: bundle.passages });
  console.log(JSON.stringify(res, null, 2));
  return res.outcome === "answered" ? 0 : 1;
}

async function cmdDev(cwd, flags) {
  const port = Number(flags.port || 4321);
  const host = String(flags.host || "127.0.0.1");
  const config = await loadProjectConfig(cwd);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: true });
  const store = createJsonlEventStore(path.join(cwd, ".letter", "events.jsonl"));
  const server = createNodeServer({ bundle, eventStore: store });
  await new Promise((resolve) => server.listen(port, host, resolve));
  console.log(`Agent Site dev server listening at http://${host}:${port}`);
  console.log(`  GET  http://${host}:${port}/llms.txt`);
  console.log(`  GET  http://${host}:${port}/ask?q=hello`);
  console.log(`  POST http://${host}:${port}/mcp`);
  return 0;
}

export function buildDeployPayload(config, bundle) {
  const domain = new URL(config.siteUrl).hostname;
  const sourceHashes = {};
  const overrides = {};
  for (const page of bundle.manifest.pages) {
    if (page.sourceHashes) {
      Object.assign(sourceHashes, page.sourceHashes);
    }
    if (page.owner === "curated" || page.basedOnHashes) {
      overrides[page.route] = {
        based_on_hashes: page.basedOnHashes ?? {},
      };
    }
  }

  const { "manifest.json": _omittedManifest, ...deployFiles } = bundle.files;
  return {
    domain,
    manifest: {
      version: 1,
      site_domain: domain,
      source_mode: bundle.manifest.source,
      source_hashes: sourceHashes,
      overrides,
      routes: bundle.manifest.pages.map((p) => ({
        path: p.route,
        file: p.markdownPath,
        canonical_url: p.canonicalUrl,
        owner: p.owner,
      })),
      mcp_tools: bundle.manifest.actions.map((a) => ({
        name: a.name,
        description: a.description,
        input_schema: a.inputSchema,
      })),
    },
    files: deployFiles,
  };
}

async function emitDockerArtifacts(cwd, config) {
  const dockerDir = path.join(cwd, ".letter", "docker");
  await mkdir(dockerDir, { recursive: true });
  const absDist = path.resolve(cwd, config.outDir);
  const relFromCwd = path.relative(cwd, absDist).replace(/\\/g, "/");
  let copySrc = relFromCwd;
  if (!relFromCwd || relFromCwd.startsWith("..") || path.isAbsolute(relFromCwd)) {
    const stagedDist = path.join(dockerDir, "dist");
    await cp(absDist, stagedDist, { recursive: true, force: true });
    copySrc = ".letter/docker/dist";
  }

  const serverSource = `import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createNodeServer } from "@letterstory/agent-site/node";

const distDir = path.resolve(process.env.LETTER_DIST_DIR || "/app/dist");
const port = Number(process.env.PORT || 4321);
const host = process.env.HOST || "0.0.0.0";

async function loadFiles(dir, prefix = "", out = {}) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? \`\${prefix}/\${entry.name}\` : entry.name;
    if (entry.isDirectory()) {
      await loadFiles(full, rel, out);
    } else {
      out[rel] = await readFile(full, "utf8");
    }
  }
  return out;
}

const files = await loadFiles(distDir);
const manifest = JSON.parse(files["manifest.json"]);
const passages = JSON.parse(files["index/passages.json"] || "[]");
const server = createNodeServer({
  bundle: { manifest, files, passages, drift: { ok: true, staleOverrides: [], missingRoutes: [], changedSources: [] } },
});

server.listen(port, host, () => {
  console.log(\`Agent Site listening on http://\${host}:\${port}\`);
});
`;

  const dockerfile = `FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4321
ENV LETTER_DIST_DIR=/app/dist

RUN npm init -y && npm install --omit=dev @letterstory/agent-site
COPY [${JSON.stringify(copySrc)}, "/app/dist"]
COPY [".letter/docker/server.mjs", "/app/server.mjs"]

EXPOSE 4321
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- "http://127.0.0.1:\${PORT}/healthz" || exit 1
CMD ["node", "/app/server.mjs"]
`;

  const dockerfilePath = path.join(dockerDir, "Dockerfile");
  const serverPath = path.join(dockerDir, "server.mjs");
  await writeFile(serverPath, serverSource, "utf8");
  await writeFile(dockerfilePath, dockerfile, "utf8");
  return { dockerfilePath, serverPath };
}

async function cmdDeploy(cwd, flags) {
  const target = String(flags.target || "letter");
  const config = await loadProjectConfig(cwd);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: true });

  if (target === "docker") {
    const { dockerfilePath } = await emitDockerArtifacts(cwd, config);
    console.log(`Generated inspectable Docker setup at ${dockerfilePath}`);
    console.log(`Build & run: docker build -f .letter/docker/Dockerfile -t ${config.agentHost} . && docker run -p 4321:4321 -e PORT=4321 ${config.agentHost}`);
    return 0;
  }

  if (target !== "letter") {
    console.log(`Bundle ready for self-hosted target "${target}" at ${path.resolve(cwd, config.outDir)}.`);
    console.log(`Import "@letterstory/agent-site/${target === "cf" ? "worker" : target}" to serve it.`);
    return 0;
  }

  const auth = await readSavedAuth();
  const apiUrl = String(flags.url || auth.apiUrl).replace(/\/+$/, "");
  const headers = { "content-type": "application/json" };
  if (auth.apiKey) headers["authorization"] = `Bearer ${auth.apiKey}`;

  const res = await fetch(`${apiUrl}/api/agent-sites/deploy`, {
    method: "POST",
    headers,
    body: JSON.stringify(buildDeployPayload(config, bundle)),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Deploy failed (${res.status}): ${payload.error || res.statusText}`);
  }
  console.log(`Deployed: ${payload.url || `https://${config.agentHost}`}`);
  const rawClaimUrl = payload.claim_url || payload.claimUrl;
  const isApiClaimUrl = typeof rawClaimUrl === "string" && /\/api\//.test(rawClaimUrl);
  const claimUrl =
    !isApiClaimUrl && rawClaimUrl
      ? rawClaimUrl
      : payload.slug && payload.claim_token
        ? `${apiUrl}/agent-sites/claim?slug=${encodeURIComponent(payload.slug)}&token=${encodeURIComponent(payload.claim_token)}`
        : rawClaimUrl || null;
  if (claimUrl) {
    const expiryNote = payload.expires_at ? ` (expires ${payload.expires_at})` : "";
    console.log(`Anonymous preview — claim permanently at: ${claimUrl}${expiryNote}`);
  }
  return 0;
}

async function cmdConnect(cwd, positional) {
  const config = await loadProjectConfig(cwd);
  const domain = positional[0] || config.agentHost;
  console.log(`Custom domain setup for ${domain}:`);
  console.log(`  Record type: CNAME`);
  console.log(`  Host:        ${domain}`);
  console.log(`  Target:      cname.letteraq.com`);
  return 0;
}

async function cmdLogin(flags) {
  const apiKey = typeof flags.key === "string" ? flags.key.trim() : "";
  if (!apiKey) {
    console.error("Usage: letter login --key <ls_...>");
    return 1;
  }
  const dir = path.join(os.homedir(), ".letter");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "config.json"),
    JSON.stringify({ apiKey, apiUrl: flags.url || DEFAULT_API_URL }, null, 2),
    { mode: 0o600 },
  );
  console.log("Saved credentials to ~/.letter/config.json");
  return 0;
}

export async function runCli(argv, cwd = process.cwd()) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    printHelp();
    return 0;
  }
  const { positional, flags } = parseFlags(rest);
  switch (cmd) {
    case "init":
      return cmdInit(cwd, positional, flags);
    case "build":
      return cmdBuild(cwd);
    case "check":
      return cmdCheck(cwd, flags);
    case "test":
      return cmdTest(cwd, positional);
    case "dev":
      return cmdDev(cwd, flags);
    case "deploy":
      return cmdDeploy(cwd, flags);
    case "connect":
      return cmdConnect(cwd, positional);
    case "login":
      return cmdLogin(flags);
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      return 1;
  }
}
