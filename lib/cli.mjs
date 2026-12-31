import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { resolveCname as dnsResolveCname } from "node:dns/promises";
import { chmod, cp, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import {
  answerQuestion,
  buildVisitorScriptTag,
  checkManifestEvidence,
  checkSiteLinks,
  LINK_PLACEMENTS,
  LINK_PLACEMENT_KEYS,
  CMS_BUILDER_IDS,
  compileAgentSite,
  createJsonlEventStore,
  describeBrandKit,
  defaultAgentHost,
  detectRepoStructure,
  fetchSiteName,
  formatCmsInstallGuide,
  getCmsInstallGuide,
  GITHUB_WORKFLOW_REL_PATH,
  hasGithubActionWorkflow,
  inferRepoSiteUrl,
  isCmsBuilderId,
  isPackageManager,
  isSiteBuilderId,
  isValidBranchName,
  listCmsBuilders,
  PACKAGE_MANAGERS,
  probeSitePlatform,
  resolveConfig,
  VISITOR_KEY_RE,
  writeGithubActionWorkflow,
  extractRepoSources,
} from "../dist/index.js";
import { createNodeServer } from "../dist/adapters/node.js";
import { cliVersion } from "./api.mjs";
import { isLegacyInit, runFeedback, runInitDoor, runLogin, runRemove, runStatus } from "./onboard.mjs";
import { FILE_NAME as VISIBILITY_FILE } from "./visibility-file.mjs";

const CONFIG_FILE = "letter.config.mjs";
const DEFAULT_OAUTH_CLIENT_ID = "letterstory_cli";
// Minimum scopes for /api/agent-sites/* (deploy, connect, claim, status, analytics, gaps), the hosted page read
// `build` uses for browser-rendered pages (site:read), token refresh, and the visibility onboarding: reading and
// changing the visibility file and checks, applying it to the org's config, and the project it binds.
export const DEFAULT_OAUTH_SCOPES = Object.freeze([
  "visitors:read",
  "visitors:write",
  "site:read",
  "offline_access",
  "visibility:read",
  "visibility:write",
  "org_config:write",
  "provisioning:write",
]);
export const DEFAULT_OAUTH_SCOPE = DEFAULT_OAUTH_SCOPES.join(" ");
const CNAME_TARGET = "cname.letteraq.com";
const CALLBACK_TIMEOUT_MS = 180_000;
const BOOLEAN_FLAGS = new Set([
  "offline",
  "device",
  "no-open",
  "force",
  "help",
  "emit",
  "links",
  "use-env-key",
  "from-env",
  "ci",
  "no-line",
  "no-hidden-line",
  "no-link",
  "no-footer-link",
  "no-llms",
  "no-head",
  "yes",
  "json",
  "dry-run",
  "no-check",
  "no-wait",
  "quiet",
  "wait",
  "browser",
  "questions",
]);
// The providers a Letter-hosted Agent Site can answer on with the org's own key, and the env var each is read from.
// Letter's own names, never the provider's usual one (OPENAI_API_KEY...): a key set for another tool is never read and
// sent to Letter, and nothing falls back to it.
export const MODEL_KEY_ENV = Object.freeze({
  openai: "LETTER_OPENAI_API_KEY",
  anthropic: "LETTER_ANTHROPIC_API_KEY",
  openrouter: "LETTER_OPENROUTER_API_KEY",
  typesafe: "LETTER_TYPESAFE_API_KEY",
});
const MODEL_KEY_NAMES = Object.freeze({
  openai: "OpenAI",
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  typesafe: "Typesafe",
});
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function getDefaultApiUrl() {
  return process.env.LETTER_API_URL || "https://app.letterstory.com";
}

function getConfigDir(ioOptions = {}) {
  return ioOptions.configDir || process.env.LETTER_CONFIG_DIR || path.join(os.homedir(), ".letter");
}

function printHelp() {
  console.log(`letter ${cliVersion()}: see whether AI assistants cite your site, then open the fix as a pull request.

Start here:
  letter init                     Asks what you want first, reads the site, checks 4 questions on ChatGPT,
                                  Claude and Perplexity (no account), writes letter.visibility.json, then logs in
  letter status [--wait]          The latest result and what to do next (bare \`letter\` does this too)
  letter login [--device | --browser | --no-wait | --key <ls_...>] [--scope "..."]
                                  Log in. Device flow over SSH, in Codespaces and containers, or with no terminal
  letter remove [--yes]           Delete letter.visibility.json, .letter/visibility.json, the .gitignore line; log out
  letter feedback "<text>"        Send a note to the Letter team with the last run id

init flags:
  --focus found|visitors|edit|agents   What you want first (agents and CI must pass it)
  --url <https://...>                  The production site (else read from the repo)
  --app <dir>                          The app folder in a monorepo; the file goes there
  --yes  --json  --dry-run  --no-check  --device  --no-wait  --quiet  --force (checks again)

Exit codes: 0 ok · 1 error · 2 needs an answer (JSON on stdout) · 3 limit reached · 4 site unreachable · 5 offline · 130 stopped

Agent Site:
  letter init <url> | --url <url> [--app <dir>] [--builder <cms>] [--visitor-key <key>] [--ci]
                                  Create letter.config.mjs, as before (also: letter init --focus agents)
  letter ci [--branch <branch>] [--package-manager <npm|pnpm|yarn|bun>] [--force]
                                  Generate .github/workflows/letter-agent-site.yml to rebuild & deploy on push
  letter build                    Compile .letter/dist (Markdown twins, discovery files, index)
  letter dev [--port 4321]        Run local Agent Site server (/ask, /mcp, Markdown twins)
  letter deploy [--target ...]    Deploy to Letter (default, zero-auth preview) or self-host (docker, node, worker, vercel)
  letter install [--builder <cms>] [--emit] [--no-line] [--no-link] [--no-llms] [--no-head]
                 [--line-text <text>] [--link-text <text>] [--llms-text <text>] [--head-title <text>]
                                  Print CMS/site-builder install steps (webflow, framer, wordpress, shopify, squarespace, wix, custom)
  letter connect [host] [--offline]   Attach custom domain, verify CNAME (cname.letteraq.com) & TLS
  letter test "<question>"        Test grounded /ask locally against the compiled bundle
  letter check [--offline]        Verify source-hash lineage and flag stale curated overrides offline
  letter check --links [--host <host>]  Which of the four link placements your site carries
  letter keys                     Which model keys your org's Agent Site answers on
  letter keys set <openai|anthropic|openrouter|typesafe> [--from-env | --key <key>]
  letter keys remove <openai|anthropic|openrouter|typesafe>

Sends page text. For a pull request, also your file list, layouts and config (package.json, next.config and
the like). --dry-run shows the request. LETTER_TELEMETRY=0 stops counting anonymous runs.
Docs: https://docs.letter.dev
`);
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const eqIdx = a.indexOf("=");
      const k = eqIdx >= 0 ? a.slice(2, eqIdx) : a.slice(2);
      const inlineVal = eqIdx >= 0 ? a.slice(eqIdx + 1) : undefined;
      if (inlineVal !== undefined) {
        flags[k] = inlineVal;
      } else if (BOOLEAN_FLAGS.has(k)) {
        flags[k] = true;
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

function isOAuthTokenExpired(oauth, skewMs = 0) {
  if (!oauth?.expires_at) return false;
  const expiresMs = Date.parse(oauth.expires_at);
  if (Number.isNaN(expiresMs)) return false;
  return expiresMs <= Date.now() + skewMs;
}

async function ensureSecureConfigDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      await chmod(dir, 0o700);
    } catch (err) {
      const dirStat = await stat(dir);
      const otherWritable = (dirStat.mode & 0o022) !== 0;
      const hasStickyBit = (dirStat.mode & 0o1000) !== 0;
      if (otherWritable && !hasStickyBit) {
        throw new Error(
          `Refusing to store credentials in insecure directory ${dir} (writable by other users without sticky bit).`,
          { cause: err },
        );
      }
    }
  }
}

async function refreshOAuthSession({ apiUrl, oauth, ioOptions = {} }) {
  const dir = getConfigDir(ioOptions);
  await ensureSecureConfigDir(dir);
  const fetchImpl = ioOptions.fetchImpl || globalThis.fetch;
  const metadata = await discoverOAuthMetadata(apiUrl, fetchImpl);
  const clientId = oauth.client_id || process.env.LETTER_OAUTH_CLIENT_ID || DEFAULT_OAUTH_CLIENT_ID;
  const res = await fetchImpl(metadata.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: oauth.refresh_token,
    }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const tokenJson = await res.json().catch(() => null);
  if (!res.ok || !tokenJson?.access_token) {
    const detail = tokenJson?.error_description || tokenJson?.error || `HTTP ${res.status}`;
    throw new Error(`OAuth session expired and token refresh failed (${detail}). Run \`letter login\` again.`);
  }
  const refreshed = {
    ...formatOAuthTokenRecord(tokenJson, clientId),
    refresh_token:
      typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token
        ? tokenJson.refresh_token
        : oauth.refresh_token,
  };
  // Guard against overwriting newer credentials written concurrently by `letter login`
  // or restoring credentials deleted while the refresh was in flight.
  let shouldWrite = false;
  try {
    const latestRaw = await readFile(path.join(dir, "config.json"), "utf8");
    const latest = JSON.parse(latestRaw);
    shouldWrite =
      latest?.oauth?.refresh_token === oauth.refresh_token && latest?.oauth?.access_token === oauth.access_token;
  } catch {
    shouldWrite = false;
  }
  if (shouldWrite) {
    await writeSavedAuth({ apiUrl, oauth: refreshed }, ioOptions);
  }
  return refreshed;
}

async function readSavedAuth(ioOptions = {}) {
  const defaultUrl = getDefaultApiUrl();
  if (process.env.LETTER_API_KEY) {
    return { apiKey: process.env.LETTER_API_KEY, oauth: null, apiUrl: defaultUrl, authSource: "env" };
  }
  let parsed;
  try {
    const raw = await readFile(path.join(getConfigDir(ioOptions), "config.json"), "utf8");
    parsed = JSON.parse(raw);
  } catch {
    return { apiKey: null, oauth: null, apiUrl: defaultUrl, authSource: "none" };
  }
  const apiUrl = parsed?.apiUrl || defaultUrl;
  let oauth = parsed?.oauth || null;
  let accessToken = typeof oauth?.access_token === "string" ? oauth.access_token : null;
  const hasRefreshToken = typeof oauth?.refresh_token === "string" && Boolean(oauth.refresh_token);
  if (accessToken && hasRefreshToken && isOAuthTokenExpired(oauth, 60_000)) {
    oauth = await refreshOAuthSession({ apiUrl, oauth, ioOptions });
    accessToken = oauth.access_token;
  } else if (accessToken && !hasRefreshToken && isOAuthTokenExpired(oauth, 0)) {
    throw new Error("OAuth session expired. Run `letter login` again.");
  }
  const apiKey = typeof parsed?.apiKey === "string" ? parsed.apiKey : null;
  return {
    apiKey: accessToken || apiKey || null,
    oauth,
    apiUrl,
    authSource: accessToken ? "oauth" : apiKey ? "key" : "none",
  };
}

// Hosted reads per command: read_url allows 60 an hour per key, and `build` then `check` should both fit.
const MAX_HOSTED_READS = 25;
const MAX_READS_PER_PAGE = 3;
const RENDERED_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

class HostedReadStop extends Error {}

/** One `read_url` call through Letter's MCP endpoint: the page as text, with a rendered fallback for thin pages. */
async function callReadUrl({ apiUrl, apiKey, fetchImpl }, url, offset) {
  const res = await fetchImpl(`${apiUrl}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read_url", arguments: offset ? { url, offset } : { url } },
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (res.status === 401 || res.status === 403) throw new HostedReadStop("auth");
  if (res.status === 429) throw new HostedReadStop("rate_limit");
  if (!res.ok) return null;
  let body = await res.text();
  const event = body.match(/^data: (.*)$/m);
  if (event) body = event[1];
  const result = JSON.parse(body)?.result;
  const text = result?.content?.[0]?.text ?? "";
  if (result?.isError) {
    if (/not authorized|capability/i.test(text)) throw new HostedReadStop("scope");
    if (/rate limit/i.test(text)) throw new HostedReadStop("rate_limit");
    return null;
  }
  return result?.structuredContent ?? JSON.parse(text);
}

/**
 * Reads thin live-site pages the way a browser renders them, through the signed-in account's hosted `read_url`.
 * Results are cached in .letter/ by the page's raw HTML hash, so `build`, `check` and `test` read a page once.
 */
async function hostedPageReader(cwd, ioOptions = {}) {
  const status = { signedIn: false, stopped: null, reads: 0 };
  let auth;
  try {
    auth = await readSavedAuth(ioOptions);
  } catch {
    return { status, renderPage: undefined };
  }
  if (!auth.apiKey) return { status, renderPage: undefined };
  let apiUrl;
  try {
    apiUrl = assertSafeEndpointUrl(String(auth.apiUrl), "API").replace(/\/+$/, "");
  } catch {
    return { status, renderPage: undefined };
  }
  status.signedIn = true;
  const fetchImpl = ioOptions.fetchImpl || globalThis.fetch;
  const cachePath = path.join(cwd, ".letter", "rendered.json");
  let cache = {};
  try {
    cache = JSON.parse(await readFile(cachePath, "utf8"));
  } catch {
    cache = {};
  }
  const save = async () => {
    await mkdir(path.dirname(cachePath), { recursive: true });
    await writeFile(cachePath, JSON.stringify(cache), "utf8");
  };

  const renderPage = async (url, sourceHash) => {
    const hit = cache[url];
    if (hit && hit.sourceHash === sourceHash && Date.now() - hit.at < RENDERED_CACHE_TTL_MS) return hit.page;
    if (status.stopped) return null;
    let page = null;
    try {
      let offset = 0;
      const parts = [];
      const links = [];
      let title = null;
      for (let i = 0; i < MAX_READS_PER_PAGE && offset !== null; i++) {
        if (status.reads >= MAX_HOSTED_READS) {
          status.stopped = "budget";
          break;
        }
        status.reads++;
        const read = await callReadUrl({ apiUrl, apiKey: auth.apiKey, fetchImpl }, url, offset);
        // `reason` on an ok read means only the page's navigation was readable: not the page's own text.
        if (!read?.ok || read.reason) break;
        parts.push(read.text);
        title ??= read.title;
        for (const link of read.link_evidence?.links ?? []) links.push(link.url);
        offset = read.next_offset ?? null;
      }
      if (parts.length > 0) page = { markdown: parts.join(""), title, links };
    } catch (err) {
      if (err instanceof HostedReadStop) status.stopped = err.message;
      return null;
    }
    // A page cut short by the command's budget is used, not cached, so the next build reads its rest.
    if (page && status.stopped !== "budget") {
      cache[url] = { sourceHash, at: Date.now(), page };
      await save().catch(() => {});
    }
    return page;
  };
  return { status, renderPage };
}

/** What `build` says about live-site pages that render in the browser. */
function printThinPageNotes(bundle, reader) {
  const thin = bundle.thinPages ?? [];
  const rendered = thin.filter((p) => p.rendered).length;
  const left = thin.length - rendered;
  if (rendered > 0) console.log(`Read ${rendered} browser-rendered page(s) through Letter.`);
  if (left === 0) return;
  const why =
    !reader.status.signedIn
      ? "Run `letter login` to read them as a browser renders them."
      : reader.status.stopped === "scope" || reader.status.stopped === "auth"
        ? "Run `letter login` again to read them as a browser renders them."
        : reader.status.stopped === "rate_limit" || reader.status.stopped === "budget"
          ? "The hosted read limit was reached; build again later to read the rest."
          : "A rendered read found no more text.";
  console.warn(`Warning: ${left} page(s) have almost no text in their HTML (they render in the browser). ${why}`);
}

async function writeSavedAuth(payload, ioOptions = {}) {
  const dir = getConfigDir(ioOptions);
  const configPath = path.join(dir, "config.json");
  await ensureSecureConfigDir(dir);
  const tmpPath = path.join(dir, `.config.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  try {
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, configPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
  return configPath;
}

async function promptBuilderChoice(ioOptions = {}) {
  const input = ioOptions.stdin || process.stdin;
  const output = ioOptions.stdout || process.stdout;
  if (!input?.isTTY || ioOptions.nonInteractive) return null;
  const builders = listCmsBuilders();
  const rl = createInterface({ input, output });
  try {
    output.write("How is this site built?\n");
    builders.forEach((b, i) => {
      output.write(`  ${i + 1}. ${b.name} (${b.id})\n`);
    });
    const answer = (await rl.question("Select a builder [1-7, or Enter to skip]: ")).trim().toLowerCase();
    if (!answer) return null;
    const num = Number(answer);
    if (Number.isInteger(num) && num >= 1 && num <= builders.length) {
      return builders[num - 1].id;
    }
    if (isCmsBuilderId(answer)) return answer;
    return null;
  } finally {
    rl.close();
  }
}

/**
 * `letter init`. Without --focus, an Agent Site init as 0.9 read it (a URL, or an Agent Site flag) keeps exactly
 * that meaning: it writes letter.config.mjs. Everything else is the onboarding door (lib/onboard.mjs).
 */
async function cmdInit(cwd, positional, flags, ioOptions = {}) {
  if (isLegacyInit(positional, flags)) return cmdInitAgentSite(cwd, positional, flags, ioOptions);
  return runInitDoor(cwd, positional, flags, ioOptions, onboardDeps());
}

/** What the onboarding uses from here, passed in so the two modules don't import each other. */
function onboardDeps() {
  return {
    getConfigDir,
    readSavedAuth,
    writeSavedAuth,
    assertSafeEndpointUrl,
    discoverOAuthMetadata,
    formatOAuthTokenRecord,
    runOAuthPkceLogin,
    openBrowserDefault,
    detectRepoStructure,
    inferRepoSiteUrl,
    extractRepoSources,
    DEFAULT_OAUTH_SCOPE,
    DEFAULT_OAUTH_CLIENT_ID,
    legacyInit: cmdInitAgentSite,
    // An experiment's own commands (`letter build`, `deploy`, `install`), run here on Enter instead of through npx.
    runOwnCommand: async (cwd, name, rest, ioOptions) => {
      const { flags } = parseFlags(String(rest || "").split(/\s+/).filter(Boolean));
      if (name === "build") return cmdBuild(cwd, ioOptions);
      if (name === "deploy") return cmdDeploy(cwd, { "no-open": true, ...flags }, ioOptions);
      if (name === "install") return cmdInstall(cwd, flags);
      throw new Error(`Not a Letter command: ${name}`);
    },
  };
}

/** The Agent Site init: writes letter.config.mjs (repo mode, CMS adapter, or URL crawl). */
async function cmdInitAgentSite(cwd, positional, flags, ioOptions = {}) {
  const log = typeof ioOptions.log === "function" ? ioOptions.log : (s) => console.log(s);
  // Refuse before any network call (name and builder probes) when there is a config already.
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
  if (flags.ci) {
    const ciOptions = parseCiFlags(flags);
    if (!ciOptions.ok) {
      console.error(ciOptions.error);
      return 1;
    }
  }
  const maybeUrl = positional[0];
  const isCrawl = Boolean(maybeUrl && /^https?:\/\//i.test(maybeUrl));
  const appDir = typeof flags.app === "string" && flags.app.trim() ? flags.app.trim() : undefined;
  const detected = isCrawl
    ? { primary: null, all: [], contentDirs: ["docs", "content", "src/content", "pages", "src/pages", "app", "src/app"] }
    : await detectRepoStructure(cwd, { appDir });
  const inferredSiteUrl =
    !isCrawl && !flags.url ? await inferRepoSiteUrl(cwd, detected.primary?.appRoot) : null;
  if (!isCrawl && !flags.url && !inferredSiteUrl) {
    // Without it every built page, answer and link would say example.com.
    console.error(
      `No site URL found. Pass your production URL: letter init --url https://your-site.com (or letter init https://your-site.com to read the live site).`,
    );
    return 1;
  }
  const siteUrl = isCrawl ? new URL(maybeUrl).origin : String(flags.url || inferredSiteUrl);
  const hostname = new URL(siteUrl).hostname.replace(/^www\./, "");
  // The name the person set: --name, else the one in the config being replaced (unless it is the bare domain an
  // older init wrote). Otherwise the name the homepage gives itself; tests and --offline skip the fetch.
  const keptName = flags.force ? await existingConfigName(outPath) : null;
  const skipFetch = flags.offline || (!ioOptions.fetchImpl && process.env.LETTER_PAGE_FETCH === "0");
  const name =
    typeof flags.name === "string" && flags.name.trim()
      ? flags.name.trim()
      : keptName && keptName !== hostname
        ? keptName
        : !skipFetch
          ? await fetchSiteName({ siteUrl, fetchImpl: ioOptions.fetchImpl }).catch(() => hostname)
          : hostname;
  const agentHost = defaultAgentHost(siteUrl);

  const rawBuilderFlag = flags.builder ?? flags.cms;
  let builder = "";
  if (rawBuilderFlag !== undefined) {
    if (typeof rawBuilderFlag !== "string" || !isCmsBuilderId(rawBuilderFlag.trim().toLowerCase())) {
      console.error(`Invalid --builder. Expected one of: ${CMS_BUILDER_IDS.join(", ")}.`);
      return 1;
    }
    builder = rawBuilderFlag.trim().toLowerCase();
  } else if (isCrawl && !flags.offline) {
    const detected = await probeSitePlatform(siteUrl, { fetchImpl: ioOptions.fetchImpl });
    if (detected && detected.kind === "builder" && isSiteBuilderId(detected.id)) {
      builder = detected.id;
      log(`Detected ${detected.name} (${detected.confidence} confidence: ${detected.evidence.join(", ")})`);
    } else if (!detected || detected.kind !== "framework") {
      const picked = await promptBuilderChoice(ioOptions);
      if (picked) builder = picked;
    }
  }

  const hasVisitorKeyFlag = Object.prototype.hasOwnProperty.call(flags, "visitor-key");
  let rawVisitorKey = "";
  if (hasVisitorKeyFlag) {
    if (typeof flags["visitor-key"] !== "string" || !flags["visitor-key"].trim()) {
      console.error("Missing value for --visitor-key. Expected a Letter publishable key (e.g. lv_pub_...).");
      return 1;
    }
    rawVisitorKey = flags["visitor-key"].trim();
  } else {
    rawVisitorKey = process.env.LETTER_VISITOR_KEY?.trim() || "";
  }
  if (rawVisitorKey && !VISITOR_KEY_RE.test(rawVisitorKey)) {
    console.error("Invalid --visitor-key. Expected a Letter publishable key (e.g. lv_pub_...).");
    return 1;
  }
  const builderLine = builder ? `\n  builder: ${JSON.stringify(builder)},` : "";
  const visitorKeyLine = rawVisitorKey ? `\n  visitorKey: ${JSON.stringify(rawVisitorKey)},` : "";

  // contentDirs are read in repo mode only.
  const contentDirsLine = isCrawl ? "" : `\n  contentDirs: ${JSON.stringify(detected.contentDirs)},`;

  const template = `export default {
  name: ${JSON.stringify(name)},
  siteUrl: ${JSON.stringify(siteUrl)},
  agentHost: ${JSON.stringify(agentHost)},
  source: ${JSON.stringify(isCrawl ? "crawl" : "repo")},${contentDirsLine}
  overridesDir: "agent-site",
  outDir: ".letter/dist",${builderLine}${visitorKeyLine}
};
`;

  await writeFile(outPath, template, "utf8");
  const builderNote = builder ? `, builder: ${builder}` : "";
  log(`Created ${CONFIG_FILE} (source: ${isCrawl ? "crawl" : "repo"}${builderNote}, agentHost: ${agentHost})`);
  if (!isCrawl && detected.primary) {
    log(
      `Detected ${detected.primary.framework} app at ${detected.primary.appRoot} (contentDirs: ${detected.contentDirs.join(", ")})`,
    );
    if (detected.all.length > 1) {
      const others = detected.all
        .slice(1)
        .map((a) => `${a.appRoot} (${a.framework})`)
        .join(", ");
      log(`Other apps found in repo: ${others}. Pass --app <dir> to target a different app.`);
    }
  }
  if (inferredSiteUrl) {
    log(`Inferred siteUrl ${inferredSiteUrl} from repository config.`);
  }
  await ignoreBuildOutput(cwd);
  if (flags.ci) {
    const code = await cmdCi(cwd, flags);
    if (code !== 0) return code;
  }
  if (!ioOptions.quietNext) console.log("Next: letter build");
  return 0;
}

/** The `name` in an existing letter.config.mjs, or null when there is none or it doesn't load. */
async function existingConfigName(configPath) {
  try {
    const mod = await import(`${pathToFileURL(configPath).href}?t=${Date.now()}`);
    const name = (mod.default ?? mod.config)?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

function parseCiFlags(flags = {}) {
  let branch;
  if (Object.prototype.hasOwnProperty.call(flags, "branch")) {
    if (typeof flags.branch !== "string" || !isValidBranchName(flags.branch.trim())) {
      return { ok: false, error: `Invalid --branch "${String(flags.branch)}". Expected a valid git branch name (e.g. main or master).` };
    }
    branch = flags.branch.trim();
  }
  let packageManager;
  if (Object.prototype.hasOwnProperty.call(flags, "package-manager")) {
    const raw = typeof flags["package-manager"] === "string" ? flags["package-manager"].trim().toLowerCase() : "";
    if (!isPackageManager(raw)) {
      return { ok: false, error: `Invalid --package-manager "${String(flags["package-manager"])}". Expected one of: ${PACKAGE_MANAGERS.join(", ")}.` };
    }
    packageManager = raw;
  }
  return { ok: true, branch, packageManager };
}

async function cmdCi(cwd, flags = {}) {
  const parsed = parseCiFlags(flags);
  if (!parsed.ok) {
    console.error(parsed.error);
    return 1;
  }
  const result = await writeGithubActionWorkflow(cwd, {
    branch: parsed.branch,
    packageManager: parsed.packageManager,
    force: Boolean(flags.force),
  });
  if (result.status === "created") {
    console.log(`Created ${result.relativePath} (branch: ${result.branch}, package manager: ${result.packageManager})`);
    console.log("Add LETTER_API_KEY to your GitHub Actions secrets to rebuild and deploy automatically on push.");
  } else if (result.status === "updated") {
    console.log(`Updated ${result.relativePath} (branch: ${result.branch}, package manager: ${result.packageManager})`);
  } else if (result.status === "unchanged") {
    console.log(`${result.relativePath} is already up to date.`);
  } else {
    console.log(`${result.relativePath} already exists. Pass --force to overwrite.`);
  }
  return 0;
}

async function cmdInstall(cwd, flags = {}) {
  let config = null;
  try {
    config = await loadProjectConfig(cwd);
  } catch (err) {
    if (!flags.url) {
      throw err;
    }
  }
  const siteUrl = flags.url ? new URL(String(flags.url)).origin : config.siteUrl;
  const agentHost = flags.host ? String(flags.host) : config?.agentHost || defaultAgentHost(siteUrl);
  const agentUrl = /^https?:\/\//i.test(agentHost) ? agentHost : `https://${agentHost}`;
  const rawBuilder = flags.builder ?? flags.cms ?? config?.builder ?? "custom";
  const builder = String(rawBuilder).trim().toLowerCase();
  if (!isCmsBuilderId(builder)) {
    console.error(`Invalid --builder "${rawBuilder}". Expected one of: ${CMS_BUILDER_IDS.join(", ")}.`);
    return 1;
  }
  if (/^preview-[a-f0-9]+\.letteraq\.com$/i.test(agentUrl.replace(/^https?:\/\//i, "").replace(/\/.*$/, ""))) {
    console.error(
      `Warning: ${agentUrl} is a preview and expires in 72 hours. Claim it first, then link the address your Letter workspace shows.`,
    );
  }
  const visitorScript = config?.visitorKey ? buildVisitorScriptTag(config.visitorKey) : undefined;
  const placements = {
    ...(flags["no-line"] || flags["no-hidden-line"] ? { line: false } : {}),
    ...(flags["no-link"] || flags["no-footer-link"] ? { link: false } : {}),
    ...(flags["no-llms"] ? { llms: false } : {}),
    ...(flags["no-head"] ? { head: false } : {}),
  };
  const wording = {
    ...(typeof flags["line-text"] === "string" ? { line: flags["line-text"] } : {}),
    ...(typeof flags["link-text"] === "string" ? { link: flags["link-text"] } : {}),
    ...(typeof flags["llms-text"] === "string" ? { llms: flags["llms-text"] } : {}),
    ...(typeof flags["head-title"] === "string" ? { head: flags["head-title"] } : {}),
  };
  const guide = getCmsInstallGuide({
    builder,
    siteUrl,
    agentUrl,
    siteName: config?.name,
    visitorScript,
    ...(Object.keys(placements).length > 0 ? { placements } : {}),
    ...(Object.keys(wording).length > 0 ? { wording } : {}),
  });
  console.log(formatCmsInstallGuide(guide));
  if (flags.emit && guide.wordpressPluginPhp) {
    const pluginDir = path.join(cwd, ".letter", "wordpress");
    const pluginPath = path.join(pluginDir, "letter-agent-site.php");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(pluginPath, guide.wordpressPluginPhp, "utf8");
    console.log(`\nWrote WordPress MU-plugin to ${pluginPath}`);
  }
  return 0;
}

// Keeps the compiled bundle out of the user's commits: adds .letter/ to the .gitignore, creating one in a git repo
// that has none. Outside a git repo nothing is created.
async function ignoreBuildOutput(cwd) {
  const gitignorePath = path.join(cwd, ".gitignore");
  let current;
  try {
    current = await readFile(gitignorePath, "utf8");
  } catch {
    if (!(await insideGitRepo(cwd))) return;
    current = "";
  }
  if (/^\/?\.letter\/?$/m.test(current)) return;
  await writeFile(gitignorePath, `${current}${current.endsWith("\n") || current === "" ? "" : "\n"}.letter/\n`, "utf8");
}

async function insideGitRepo(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (await stat(path.join(d, ".git")).then(() => true, () => false)) return true;
    if (path.dirname(d) === d) return false;
  }
}

async function cmdBuild(cwd, ioOptions = {}) {
  const config = await loadProjectConfig(cwd);
  const reader = await hostedPageReader(cwd, ioOptions);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: true, renderPage: reader.renderPage });
  console.log(
    `Built ${bundle.manifest.pages.length} page(s) and ${bundle.manifest.discovery.length} discovery files -> ${config.outDir} (hash: ${bundle.manifest.bundleHash.slice(0, 12)})`,
  );
  if (bundle.manifest.source !== config.source) {
    console.log(`The repo has no public pages, so these were read from ${config.siteUrl}.`);
  }
  printThinPageNotes(bundle, reader);
  if (bundle.brand) console.log(describeBrandKit(bundle.brand));
  if (bundle.drift.staleOverrides.length > 0) {
    console.warn(`Warning: ${bundle.drift.staleOverrides.length} curated override(s) are stale. Run \`letter check\`.`);
  }
  console.log("Next: letter deploy");
  return 0;
}

async function cmdCheck(cwd, flags = {}, ioOptions = {}) {
  const config = await loadProjectConfig(cwd);
  if (flags.links) {
    const targetHost = flags.host ? String(flags.host) : config.agentHost;
    const hasOptOut =
      flags["no-line"] ||
      flags["no-hidden-line"] ||
      flags["no-link"] ||
      flags["no-footer-link"] ||
      flags["no-llms"] ||
      flags["no-head"];
    const expected = hasOptOut
      ? LINK_PLACEMENT_KEYS.filter(
          (key) =>
            !(
              (key === "line" && (flags["no-line"] || flags["no-hidden-line"])) ||
              (key === "link" && (flags["no-link"] || flags["no-footer-link"])) ||
              (key === "llms" && flags["no-llms"]) ||
              (key === "head" && flags["no-head"])
            ),
        )
      : undefined;
    const result = await checkSiteLinks({
      siteUrl: config.siteUrl,
      agentHost: targetHost,
      expected,
      fetchImpl: ioOptions.fetchImpl,
    });
    for (const err of result.errors) {
      console.error(`  Fetch error:    ${err}`);
    }
    console.log(`Link check for ${config.siteUrl} -> https://${result.host}/`);
    for (const key of LINK_PLACEMENT_KEYS) {
      const info = LINK_PLACEMENTS[key];
      const where = key === "link" && result.spot ? ` (${result.spot.where}: "${result.spot.text}")` : "";
      console.log(`  ${`${info.label}:`.padEnd(15)} ${result.placements[key] ? `found${where}` : "missing"}`);
    }
    if (result.linked) {
      console.log("Linked.");
      if (!result.placements.line) {
        console.log("The agent note is missing. It is optional.");
      }
    } else if (result.errors.length > 0) {
      console.log("Not confirmed: some pages could not be read.");
    } else {
      console.log("Not linked: you need a footer link or the agent note, and the llms.txt link or the head link.");
    }
    return result.ok ? 0 : 1;
  }
  const manifestPath = path.resolve(cwd, config.outDir, "manifest.json");
  const builtFromLiveSite =
    flags.offline &&
    (await readFile(manifestPath, "utf8")
      .then((raw) => JSON.parse(raw)?.source === "crawl")
      .catch(() => false));
  if (flags.offline && (config.source === "crawl" || builtFromLiveSite)) {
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
    renderPage: flags.offline ? undefined : (await hostedPageReader(cwd, ioOptions)).renderPage,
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

async function cmdTest(cwd, positional, ioOptions = {}) {
  const question = positional.join(" ").trim();
  if (!question) {
    console.error('Usage: letter test "<question>"');
    return 1;
  }
  const config = await loadProjectConfig(cwd);
  const { renderPage } = await hostedPageReader(cwd, ioOptions);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: false, renderPage });
  const res = await answerQuestion({ question, passages: bundle.passages });
  console.log(JSON.stringify(res, null, 2));
  return res.outcome === "answered" ? 0 : 1;
}

async function cmdDev(cwd, flags, ioOptions = {}) {
  const port = Number(flags.port || 4321);
  const host = String(flags.host || "127.0.0.1");
  const config = await loadProjectConfig(cwd);
  const { renderPage } = await hostedPageReader(cwd, ioOptions);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: true, renderPage });
  const store = createJsonlEventStore(path.join(cwd, ".letter", "events.jsonl"));
  // A local preview before deploy: the human format by default, ?view=bot for what agents get.
  const server = createNodeServer({ bundle, eventStore: store, preview: true });
  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });
  } catch (err) {
    if (err && err.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use on ${host}. Retry with: letter dev --port ${port + 1}`);
      return 1;
    }
    throw err;
  }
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
      // Keyed by artifact path (pages/pricing.md): the deploy API validates override keys as files.
      overrides[page.markdownPath] = {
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

/**
 * The self-hosted server (Docker image and `deploy --target node`): serves a built bundle with
 * `@letter-dev/letter/node`. `distDir` is a JS expression for the bundle folder when LETTER_DIST_DIR is unset.
 */
function selfHostServerSource(distDir) {
  return `import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeServer } from "@letter-dev/letter/node";

const distDir = path.resolve(process.env.LETTER_DIST_DIR || ${distDir});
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
}

export const NODE_SERVER_FILE = "letter-server.mjs";

/**
 * Writes letter-server.mjs beside the config, once: a file already there is the person's and is never replaced.
 * It reads the bundle from the config's outDir, relative to itself.
 */
async function emitNodeServer(cwd, config) {
  const serverPath = path.join(cwd, NODE_SERVER_FILE);
  const exists = await stat(serverPath).then(() => true, () => false);
  if (!exists) {
    const rel = path.relative(cwd, path.resolve(cwd, config.outDir)).replace(/\\/g, "/");
    const distDir = path.isAbsolute(rel) || !rel
      ? JSON.stringify(path.resolve(cwd, config.outDir))
      : `path.join(path.dirname(fileURLToPath(import.meta.url)), ${JSON.stringify(rel)})`;
    await writeFile(serverPath, selfHostServerSource(distDir), "utf8");
  }
  return { serverPath, created: !exists };
}

/** Whether `@letter-dev/letter` (or legacy `@letterstory/letter`) is installed where a server in `dir` would import it from. */
async function letterPackageInstalled(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (await stat(path.join(d, "node_modules", "@letter-dev", "letter", "package.json")).then(() => true, () => false)) return true;
    if (await stat(path.join(d, "node_modules", "@letterstory", "letter", "package.json")).then(() => true, () => false)) return true;
    if (path.dirname(d) === d) return false;
  }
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

  const serverPath = path.join(dockerDir, "server.mjs");
  const dockerfile = `FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4321
ENV LETTER_DIST_DIR=/app/dist

RUN npm init -y && npm install --omit=dev @letter-dev/letter
COPY [${JSON.stringify(copySrc)}, "/app/dist"]
COPY [".letter/docker/server.mjs", "/app/server.mjs"]

EXPOSE 4321
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- "http://127.0.0.1:\${PORT}/healthz" || exit 1
CMD ["node", "/app/server.mjs"]
`;

  const dockerfilePath = path.join(dockerDir, "Dockerfile");
  await writeFile(serverPath, selfHostServerSource('"/app/dist"'), "utf8");
  await writeFile(dockerfilePath, dockerfile, "utf8");
  return { dockerfilePath, serverPath };
}

async function cmdDeploy(cwd, flags, ioOptions = {}) {
  const target = String(flags.target || "letter");
  const config = await loadProjectConfig(cwd);
  const reader = await hostedPageReader(cwd, ioOptions);
  const bundle = await compileAgentSite({ config, rootDir: cwd, writeToDisk: true, renderPage: reader.renderPage });
  printThinPageNotes(bundle, reader);

  if (target === "docker") {
    const { dockerfilePath } = await emitDockerArtifacts(cwd, config);
    console.log(`Generated inspectable Docker setup at ${dockerfilePath}`);
    console.log(`Build & run: docker build -f .letter/docker/Dockerfile -t ${config.agentHost} . && docker run -p 4321:4321 -e PORT=4321 ${config.agentHost}`);
    return 0;
  }

  if (target === "node") {
    const { created } = await emitNodeServer(cwd, config);
    console.log(
      created
        ? `Bundle ready at ${config.outDir}. Wrote ${NODE_SERVER_FILE} to serve it.`
        : `Bundle ready at ${config.outDir}. Kept your ${NODE_SERVER_FILE}.`,
    );
    const install = (await letterPackageInstalled(cwd)) ? "" : "npm install @letter-dev/letter && ";
    console.log(`Start it: ${install}node ${NODE_SERVER_FILE}  (port 4321; set PORT to change)`);
    return 0;
  }

  if (target !== "letter") {
    console.log(`Bundle ready for self-hosted target "${target}" at ${path.resolve(cwd, config.outDir)}.`);
    console.log(`Import "@letter-dev/letter/${target === "cf" ? "worker" : target}" to serve it.`);
    return 0;
  }

  const auth = await readSavedAuth(ioOptions);
  const fetchImpl = ioOptions.fetchImpl || globalThis.fetch;
  const apiUrl = assertSafeEndpointUrl(String(flags.url || auth.apiUrl), "API").replace(/\/+$/, "");
  const headers = { "content-type": "application/json" };
  if (auth.apiKey) headers["authorization"] = `Bearer ${auth.apiKey}`;

  const res = await fetchImpl(`${apiUrl}/api/agent-sites/deploy`, {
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
  const previewLink = previewClaimLink(payload, apiUrl);
  if (previewLink) {
    const expiryNote = payload.expires_at ? ` (expires ${payload.expires_at})` : "";
    console.log(`Preview: ${previewLink}${expiryNote}`);
    console.log("Open it to claim the site. Anyone with this link can claim it.");
    console.log("A preview expires in 72 hours: claim it before you link it from your site.");
    if (!flags["no-open"] && ioOptions.openBrowser !== false) {
      const opener = typeof ioOptions.openBrowser === "function" ? ioOptions.openBrowser : openBrowserDefault;
      try {
        await opener(previewLink);
      } catch {
        // The link is printed above.
      }
    }
  } else if (claimUrl) {
    const expiryNote = payload.expires_at ? ` (expires ${payload.expires_at})` : "";
    console.log(`Anonymous preview. Claim it permanently at: ${claimUrl}${expiryNote}`);
  }
  printVisitorKeyHint(payload, config);
  await modelKeysAfterDeploy({ auth, apiUrl, fetchImpl, use: Boolean(flags["use-env-key"]), env: ioOptions.env || process.env });
  if (config.builder) {
    const deployedUrl = payload.url || `https://${config.agentHost}`;
    const visitorKey = config.visitorKey || returnedVisitorKey(payload);
    const guide = getCmsInstallGuide({
      builder: config.builder,
      siteUrl: config.siteUrl,
      agentUrl: deployedUrl,
      siteName: config.name,
      ...(visitorKey ? { visitorScript: buildVisitorScriptTag(visitorKey) } : {}),
    });
    console.log("");
    console.log(formatCmsInstallGuide(guide));
  }
  if (!(await hasGithubActionWorkflow(cwd))) {
    console.log(`Tip: run \`letter ci\` (or \`letter init --ci\`) to add ${GITHUB_WORKFLOW_REL_PATH} and keep deployments fresh on push.`);
  }
  // A preview is claimed first (its link says so); a site already on the account is linked from the person's site.
  if (!previewLink && !claimUrl) {
    console.log(config.builder ? "Next: follow the install steps above, then letter check --links" : "Next: letter install");
  }
  return 0;
}

/**
 * The anonymous preview with its claim token in the hash (`#claim=<token>&exp=<unix seconds>`): the page reads it
 * there and shows the claim banner, and the token never reaches a server log or the page source.
 */
export function previewClaimLink(payload, apiUrl = getDefaultApiUrl()) {
  const token = typeof payload?.claim_token === "string" ? payload.claim_token : "";
  if (!token || !/^[A-Za-z0-9_-]{16,200}$/.test(token) || typeof payload?.url !== "string") return null;
  let url;
  try {
    url = new URL(payload.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const hash = new URLSearchParams({ claim: token });
  const exp = Date.parse(payload.expires_at ?? "");
  if (Number.isFinite(exp)) hash.set("exp", String(Math.floor(exp / 1000)));
  try {
    const app = new URL(apiUrl);
    if (app.origin !== "https://app.letterstory.com") hash.set("app", app.origin);
  } catch {
    // Default app.
  }
  url.hash = hash.toString();
  if (url.pathname === "") url.pathname = "/";
  return url.toString();
}

/** The site's Visitors key as the deploy returned it, or "" when there is none or it isn't one. */
function returnedVisitorKey(payload) {
  const key = typeof payload?.visitor_key === "string" ? payload.visitor_key.trim() : "";
  return VISITOR_KEY_RE.test(key) ? key : "";
}

/** The site's Visitors key, when the deploy returned one the config doesn't have yet: `letter install` adds the script. */
function printVisitorKeyHint(payload, config) {
  const key = returnedVisitorKey(payload);
  if (!key || config?.visitorKey) return;
  console.log(`Add visitorKey: ${JSON.stringify(key)} to ${CONFIG_FILE} so \`letter install\` includes the Visitors script.`);
}

function printVisitorScriptHint(payload, config) {
  const key = typeof payload?.visitor_key === "string" ? payload.visitor_key.trim() : "";
  const validKey = key && VISITOR_KEY_RE.test(key) ? key : "";
  const script =
    typeof payload?.visitor_script === "string" && payload.visitor_script.trim()
      ? payload.visitor_script.trim()
      : validKey
        ? buildVisitorScriptTag(validKey)
        : "";
  if (!script) return;
  console.log("Letter visitor script (add to your site's <head> if not already installed):");
  console.log(`  ${script}`);
  if (validKey && !config?.visitorKey) {
    console.log(`  Tip: add visitorKey: ${JSON.stringify(validKey)} to ${CONFIG_FILE} to include it in local/self-hosted builds.`);
  }
}

function normalizeHostInput(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).hostname;
    } catch {
      return null;
    }
  }
  candidate = candidate.replace(/\.+$/, "").toLowerCase();
  if (!HOSTNAME_RE.test(candidate)) return null;
  return candidate;
}

function assertSafeEndpointUrl(rawUrl, label) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label} URL: ${rawUrl}`);
  }
  if (parsed.protocol === "https:") return parsed.toString();
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) return parsed.toString();
  throw new Error(`Refusing insecure ${label} URL (${parsed.protocol}//${parsed.hostname}). Use HTTPS or loopback.`);
}

async function discoverOAuthMetadata(apiUrl, fetchImpl) {
  const base = assertSafeEndpointUrl(apiUrl, "API").replace(/\/+$/, "");
  const fallback = {
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    device_authorization_endpoint: `${base}/api/oauth/device_authorization`,
  };
  let res;
  try {
    res = await fetchImpl(`${base}/.well-known/oauth-authorization-server`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return fallback;
  }
  if (!res.ok) return fallback;
  const meta = await res.json().catch(() => null);
  if (!meta || typeof meta !== "object") return fallback;
  return {
    issuer: typeof meta.issuer === "string" ? meta.issuer : fallback.issuer,
    authorization_endpoint:
      typeof meta.authorization_endpoint === "string"
        ? assertSafeEndpointUrl(meta.authorization_endpoint, "authorization_endpoint")
        : fallback.authorization_endpoint,
    token_endpoint:
      typeof meta.token_endpoint === "string"
        ? assertSafeEndpointUrl(meta.token_endpoint, "token_endpoint")
        : fallback.token_endpoint,
    device_authorization_endpoint:
      typeof meta.device_authorization_endpoint === "string"
        ? assertSafeEndpointUrl(meta.device_authorization_endpoint, "device_authorization_endpoint")
        : fallback.device_authorization_endpoint,
  };
}

function openBrowserDefault(url) {
  let cmd;
  let args;
  if (process.platform === "darwin") {
    cmd = "open";
    args = [url];
  } else if (process.platform === "win32") {
    // Use rundll32 directly so cmd.exe never splits query parameters on '&'.
    cmd = "rundll32";
    args = ["url.dll,FileProtocolHandler", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const OAUTH_CALLBACK_OK_HTML = `<!doctype html><html><head><title>Letter CLI</title></head>
<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;text-align:center;">
<h2>Signed in to Letter.</h2><p>You can close this tab and return to your terminal.</p>
</body></html>`;

const OAUTH_CALLBACK_ERR_HTML = `<!doctype html><html><head><title>Letter CLI</title></head>
<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;text-align:center;">
<h2>Sign-in failed.</h2><p>Return to your terminal for details.</p>
</body></html>`;

function startLoopbackCallbackServer(expectedState) {
  return new Promise((resolve, reject) => {
    const server = createServer({ maxHeaderSize: 65536 });
    let settled = false;

    const callbackPromise = new Promise((resolveCallback, rejectCallback) => {
      server.on("request", (req, res) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (url.pathname !== "/callback") {
          res.writeHead(404).end();
          return;
        }
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const error = url.searchParams.get("error");
        const errorDescription = url.searchParams.get("error_description");
        if (!statesMatch(expectedState, state)) {
          res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
          res.end(OAUTH_CALLBACK_ERR_HTML);
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(error ? OAUTH_CALLBACK_ERR_HTML : OAUTH_CALLBACK_OK_HTML);
        if (!settled) {
          settled = true;
          resolveCallback(error ? { error, errorDescription } : { code, state });
        }
      });
      server.on("error", (err) => {
        if (!settled) {
          settled = true;
          rejectCallback(err);
        }
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        redirectUri: `http://127.0.0.1:${port}/callback`,
        waitForCallback: () => callbackPromise,
        close: () => new Promise((done) => server.close(done)),
      });
    });
    server.once("error", reject);
  });
}

function statesMatch(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function formatOAuthTokenRecord(tokenJson, clientId) {
  const record = {
    access_token: tokenJson.access_token,
    token_type: tokenJson.token_type || "Bearer",
  };
  if (typeof clientId === "string" && clientId) {
    record.client_id = clientId;
  }
  if (typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token) {
    record.refresh_token = tokenJson.refresh_token;
  }
  if (typeof tokenJson.scope === "string" && tokenJson.scope) {
    record.scope = tokenJson.scope;
  }
  if (typeof tokenJson.expires_in === "number" && Number.isFinite(tokenJson.expires_in)) {
    record.expires_at = new Date(Date.now() + tokenJson.expires_in * 1000).toISOString();
  }
  return record;
}

async function runOAuthPkceLogin({ apiUrl, clientId, scope, flags, ioOptions }) {
  const fetchImpl = ioOptions.fetchImpl || globalThis.fetch;
  const metadata = await discoverOAuthMetadata(apiUrl, fetchImpl);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("hex");
  const server = await startLoopbackCallbackServer(state);

  const authUrl = new URL(metadata.authorization_endpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", server.redirectUri);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  if (scope) authUrl.searchParams.set("scope", scope);

  const authUrlStr = authUrl.toString();
  console.log(`Open this URL to sign in:\n  ${authUrlStr}`);
  if (!flags["no-open"] && ioOptions.openBrowser !== false) {
    const opener = typeof ioOptions.openBrowser === "function" ? ioOptions.openBrowser : openBrowserDefault;
    opener(authUrlStr);
  }
  if (typeof ioOptions.onAuthUrl === "function") {
    void ioOptions.onAuthUrl(authUrlStr);
  }

  const timeoutMs = ioOptions.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS;
  let timer;
  try {
    const callbackResult = await Promise.race([
      server.waitForCallback(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Timed out waiting for OAuth callback. Use `letter login --device` for headless environments.")),
          timeoutMs,
        );
      }),
    ]);

    if (callbackResult.error) {
      throw new Error(`OAuth sign-in failed: ${callbackResult.errorDescription || callbackResult.error}`);
    }
    if (!statesMatch(state, callbackResult.state)) {
      throw new Error("OAuth sign-in failed security check (state mismatch).");
    }
    if (!callbackResult.code) {
      throw new Error("OAuth callback did not include an authorization code.");
    }

    const tokenRes = await fetchImpl(metadata.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code: callbackResult.code,
        redirect_uri: server.redirectUri,
        code_verifier: verifier,
      }).toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const tokenJson = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !tokenJson?.access_token) {
      const detail = tokenJson?.error_description || tokenJson?.error || `HTTP ${tokenRes.status}`;
      throw new Error(`OAuth token exchange failed: ${detail}`);
    }
    return tokenJson;
  } finally {
    clearTimeout(timer);
    await server.close();
  }
}

async function verifyLocalCname(host, expectedTarget, resolveCnameImpl) {
  try {
    const records = await resolveCnameImpl(host);
    const normalized = records.map((r) => String(r).replace(/\.+$/, "").toLowerCase());
    const expected = expectedTarget.replace(/\.+$/, "").toLowerCase();
    return {
      ok: normalized.includes(expected),
      records: normalized,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      records: [],
      error: err?.code || (err instanceof Error ? err.message : String(err)),
    };
  }
}

async function verifyHttpsReachability(host, fetchImpl) {
  try {
    const res = await fetchImpl(`https://${host}/healthz`, {
      method: "GET",
      signal: AbortSignal.timeout(5_000),
    });
    return { ok: res.ok, status: res.status, error: null };
  } catch (err) {
    return {
      ok: false,
      status: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function cmdConnect(cwd, positional, flags = {}, ioOptions = {}) {
  const config = await loadProjectConfig(cwd);
  const rawHost = positional[0] || config.agentHost;
  const host = normalizeHostInput(rawHost);
  if (!host) {
    console.error(`Invalid custom host: ${rawHost}`);
    return 1;
  }
  const domain = new URL(config.siteUrl).hostname;

  console.log(`Custom domain setup for ${host}:`);
  console.log(`  Record type: CNAME`);
  console.log(`  Host:        ${host}`);
  console.log(`  Target:      ${CNAME_TARGET}`);

  if (flags.offline) {
    console.log("Offline mode: skipped Letter API attach and live DNS/TLS verification.");
    return 0;
  }

  const auth = await readSavedAuth(ioOptions);
  if (!auth.apiKey) {
    console.log(`Not authenticated. Run \`letter login\` to attach ${host} via Letter API and verify DNS/TLS.`);
    return 0;
  }

  const fetchImpl = ioOptions.fetchImpl || globalThis.fetch;
  const resolveCnameImpl = ioOptions.resolveCname || dnsResolveCname;
  const apiUrl = assertSafeEndpointUrl(String(flags.url || auth.apiUrl), "API").replace(/\/+$/, "");

  const res = await fetchImpl(`${apiUrl}/api/agent-sites/connect`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${auth.apiKey}`,
    },
    body: JSON.stringify({ domain, host }),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Connect failed (${res.status}): ${payload.error || res.statusText}`);
    return 1;
  }

  const expectedTarget = String(payload.cname_target || payload.cnameTarget || CNAME_TARGET);
  const dnsStatus = payload.dns_status || payload.dnsStatus || payload.status || "pending";
  const tlsStatus = payload.tls_status || payload.tlsStatus || "pending";
  console.log(`Attached ${host} to ${domain} via Letter API:`);
  console.log(`  API DNS status: ${dnsStatus}`);
  console.log(`  API TLS status: ${tlsStatus}`);

  const cnameCheck = await verifyLocalCname(host, expectedTarget, resolveCnameImpl);
  if (cnameCheck.ok) {
    console.log(`  Local DNS:      OK (CNAME -> ${expectedTarget})`);
  } else if (cnameCheck.records.length > 0) {
    console.log(`  Local DNS:      MISMATCH (found ${cnameCheck.records.join(", ")}, expected ${expectedTarget})`);
  } else {
    console.log(`  Local DNS:      PENDING (${cnameCheck.error || "no CNAME record found"})`);
  }

  if (!cnameCheck.ok) {
    console.log(`  Local HTTPS:    PENDING (waiting for CNAME -> ${expectedTarget})`);
  } else {
    const tlsCheck = await verifyHttpsReachability(host, fetchImpl);
    if (tlsCheck.ok) {
      console.log(`  Local HTTPS:    OK (HTTP ${tlsCheck.status})`);
    } else if (tlsCheck.status !== null) {
      console.log(`  Local HTTPS:    REACHABLE (HTTP ${tlsCheck.status})`);
    } else {
      console.log(`  Local HTTPS:    PENDING (${tlsCheck.error || "unreachable"})`);
    }
  }

  printVisitorScriptHint(payload, config);
  return 0;
}

async function cmdLogin(flags, ioOptions = {}) {
  const apiUrl = assertSafeEndpointUrl(String(flags.url || getDefaultApiUrl()), "API").replace(/\/+$/, "");

  const apiKey = typeof flags.key === "string" ? flags.key.trim() : "";
  if (flags.key !== undefined) {
    if (!apiKey) {
      console.error("Usage: letter login --key <ls_...>");
      return 1;
    }
    await writeSavedAuth({ apiKey, apiUrl }, ioOptions);
    console.log("Saved credentials to ~/.letter/config.json");
    return 0;
  }

  // OAuth: the device flow or the browser, with the onboarding's extras (lib/onboard.mjs).
  return runLogin(ioOptions.cwd ?? process.cwd(), flags.url ? { ...flags, url: apiUrl } : flags, ioOptions, onboardDeps());
}

/** The org's model-key endpoint, signed in. Throws with what to run when not signed in. */
async function modelKeyApi(flags, ioOptions) {
  const auth = await readSavedAuth(ioOptions);
  if (!auth.apiKey) throw new Error("Not signed in. Run `letter login` first.");
  const fetchImpl = ioOptions.fetchImpl || globalThis.fetch;
  const apiUrl = assertSafeEndpointUrl(String(flags.url || auth.apiUrl), "API").replace(/\/+$/, "");
  return { auth, apiUrl, fetchImpl };
}

/** The org's keys from the model-key route: `{ provider, error: { message, at } | null }` each. */
function keysOf(payload) {
  return Array.isArray(payload?.keys) ? payload.keys.filter((k) => k && typeof k.provider === "string") : [];
}

async function callModelKeys({ auth, apiUrl, fetchImpl }, method, { provider, body, timeoutMs = 30_000 } = {}) {
  const url = new URL(`${apiUrl}/api/settings/model-key`);
  if (provider && method === "DELETE") url.searchParams.set("provider", provider);
  const headers = { accept: "application/json", authorization: `Bearer ${auth.apiKey}` };
  if (body) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetchImpl(url.toString(), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`Couldn't reach ${apiUrl}: ${err?.message || err}`);
  }
  const payload = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, payload };
}

/** One key from piped stdin: a single non-empty line, or an error rather than sending a whole file. */
export async function readPipedKey(input, timeoutMs = 10_000) {
  let raw = "";
  let timer;
  const read = (async () => {
    for await (const chunk of input) {
      raw += chunk;
      if (raw.length > 4096) break;
    }
  })();
  const timedOut = new Promise((resolve) => {
    // Not unref'd: an open pipe that never sends must still end in an error, not an exit mid-promise.
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    if ((await Promise.race([read.then(() => "done"), timedOut])) === "timeout") {
      throw new Error("No key arrived on stdin. Pipe it in, pass --key, or run in a terminal to paste it.");
    }
  } finally {
    clearTimeout(timer);
  }
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) throw new Error("Pipe in the key alone, on one line.");
  return lines[0] || "";
}

/** A key typed or pasted at a prompt that never echoes it (raw mode, nothing written back but the prompt). */
async function promptHiddenKey(provider, input, output) {
  output.write(`${provider} key: `);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  try {
    return await new Promise((resolve, reject) => {
      let key = "";
      const onData = (chunk) => {
        for (const ch of chunk) {
          if (ch === "\r" || ch === "\n") {
            input.off("data", onData);
            return resolve(key.trim());
          }
          if (ch === "\u0003") {
            input.off("data", onData);
            return reject(new Error("Cancelled."));
          }
          if (ch === "\u007f" || ch === "\b") key = key.slice(0, -1);
          else if (ch >= " ") key += ch;
        }
      };
      input.on("data", onData);
    });
  } finally {
    input.setRawMode(false);
    input.pause();
    output.write("\n");
  }
}

async function readModelKey(provider, ioOptions = {}) {
  const input = ioOptions.stdin || process.stdin;
  const output = ioOptions.stdout || process.stdout;
  if (!input.isTTY || typeof input.setRawMode !== "function") return readPipedKey(input, ioOptions.stdinTimeoutMs);
  return promptHiddenKey(provider, input, output);
}

function providerOf(raw) {
  const provider = String(raw || "").toLowerCase();
  return Object.hasOwn(MODEL_KEY_ENV, provider) ? provider : null;
}

async function cmdKeys(positional, flags = {}, ioOptions = {}) {
  const [sub, rawProvider] = positional;
  if (!sub || sub === "status") {
    const api = await modelKeyApi(flags, ioOptions);
    const res = await callModelKeys(api, "GET");
    if (!res.ok) {
      console.error(`Couldn't read model keys (${res.status}): ${res.payload.error || "request failed"}`);
      return 1;
    }
    const keys = keysOf(res.payload);
    if (!keys.length) {
      console.log("No model key set.");
      return 0;
    }
    // The key's last failure goes under it, as the app words it.
    console.log(["Model keys:", ...keys.flatMap((k) => [`  ${k.provider}`, ...(k.error?.message ? [`    ${k.error.message}`] : [])])].join("\n"));
    return 0;
  }
  if (sub !== "set" && sub !== "remove") {
    console.error(`Unknown keys command: ${sub}. Use \`letter keys\`, \`letter keys set <provider>\` or \`letter keys remove <provider>\`.`);
    return 1;
  }
  const provider = providerOf(rawProvider);
  if (!provider) {
    console.error(`Usage: letter keys ${sub} <${Object.keys(MODEL_KEY_ENV).join("|")}>`);
    return 1;
  }
  const api = await modelKeyApi(flags, ioOptions);
  if (sub === "remove") {
    const res = await callModelKeys(api, "DELETE", { provider });
    if (!res.ok) {
      console.error(`Couldn't remove the ${provider} key (${res.status}): ${res.payload.error || "request failed"}`);
      return 1;
    }
    console.log(`Removed the ${provider} key.`);
    return 0;
  }
  const env = ioOptions.env || process.env;
  const key =
    typeof flags.key === "string"
      ? flags.key.trim()
      : flags["from-env"]
        ? String(env[MODEL_KEY_ENV[provider]] || "").trim()
        : await readModelKey(provider, ioOptions);
  if (!key) {
    console.error(
      flags["from-env"]
        ? `${MODEL_KEY_ENV[provider]} isn't set.`
        : "No key given. Pipe it in, pass --key, or paste it at the prompt.",
    );
    return 1;
  }
  const res = await callModelKeys(api, "PUT", { body: { provider, key } });
  if (!res.ok) {
    console.error(`Couldn't save the ${provider} key (${res.status}): ${res.payload.error || "request failed"}`);
    return 1;
  }
  console.log(`Saved. Your Agent Site answers every question on your ${provider} key.`);
  return 0;
}

/**
 * After a deploy: one line per org key that is failing, with what to run. A model key in the environment the org hasn't
 * set is never uploaded on its own: it says so in one line, unless --use-env-key asks for it to be set.
 */
async function modelKeysAfterDeploy({ auth, apiUrl, fetchImpl, use, env }) {
  const found = Object.entries(MODEL_KEY_ENV)
    .map(([provider, name]) => ({ provider, name, key: String(env[name] || "").trim() }))
    .filter((k) => k.key);
  let keys = [];
  if (auth.apiKey) {
    try {
      const res = await callModelKeys({ auth, apiUrl, fetchImpl }, "GET", { timeoutMs: 5_000 });
      if (!res.ok) return;
      keys = keysOf(res.payload);
    } catch {
      return;
    }
  }
  for (const { provider, error } of keys) {
    if (!error?.message) continue;
    console.log(
      `Your ${MODEL_KEY_NAMES[provider] || provider} key is failing: ${error.message} Run \`letter keys set ${provider}\`.`,
    );
  }
  const set = keys.map((k) => k.provider);
  for (const { provider, name, key } of found) {
    if (set.includes(provider)) continue;
    if (!use || !auth.apiKey) {
      console.log(
        `Found ${name}. To answer on it: letter keys set ${provider} --from-env${auth.apiKey ? "" : " (after letter login)"}`,
      );
      continue;
    }
    const res = await callModelKeys({ auth, apiUrl, fetchImpl }, "PUT", { body: { provider, key } }).catch(() => null);
    if (res?.ok) console.log(`Set your ${provider} key from ${name}.`);
    else console.log(`Couldn't set your ${provider} key from ${name}: ${res?.payload?.error || "request failed"}`);
  }
}

export async function runCli(argv, cwd = process.cwd(), ioOptions = {}) {
  const [cmd, ...rest] = argv;
  if (!cmd && (await stat(path.join(cwd, VISIBILITY_FILE)).then(() => true, () => false))) {
    // Coming back: a bare `letter` in a set-up repo is `letter status`.
    return runStatus(cwd, {}, ioOptions, onboardDeps());
  }
  if (!cmd || cmd === "--help" || cmd === "-h") {
    printHelp();
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(cliVersion());
    return 0;
  }
  const { positional, flags } = parseFlags(rest.map((a) => (a === "-y" ? "--yes" : a)));
  if (flags.help || rest.includes("-h")) {
    printHelp();
    return 0;
  }
  switch (cmd) {
    case "init":
      return cmdInit(cwd, positional, flags, ioOptions);
    case "ci":
      return cmdCi(cwd, flags);
    case "build":
      return cmdBuild(cwd, ioOptions);
    case "install":
      return cmdInstall(cwd, flags);
    case "check":
      return cmdCheck(cwd, flags, ioOptions);
    case "test":
      return cmdTest(cwd, positional, ioOptions);
    case "dev":
      return cmdDev(cwd, flags, ioOptions);
    case "deploy":
      return cmdDeploy(cwd, flags, ioOptions);
    case "connect":
      return cmdConnect(cwd, positional, flags, ioOptions);
    case "login":
      return cmdLogin(flags, { ...ioOptions, cwd });
    case "status":
      return runStatus(cwd, flags, ioOptions, onboardDeps());
    case "remove":
      return runRemove(cwd, flags, ioOptions, onboardDeps());
    case "feedback":
      return runFeedback(cwd, positional, flags, ioOptions, onboardDeps());
    case "keys":
      return cmdKeys(positional, flags, ioOptions);
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      return 1;
  }
}
