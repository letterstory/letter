import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { detectRepoStructure } from "./detect.js";
import {
  ACTION_COMPONENT,
  cleanMdxBody,
  extractAstroPage,
  extractHeadMetadata,
  extractHtmlPage,
  extractNextJsxPage,
  extractNextMetadata,
  extractSveltePage,
  extractStaticValues,
  parseLocalImports,
} from "./jsx.js";
import { extractOpenApiSources, type OpenApiSourceOptions } from "./openapi.js";

export interface SourceDocument {
  /** Normalized route path, e.g. "/" or "/pricing". */
  route: string;
  title: string;
  /** The page's own summary (meta description or frontmatter `description`), when it has one. */
  description?: string;
  markdown: string;
  canonicalUrl: string;
  /** File path (repo mode) or URL (crawl/evidence mode) for lineage tracking. */
  sourceRef: string;
  /** SHA-256 of raw source content (or evidenceHash for signed Evidence). */
  sourceHash: string;
  /** Optional map of all contributing source files (page + imported components) to SHA-256 hashes. */
  sourceHashes?: Record<string, string>;
  owner: "generated" | "curated" | "evidence";
  /** Provenance origin label for citations and manifest. */
  origin?: "website" | "curated" | "evidence";
  /** For curated overrides: map of sourceRef -> SHA-256 at the time the override was written. */
  basedOnHashes?: Record<string, string>;
  /** ISO-8601 timestamp when an Evidence snapshot was signed. */
  signedAt?: string;
  /** Optional ISO-8601 expiration timestamp for an Evidence snapshot. */
  expiresAt?: string;
  /** SHA-256 hash of the Evidence snapshot payload. */
  evidenceHash?: string;
  /** Whether an Evidence snapshot's Ed25519 signature was cryptographically verified. */
  verified?: boolean;
  /** True when signature verification failed (recorded when verifySignatures is false or during check). */
  signatureInvalid?: boolean;
}

const CONTENT_EXTENSIONS = new Set([".md", ".mdx", ".txt", ".html"]);
const NEXT_APP_PAGE_FILES = new Set(["page.tsx", "page.jsx", "page.mdx", "page.ts", "page.js"]);
const PAGES_ROUTER_EXTENSIONS = new Set([".tsx", ".jsx", ".js", ".mdx", ".md", ".astro", ".html", ".txt"]);
const REMIX_ROUTE_EXTENSIONS = new Set([".tsx", ".jsx", ".mdx", ".md"]);
const SVELTE_PAGE_FILES = new Set(["+page.svelte", "+page.md", "+page.svx"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".letter",
  "dist",
  "build",
  ".vercel",
  ".astro",
  ".svelte-kit",
  ".turbo",
  "coverage",
  "__tests__",
]);
const STATIC_HTML_IGNORED_FILES = new Set(["404.html", "500.html", "offline.html"]);
const COMPONENT_EXTENSIONS = [".tsx", ".jsx", ".ts", ".js", ".astro", ".mdx", ".svelte"];
const MAX_COMPONENT_DEPTH = 3;
const DEFAULT_PRIVATE_ROUTE_PREFIXES = [
  "/api",
  "/auth",
  "/dashboard",
  "/admin",
  "/login",
  "/oauth",
  "/oauth2",
  "/invite",
  "/sign-in",
  "/signin",
  "/sign-up",
  "/signup",
  "/sso-callback",
];
const PRIVATE_ROUTE_GROUPS = new Set(["(auth)", "(admin)", "(dashboard)", "(dev)", "(internal)"]);

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A YAML block value (`description: >` or `|`, then indented lines) as one line, or undefined when `key` has none. */
function frontmatterBlock(fm: string, key: string): string | undefined {
  const m = fm.match(new RegExp(`^${key}:[ \\t]*[>|][-+0-9]*[ \\t]*\\r?\\n((?:[ \\t]+[^\\n]*(?:\\n|$)|\\r?\\n)+)`, "m"));
  return m?.[1].replace(/\s+/g, " ").trim() || undefined;
}

function stripFrontmatter(raw: string): { title?: string; description?: string; noindex?: boolean; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { body: raw };
  const fm = match[1];
  const titleMatch = fm.match(/^title:\s*["']?(.+?)["']?\s*$/m);
  const descMatch = fm.match(/^description:\s*["']?(.+?)["']?\s*$/m);
  const noindexFlag = /^noindex:\s*true\s*$/im.test(fm);
  const robotsNoindex = /^robots:\s*["']?[^\n]*noindex[^\n]*["']?\s*$/im.test(fm);
  return {
    title: frontmatterBlock(fm, "title") ?? titleMatch?.[1]?.trim(),
    description: frontmatterBlock(fm, "description") ?? descMatch?.[1]?.trim(),
    ...(noindexFlag || robotsNoindex ? { noindex: true } : {}),
    body: raw.slice(match[0].length),
  };
}

function isPrivateAppRoute(route: string): boolean {
  const normalized = route.toLowerCase();
  return DEFAULT_PRIVATE_ROUTE_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

interface TsconfigPaths {
  baseDir: string;
  entries: Array<{ prefix: string; suffix: string; hasStar: boolean; targets: string[] }>;
}

function extractImportTargetStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.startsWith("./") || value.startsWith("../")) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) extractImportTargetStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const keys = new Set(["svelte", "import", "browser", "default", ...Object.keys(rec)]);
    for (const key of keys) {
      if (key in rec) extractImportTargetStrings(rec[key], out);
    }
  }
}

function loadPackageImports(appRoot: string, cache: Map<string, TsconfigPaths | null>): TsconfigPaths | null {
  const key = `pkg:${appRoot}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const pkgPath = path.join(appRoot, "package.json");
  if (!existsSync(pkgPath)) {
    cache.set(key, null);
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { imports?: Record<string, unknown> };
    const imports = parsed.imports;
    if (!imports || typeof imports !== "object") {
      cache.set(key, null);
      return null;
    }
    const entries: TsconfigPaths["entries"] = [];
    for (const [pattern, rawTarget] of Object.entries(imports)) {
      if (!pattern.startsWith("#")) continue;
      const targets: string[] = [];
      extractImportTargetStrings(rawTarget, targets);
      const uniqueTargets = [...new Set(targets)];
      if (uniqueTargets.length === 0) continue;
      const starIdx = pattern.indexOf("*");
      const hasStar = starIdx !== -1;
      const prefix = hasStar ? pattern.slice(0, starIdx) : pattern;
      const suffix = hasStar ? pattern.slice(starIdx + 1) : "";
      entries.push({ prefix, suffix, hasStar, targets: uniqueTargets });
    }
    const result = entries.length > 0 ? { baseDir: appRoot, entries } : null;
    cache.set(key, result);
    return result;
  } catch {
    cache.set(key, null);
    return null;
  }
}

function loadTsconfigPaths(appRoot: string, cache: Map<string, TsconfigPaths | null>): TsconfigPaths | null {
  if (cache.has(appRoot)) return cache.get(appRoot) ?? null;
  const tsconfigPath = path.join(appRoot, "tsconfig.json");
  if (!existsSync(tsconfigPath)) {
    cache.set(appRoot, null);
    return null;
  }
  try {
    const raw = readFileSync(tsconfigPath, "utf8")
      // Strip single-line and multi-line JSONC comments safely (outside strings)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,\s*([}\]])/g, "$1");
    const parsed = JSON.parse(raw) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    const paths = parsed.compilerOptions?.paths;
    if (!paths || typeof paths !== "object") {
      cache.set(appRoot, null);
      return null;
    }
    const baseDir = parsed.compilerOptions?.baseUrl
      ? path.resolve(appRoot, parsed.compilerOptions.baseUrl)
      : appRoot;
    const entries: TsconfigPaths["entries"] = [];
    for (const [pattern, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || targets.length === 0) continue;
      const starIdx = pattern.indexOf("*");
      const hasStar = starIdx !== -1;
      const prefix = hasStar ? pattern.slice(0, starIdx) : pattern;
      const suffix = hasStar ? pattern.slice(starIdx + 1) : "";
      entries.push({ prefix, suffix, hasStar, targets: targets.filter((t): t is string => typeof t === "string") });
    }
    const result = { baseDir, entries };
    cache.set(appRoot, result);
    return result;
  } catch {
    cache.set(appRoot, null);
    return null;
  }
}

function resolveLocalModuleFile(
  specifier: string,
  fromFile: string,
  rootDir: string,
  appRoot: string,
  tsconfigCache: Map<string, TsconfigPaths | null>,
): string | null {
  const absRoot = path.resolve(rootDir);
  const absAppRoot = path.resolve(appRoot);
  let realRoot = absRoot;
  try {
    realRoot = realpathSync(absRoot);
  } catch {
    realRoot = absRoot;
  }
  const candidates: string[] = [];
  if (specifier.startsWith(".")) {
    candidates.push(path.resolve(path.dirname(fromFile), specifier));
  } else {
    const tsPaths = loadTsconfigPaths(absAppRoot, tsconfigCache);
    if (tsPaths) {
      for (const entry of tsPaths.entries) {
        const matches = entry.hasStar
          ? specifier.startsWith(entry.prefix) && specifier.endsWith(entry.suffix)
          : specifier === entry.prefix;
        if (matches) {
          const matched = entry.hasStar
            ? specifier.slice(entry.prefix.length, specifier.length - entry.suffix.length)
            : "";
          for (const target of entry.targets) {
            const resolvedTarget = target.includes("*") ? target.replace("*", matched) : target;
            candidates.push(path.resolve(tsPaths.baseDir, resolvedTarget));
          }
        }
      }
    }
    if (specifier.startsWith("#")) {
      const pkgImports = loadPackageImports(absAppRoot, tsconfigCache);
      if (pkgImports) {
        for (const entry of pkgImports.entries) {
          const matches = entry.hasStar
            ? specifier.length >= entry.prefix.length + entry.suffix.length &&
              specifier.startsWith(entry.prefix) &&
              specifier.endsWith(entry.suffix)
            : specifier === entry.prefix;
          if (matches) {
            const matched = entry.hasStar
              ? specifier.slice(entry.prefix.length, specifier.length - entry.suffix.length)
              : "";
            for (const target of entry.targets) {
              const resolvedTarget = target.includes("*") ? target.replace("*", matched) : target;
              candidates.push(path.resolve(pkgImports.baseDir, resolvedTarget));
            }
          }
        }
      }
    }
    if (specifier.startsWith("@/") || specifier.startsWith("~/") || specifier.startsWith("$lib/")) {
      const rest = specifier.startsWith("$lib/") ? specifier.slice(5) : specifier.slice(2);
      if (specifier.startsWith("$lib/")) {
        candidates.push(path.resolve(absAppRoot, "src", "lib", rest));
      } else {
        candidates.push(path.resolve(absAppRoot, "src", rest));
        candidates.push(path.resolve(absAppRoot, "app", rest));
        candidates.push(path.resolve(absAppRoot, rest));
        if (absAppRoot !== absRoot) {
          candidates.push(path.resolve(absRoot, "src", rest));
          candidates.push(path.resolve(absRoot, rest));
        }
      }
    } else if (candidates.length === 0) {
      return null;
    }
  }

  const isInside = (p: string, base: string): boolean => p === base || p.startsWith(`${base}${path.sep}`);
  const tryFile = (p: string): string | null => {
    if (!isInside(p, absRoot) && !isInside(p, realRoot)) return null;
    try {
      if (!existsSync(p) || !statSync(p).isFile()) return null;
      const realPath = realpathSync(p);
      if (!isInside(realPath, realRoot)) return null;
      return realPath;
    } catch {
      return null;
    }
  };

  for (const base of candidates) {
    const direct = tryFile(base);
    if (direct) return direct;
    for (const ext of COMPONENT_EXTENSIONS) {
      const withExt = tryFile(`${base}${ext}`);
      if (withExt) return withExt;
    }
    for (const ext of COMPONENT_EXTENSIONS) {
      const idx = tryFile(path.join(base, `index${ext}`));
      if (idx) return idx;
    }
  }
  return null;
}

/** The name a local binding is exported under: "default" for a default import, `A` for `{ A as B }`. */
function importedName(source: string, local: string): string {
  for (const m of source.matchAll(/\bimport\s+(?!type\b)([\s\S]*?)\s+from\s+["'][^"']+["']/g)) {
    const clause = m[1].trim();
    const brace = clause.indexOf("{");
    const head = (brace === -1 ? clause : clause.slice(0, brace)).replace(/,\s*$/, "").trim();
    if (head === local) return "default";
    if (brace === -1) continue;
    for (const part of clause.slice(brace + 1, clause.indexOf("}", brace)).split(",")) {
      const [name, alias] = part.trim().split(/\s+as\s+/);
      if ((alias ?? name)?.trim() === local) return name.trim() === "default" ? "default" : name.trim();
    }
  }
  return local;
}

/**
 * Reads an imported constant's text (`import { SITE } from "@/lib/site"` then `{SITE.name}`) from the module it
 * comes from, so the sentence around it isn't left with a gap.
 */
function makeValueResolver(options: {
  currentFile: string;
  source: string;
  rootDir: string;
  appRoot: string;
  fileCache: Map<string, string | null>;
  tsconfigCache: Map<string, TsconfigPaths | null>;
  collectedHashes: Record<string, string>;
}): (valuePath: string) => string | undefined {
  const imports = parseLocalImports(options.source);
  const valuesByFile = new Map<string, Record<string, string>>();
  return (valuePath: string): string | undefined => {
    const root = valuePath.match(/^[A-Za-z_$][\w$]*/)?.[0];
    const spec = root ? imports[root] : undefined;
    if (!root || !spec) return undefined;
    const file = resolveLocalModuleFile(spec, options.currentFile, options.rootDir, options.appRoot, options.tsconfigCache);
    if (!file) return undefined;
    let text = options.fileCache.get(file);
    if (text === undefined) {
      try {
        text = readFileSync(file, "utf8");
      } catch {
        text = null;
      }
      options.fileCache.set(file, text);
    }
    if (!text) return undefined;
    let values = valuesByFile.get(file);
    if (!values) {
      values = extractStaticValues(text);
      valuesByFile.set(file, values);
    }
    const value = values[valuePath] ?? values[`default${valuePath.slice(root.length)}`];
    // The page now reads this module, so a change to it is a change to the page.
    if (value !== undefined) options.collectedHashes[path.relative(options.rootDir, file).replace(/\\/g, "/")] = sha256(text);
    return value;
  };
}

function makeComponentResolver(options: {
  currentFile: string;
  source: string;
  rootDir: string;
  appRoot: string;
  depth: number;
  visited: Set<string>;
  fileCache: Map<string, string | null>;
  tsconfigCache: Map<string, TsconfigPaths | null>;
  collectedHashes: Record<string, string>;
}): (tagName: string) => string | undefined {
  if (options.depth >= MAX_COMPONENT_DEPTH) return () => undefined;
  const imports = parseLocalImports(options.source);
  const resolvedByTag = new Map<string, string | undefined>();

  return (tagName: string): string | undefined => {
    if (resolvedByTag.has(tagName)) return resolvedByTag.get(tagName);
    const spec = imports[tagName];
    if (!spec) {
      resolvedByTag.set(tagName, undefined);
      return undefined;
    }
    const targetFile = resolveLocalModuleFile(
      spec,
      options.currentFile,
      options.rootDir,
      options.appRoot,
      options.tsconfigCache,
    );
    if (!targetFile || options.visited.has(targetFile)) {
      resolvedByTag.set(tagName, undefined);
      return undefined;
    }
    let raw: string | null;
    if (options.fileCache.has(targetFile)) {
      raw = options.fileCache.get(targetFile) ?? null;
    } else {
      try {
        raw = readFileSync(targetFile, "utf8");
      } catch {
        raw = null;
      }
      options.fileCache.set(targetFile, raw);
    }
    if (!raw) {
      resolvedByTag.set(tagName, undefined);
      return undefined;
    }

    const nextVisited = new Set(options.visited);
    nextVisited.add(targetFile);
    const nestedResolver = makeComponentResolver({
      currentFile: targetFile,
      source: raw,
      rootDir: options.rootDir,
      appRoot: options.appRoot,
      depth: options.depth + 1,
      visited: nextVisited,
      fileCache: options.fileCache,
      tsconfigCache: options.tsconfigCache,
      collectedHashes: options.collectedHashes,
    });
    const nestedValues = makeValueResolver({ ...options, currentFile: targetFile, source: raw });

    const ext = path.extname(targetFile).toLowerCase();
    let markdown = "";
    if (ext === ".astro") {
      markdown = extractAstroPage(raw, { resolveComponent: nestedResolver, resolveValue: nestedValues }).markdown;
    } else if (ext === ".svelte") {
      markdown = extractSveltePage(raw, { resolveComponent: nestedResolver, resolveValue: nestedValues }).markdown;
    } else if (ext === ".mdx") {
      markdown = cleanMdxBody(stripFrontmatter(raw).body);
    } else {
      // Only the imported component: `{ Nav }` from a file that also holds a whole page renders the nav alone.
      const extracted = extractNextJsxPage(raw, {
        resolveComponent: nestedResolver,
        resolveValue: nestedValues,
        component: importedName(options.source, tagName),
      });
      markdown = extracted.action ? ACTION_COMPONENT : extracted.markdown;
    }

    const trimmed = markdown.trim() || undefined;
    if (trimmed && trimmed !== ACTION_COMPONENT) {
      const relRef = path.relative(options.rootDir, targetFile).replace(/\\/g, "/");
      options.collectedHashes[relRef] = sha256(raw);
    }
    resolvedByTag.set(tagName, trimmed);
    return trimmed;
  };
}

function extractTitle(markdown: string, fallback: string): string {
  const withoutCodeFences = markdown.replace(/^[ \t]*```[^\n]*\r?\n[\s\S]*?^[ \t]*```[ \t]*$/gm, "");
  const h1 = withoutCodeFences.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return fallback;
}

type DirKind =
  | "next-app"
  | "pages-or-astro"
  | "remix-routes"
  | "sveltekit-routes"
  | "vite-spa"
  | "static-html"
  | "content";

async function hasMatchingFile(dir: string, pattern: RegExp, maxDepth = 3, depth = 0): Promise<boolean> {
  if (depth > maxDepth) return false;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await hasMatchingFile(full, pattern, maxDepth, depth + 1)) return true;
    } else if (pattern.test(entry.name)) {
      return true;
    }
  }
  return false;
}

function hasViteAppEntry(absDir: string): boolean {
  return (
    existsSync(path.join(absDir, "src", "App.tsx")) ||
    existsSync(path.join(absDir, "src", "App.jsx")) ||
    existsSync(path.join(absDir, "App.tsx")) ||
    existsSync(path.join(absDir, "App.jsx"))
  );
}

async function classifyDir(relDir: string, absDir: string): Promise<DirKind> {
  const normalized = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (normalized === "" || normalized === ".") {
    if (hasViteAppEntry(absDir)) {
      return "vite-spa";
    }
    return "static-html";
  }

  const segs = normalized.split("/");
  const last = segs[segs.length - 1];
  const lastTwo = segs.slice(-2).join("/");

  if (last === "routes" || lastTwo === "app/routes" || lastTwo === "src/routes") {
    if (await hasMatchingFile(absDir, /^\+page\.(svelte|md|svx)$/i, 4)) {
      return "sveltekit-routes";
    }
    if (existsSync(path.join(absDir, "index.html")) && !(await hasMatchingFile(absDir, /\.(tsx|jsx|ts|js)$/i, 2))) {
      return "static-html";
    }
    return "remix-routes";
  }

  if (hasViteAppEntry(absDir)) {
    if (last !== "app" || !(await hasMatchingFile(absDir, /^page\.(tsx|jsx|mdx|ts|js)$/, 3))) {
      return "vite-spa";
    }
  }

  if (last === "app" || lastTwo === "src/app") {
    if (
      existsSync(path.join(absDir, "index.html")) &&
      !(await hasMatchingFile(absDir, /^(page|layout)\.(tsx|jsx|mdx|ts|js)$/, 3))
    ) {
      return "static-html";
    }
    return "next-app";
  }

  if (last === "pages" || lastTwo === "src/pages") {
    return "pages-or-astro";
  }

  if (last === "content" || lastTwo === "src/content") {
    return "content";
  }

  if (
    existsSync(path.join(absDir, "index.html")) ||
    ((last === "dist" || last === "out" || last === "build" || lastTwo === "dist/assets") &&
      (await hasMatchingFile(absDir, /\.html?$/i, 3)) &&
      !(await hasMatchingFile(absDir, /\.(md|mdx|txt)$/i, 3)))
  ) {
    return "static-html";
  }

  return "content";
}

function deriveAppRoot(rootDir: string, relDir: string, kind: DirKind): string {
  const normalized = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized === ".") return path.resolve(rootDir);
  if (kind === "vite-spa" || kind === "static-html") {
    return path.resolve(rootDir, normalized);
  }
  const stripped = normalized
    .replace(/(?:^|\/)(?:src\/app|src\/pages|src\/routes|src\/content|app\/routes|app|pages|routes|content)$/, "");
  return stripped ? path.resolve(rootDir, stripped) : path.resolve(rootDir);
}

function deriveDirPrefix(relDir: string, kind: DirKind): string {
  if (kind !== "content") return "";
  const normalized = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized === ".") return "";
  const segs = normalized.split("/");
  const last = segs[segs.length - 1];
  if (last === "content") return "";
  return normalized;
}

const LOCALE_SEGMENT_RE = /^\[(locale|lang|language)\]$/i;

function hasDynamicSegment(segments: string[]): boolean {
  return segments.some((seg) => /^\[.*\]$/.test(seg));
}

/** Strips a leading i18n locale param (`[locale]`, `[lang]`, `[language]`) when the rest of the route is static. */
function stripLeadingLocaleSegment(routeSegments: string[]): string[] | null {
  if (routeSegments.length === 0 || !LOCALE_SEGMENT_RE.test(routeSegments[0])) return null;
  const rest = routeSegments.slice(1);
  if (hasDynamicSegment(rest)) return null;
  return rest;
}

/** A route with `[param]` segments: the pattern, the file that renders it, and any paths the repo lists for it. */
export interface DynamicRoute {
  pattern: string;
  sourceRef: string;
  /** Concrete paths from a literal `generateStaticParams` / `getStaticPaths`; empty when the repo can't list them. */
  paths: string[];
}

/**
 * Paths a page lists itself in a literal `generateStaticParams()` (Next app router) or `getStaticPaths()` (pages
 * router, Astro) return value: `[{ slug: "a" }, { slug: ["x", "y"] }]`. Anything computed returns [].
 */
export function staticParamPaths(source: string, pattern: string): string[] {
  const fn = /\b(?:generateStaticParams|getStaticPaths)\b[^{]*\{/.exec(source);
  if (!fn) return [];
  const body = source.slice(fn.index + fn[0].length, fn.index + fn[0].length + 20_000);
  const ret = /\breturn\s*(?:\{\s*paths\s*:\s*)?\[/.exec(body);
  if (!ret) return [];
  const listStart = ret.index + ret[0].length;
  let depth = 1;
  let end = listStart;
  for (; end < body.length && depth > 0; end++) {
    if (body[end] === "[") depth++;
    else if (body[end] === "]") depth--;
  }
  const list = body.slice(listStart, end - 1);
  const paths: string[] = [];
  // Each element: `{ slug: "a" }` or `{ params: { slug: "a" } }`, with string or string-array values only.
  for (const obj of list.matchAll(/\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
    const inner = obj[1].replace(/^\s*params\s*:\s*\{([\s\S]*)\}\s*,?\s*$/, "$1");
    const values = new Map<string, string>();
    let ok = true;
    for (const prop of inner.split(/,(?![^[]*\])/)) {
      if (!prop.trim()) continue;
      const m = prop.match(/^\s*["']?([\w$]+)["']?\s*:\s*(?:["'`]([^"'`$]*)["'`]|\[([^\]]*)\])\s*$/);
      if (!m) {
        ok = false;
        break;
      }
      if (m[2] !== undefined) values.set(m[1], encodeURIComponent(m[2]));
      else {
        const parts = [...m[3].matchAll(/["'`]([^"'`$]*)["'`]/g)].map((p) => encodeURIComponent(p[1]));
        values.set(m[1], parts.join("/"));
      }
    }
    if (!ok) return [];
    let missing = false;
    const filled = pattern.replace(/\[\[?(?:\.\.\.)?([\w$]+)\]?\]/g, (_, name: string) => {
      const v = values.get(name);
      if (v === undefined) missing = true;
      return v ?? "";
    });
    if (missing) continue;
    const clean = filled.replace(/\/+/g, "/").replace(/(.)\/$/, "$1") || "/";
    if (!paths.includes(clean)) paths.push(clean);
  }
  return paths;
}

const NEXT_LAYOUT_FILES = ["layout.tsx", "layout.jsx", "layout.ts", "layout.js"];

/** True when a Next.js layout between the page and the app dir says `robots: { index: false }`: it covers every page under it. */
function layoutNoindex(pageFile: string, appDir: string, cache: Map<string, boolean>): boolean {
  let dir = path.dirname(pageFile);
  while (dir.startsWith(appDir)) {
    let hit = cache.get(dir);
    if (hit === undefined) {
      hit = false;
      for (const name of NEXT_LAYOUT_FILES) {
        const file = path.join(dir, name);
        if (!existsSync(file)) continue;
        try {
          hit = Boolean(extractNextMetadata(readFileSync(file, "utf8")).noindex);
        } catch {
          hit = false;
        }
        break;
      }
      cache.set(dir, hit);
    }
    if (hit) return true;
    if (dir === appDir) break;
    dir = path.dirname(dir);
  }
  return false;
}

function remixFileToRoute(relFromDir: string): string | null {
  const normalizedPath = relFromDir.replace(/\\/g, "/");
  const withoutExt = normalizedPath.replace(/\.(tsx|jsx|mdx|md)$/i, "");
  const pathSegs = withoutExt.split("/").filter(Boolean);
  if (pathSegs.length === 0) return null;
  // Remix v2 route folders: `about/route.tsx` -> `/about`, `_index/route.tsx` -> `/`
  if (pathSegs.length >= 2 && pathSegs[pathSegs.length - 1].toLowerCase() === "route") {
    pathSegs.pop();
  }

  // Flat-route dot notation (Remix v2 / React Router v7), e.g. `_marketing.pricing`, `docs.getting-started`, `_index`
  const flatTokens: string[] = [];
  for (const seg of pathSegs) {
    if (seg.includes("[.]")) return null; // resource routes like robots[.]txt
    const dotParts = seg.split(".");
    for (const part of dotParts) {
      if (!part) continue;
      if (part.startsWith("$") || part.includes("$")) return null; // dynamic route param
      if (part === "_index" || part === "index") continue;
      if (part.startsWith("_")) {
        // Pathless layout prefix like `_marketing` — skip private ones, strip public layout prefix
        if (part === "_auth" || part === "_admin" || part === "_dashboard") return null;
        continue;
      }
      flatTokens.push(part);
    }
  }
  if (flatTokens.length > 0 && flatTokens[0].toLowerCase() === "api") return null;
  return flatTokens.length ? `/${flatTokens.join("/")}` : "/";
}

/** Next.js intercepting routes (`(.)photo`, `(..)feed`, `(...)login`) render another route in a modal. */
const INTERCEPTING_SEGMENT = /^\(\.{1,3}\)/;

/**
 * The URL a file serves, or null when it serves none. With `allowDynamic`, a page under `[slug]` segments returns its
 * pattern (`/blog/[slug]`) instead of null, so the build can read those pages from the live site.
 */
function filePathToRoute(relFromDir: string, dirPrefix: string, kind: DirKind, allowDynamic = false): string | null {
  const normalizedPath = relFromDir.replace(/\\/g, "/");
  const rawSegments = normalizedPath.split("/").filter(Boolean);
  if (rawSegments.length === 0) return null;

  if (kind === "next-app") {
    const fileName = rawSegments[rawSegments.length - 1].toLowerCase();
    if (!NEXT_APP_PAGE_FILES.has(fileName)) return null;
    const dirSegments = rawSegments.slice(0, -1);
    if (dirSegments.some((seg) => seg.startsWith("_") || INTERCEPTING_SEGMENT.test(seg))) return null;
    if (dirSegments.some((seg) => PRIVATE_ROUTE_GROUPS.has(seg.toLowerCase()))) return null;
    // Route groups `(marketing)` and parallel-route slots `@modal` don't appear in the URL.
    const routeSegments = dirSegments.filter((seg) => !/^\([^)]+\)$/.test(seg) && !seg.startsWith("@"));
    if (!allowDynamic && hasDynamicSegment(routeSegments)) {
      const unlocalized = stripLeadingLocaleSegment(routeSegments);
      if (!unlocalized) return null;
      return unlocalized.length ? `/${unlocalized.join("/")}` : "/";
    }
    return routeSegments.length ? `/${routeSegments.join("/")}` : "/";
  }

  if (kind === "sveltekit-routes") {
    const fileName = rawSegments[rawSegments.length - 1].toLowerCase();
    if (!SVELTE_PAGE_FILES.has(fileName)) return null;
    const dirSegments = rawSegments.slice(0, -1);
    if (dirSegments.some((seg) => seg.startsWith("_"))) return null;
    if (dirSegments.some((seg) => PRIVATE_ROUTE_GROUPS.has(seg.toLowerCase()))) return null;
    const routeSegments = dirSegments.filter((seg) => !/^\([^)]+\)$/.test(seg));
    if (!allowDynamic && hasDynamicSegment(routeSegments)) {
      const unlocalized = stripLeadingLocaleSegment(routeSegments);
      if (!unlocalized) return null;
      return unlocalized.length ? `/${unlocalized.join("/")}` : "/";
    }
    return routeSegments.length ? `/${routeSegments.join("/")}` : "/";
  }

  if (kind === "remix-routes") {
    return remixFileToRoute(normalizedPath);
  }

  if (kind === "pages-or-astro") {
    if (rawSegments[0].toLowerCase() === "api") return null;
    const lastBase = rawSegments[rawSegments.length - 1].replace(/\.[^.]+$/, "");
    if (lastBase.startsWith("_") || lastBase === "404" || lastBase === "500") return null;
    if (rawSegments.some((seg) => seg.startsWith("_"))) return null;
    const withoutExt = normalizedPath.replace(/\.(tsx|jsx|js|mdx|md|astro|txt|html)$/i, "");
    const segs = withoutExt.split("/").filter(Boolean);
    if (!allowDynamic && hasDynamicSegment(segs)) return null;
    const normalized = withoutExt.replace(/\/index$|^index$/i, "");
    return normalized ? `/${normalized}` : "/";
  }

  if (kind === "static-html") {
    const fileName = rawSegments[rawSegments.length - 1].toLowerCase();
    if (
      STATIC_HTML_IGNORED_FILES.has(fileName) ||
      /^google[0-9a-f]+\.html$/i.test(fileName) ||
      /\.(body|meta|partial|fragment)\.html$/i.test(fileName)
    ) {
      return null;
    }
    const withoutExt = normalizedPath.replace(/\.html$/i, "");
    const normalized = withoutExt.replace(/\/index$|^index$/i, "");
    return normalized ? `/${normalized}` : "/";
  }

  if (kind === "vite-spa") {
    return "/";
  }

  const withoutExt = normalizedPath.replace(/\.(md|mdx|txt|html)$/i, "");
  const normalized = withoutExt.replace(/\/index$|^index$/i, "");
  const prefix = dirPrefix.replace(/^\/+|\/+$/g, "");
  const joined = [prefix, normalized].filter(Boolean).join("/");
  return joined ? `/${joined}` : "/";
}

async function walkFiles(dir: string, kind: DirKind, out: string[], depth = 0, skipRootDocs = false): Promise<void> {
  if (kind === "vite-spa") {
    for (const candidate of [
      path.join(dir, "src", "App.tsx"),
      path.join(dir, "src", "App.jsx"),
      path.join(dir, "App.tsx"),
      path.join(dir, "App.jsx"),
    ]) {
      if (existsSync(candidate)) {
        out.push(candidate);
        break;
      }
    }
    return;
  }

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (kind === "next-app" && (entry.name.startsWith("_") || INTERCEPTING_SEGMENT.test(entry.name))) continue;
      if (kind === "pages-or-astro" && depth === 0 && entry.name.toLowerCase() === "api") continue;
      if (kind === "sveltekit-routes" && depth === 0 && entry.name.toLowerCase() === "api") continue;
      if (kind === "static-html" && skipRootDocs && depth === 0 && entry.name.toLowerCase() === "docs") continue;
      await walkFiles(full, kind, out, depth + 1, skipRootDocs);
    } else {
      const lowerName = entry.name.toLowerCase();
      const ext = path.extname(lowerName);
      if (kind === "next-app") {
        if (NEXT_APP_PAGE_FILES.has(lowerName)) out.push(full);
      } else if (kind === "sveltekit-routes") {
        if (SVELTE_PAGE_FILES.has(lowerName)) out.push(full);
      } else if (kind === "remix-routes") {
        if (REMIX_ROUTE_EXTENSIONS.has(ext)) out.push(full);
      } else if (kind === "pages-or-astro") {
        if (PAGES_ROUTER_EXTENSIONS.has(ext)) out.push(full);
      } else if (kind === "static-html") {
        if (ext === ".html") out.push(full);
      } else if (CONTENT_EXTENSIONS.has(ext)) {
        out.push(full);
      }
    }
  }
}

export async function extractRepoSources(options: {
  rootDir: string;
  siteUrl: string;
  contentDirs: string[];
  openApi?: OpenApiSourceOptions;
  /** Filled with the dynamic routes (`/blog/[slug]`) the repo can't render on its own; the build reads them live. */
  dynamicRoutes?: DynamicRoute[];
}): Promise<SourceDocument[]> {
  const docs: SourceDocument[] = [];
  const seenRoutes = new Set<string>();
  const tsconfigCache = new Map<string, TsconfigPaths | null>();

  const contentDirs =
    options.contentDirs.length > 0 ? options.contentDirs : (await detectRepoStructure(options.rootDir)).contentDirs;

  const absRoot = path.resolve(options.rootDir);
  let realRoot = absRoot;
  try {
    realRoot = realpathSync(absRoot);
  } catch {
    realRoot = absRoot;
  }
  // Every path below is under the real root. Imported components resolve to real paths, so a root reached through a
  // symlink (macOS tmpdir: /var -> /private/var) would otherwise key them `../../../private/var/...`.
  const rootDir = realRoot;
  const isInsideRoot = (p: string): boolean => {
    const inside = (cand: string, base: string) => cand === base || cand.startsWith(`${base}${path.sep}`);
    if (!inside(p, absRoot) && !inside(p, realRoot)) return false;
    try {
      return inside(realpathSync(p), realRoot);
    } catch {
      return false;
    }
  };

  for (const relDir of contentDirs) {
    const absDir = path.resolve(rootDir, relDir);
    if (!isInsideRoot(absDir)) continue;
    try {
      const info = await stat(absDir);
      if (!info.isDirectory()) continue;
    } catch {
      continue;
    }

    const kind = await classifyDir(relDir, absDir);
    const appRoot = deriveAppRoot(rootDir, relDir, kind);
    const dirPrefix = deriveDirPrefix(relDir, kind);
    const files: string[] = [];
    const skipRootDocs = kind === "static-html" && absDir === rootDir;
    await walkFiles(absDir, kind, files, 0, skipRootDocs);
    // Process concrete non-localized routes before `[locale]`/`[lang]` routes so static pages win on collision.
    files.sort((a, b) => {
      const aLoc = /(?:^|[/\\])\[(locale|lang|language)\](?:[/\\]|$)/i.test(path.relative(absDir, a)) ? 1 : 0;
      const bLoc = /(?:^|[/\\])\[(locale|lang|language)\](?:[/\\]|$)/i.test(path.relative(absDir, b)) ? 1 : 0;
      return aLoc - bLoc || a.localeCompare(b);
    });

    // For Vite SPAs, read index.html <title>/<meta description> as fallback metadata.
    let viteIndexMeta: { title?: string; description?: string; noindex?: boolean } = {};
    if (kind === "vite-spa") {
      try {
        const indexHtml = await readFile(path.join(absDir, "index.html"), "utf8");
        viteIndexMeta = extractHeadMetadata(indexHtml);
      } catch {
        // Optional index.html
      }
    }

    const fileCache = new Map<string, string | null>();
    const layoutCache = new Map<string, boolean>();
    for (const file of files) {
      const relFromDir = path.relative(absDir, file);
      const route = filePathToRoute(relFromDir, dirPrefix, kind);
      if (kind === "next-app" && layoutNoindex(file, absDir, layoutCache)) continue;
      const relRef = path.relative(rootDir, file).replace(/\\/g, "/");
      if (!route) {
        // A `[slug]` page has no text of its own to read: record it, and the build reads its pages from the live site.
        const pattern = filePathToRoute(relFromDir, dirPrefix, kind, true);
        if (!pattern || !options.dynamicRoutes || isPrivateAppRoute(pattern)) continue;
        const raw = await readFile(file, "utf8");
        const meta = /\.mdx?$/i.test(file) ? stripFrontmatter(raw) : extractNextMetadata(raw);
        if (meta.noindex) continue;
        options.dynamicRoutes.push({ pattern, sourceRef: relRef, paths: staticParamPaths(raw, pattern) });
        continue;
      }
      if (seenRoutes.has(route)) continue;
      if (kind !== "content" && isPrivateAppRoute(route)) continue;

      const raw = await readFile(file, "utf8");
      const ext = path.extname(file).toLowerCase();
      const collectedHashes: Record<string, string> = { [relRef]: sha256(raw) };
      const valuesFor = (currentFile: string, source: string) =>
        makeValueResolver({ currentFile, source, rootDir, appRoot, fileCache, tsconfigCache, collectedHashes });

      let title: string | undefined;
      let description: string | undefined;
      let noindex = false;
      let markdown: string;
      if (ext === ".html") {
        const extracted = extractHtmlPage(raw);
        title = extracted.title;
        description = extracted.description;
        noindex = Boolean(extracted.noindex);
        markdown = extracted.markdown;
      } else if (ext === ".tsx" || ext === ".jsx" || ext === ".ts" || ext === ".js") {
        const resolveComponent = makeComponentResolver({
          currentFile: file,
          source: raw,
          rootDir: rootDir,
          appRoot,
          depth: 0,
          visited: new Set([file]),
          fileCache,
          tsconfigCache,
          collectedHashes,
        });
        const extracted = extractNextJsxPage(raw, { resolveComponent, resolveValue: valuesFor(file, raw) });
        title = extracted.title || (kind === "vite-spa" ? viteIndexMeta.title : undefined);
        description = extracted.description || (kind === "vite-spa" ? viteIndexMeta.description : undefined);
        noindex = Boolean(extracted.noindex || (kind === "vite-spa" && viteIndexMeta.noindex));
        markdown = extracted.markdown;
        if (kind === "vite-spa" && viteIndexMeta.description && !markdown.includes(viteIndexMeta.description)) {
          markdown = markdown ? `${viteIndexMeta.description}\n\n${markdown}` : viteIndexMeta.description;
        }
      } else if (ext === ".astro") {
        const resolveComponent = makeComponentResolver({
          currentFile: file,
          source: raw,
          rootDir: rootDir,
          appRoot,
          depth: 0,
          visited: new Set([file]),
          fileCache,
          tsconfigCache,
          collectedHashes,
        });
        const extracted = extractAstroPage(raw, { resolveComponent, resolveValue: valuesFor(file, raw) });
        title = extracted.title;
        description = extracted.description;
        noindex = Boolean(extracted.noindex);
        markdown = extracted.markdown;
      } else if (ext === ".svelte") {
        const resolveComponent = makeComponentResolver({
          currentFile: file,
          source: raw,
          rootDir: rootDir,
          appRoot,
          depth: 0,
          visited: new Set([file]),
          fileCache,
          tsconfigCache,
          collectedHashes,
        });
        const extracted = extractSveltePage(raw, { resolveComponent, resolveValue: valuesFor(file, raw) });
        title = extracted.title;
        description = extracted.description;
        noindex = Boolean(extracted.noindex);
        markdown = extracted.markdown;
      } else if (ext === ".mdx") {
        const stripped = stripFrontmatter(raw);
        const bodyWithoutFences = stripped.body.replace(/```[\s\S]*?```/g, "");
        const nextMeta = extractNextMetadata(bodyWithoutFences);
        title = stripped.title || nextMeta.title;
        description = stripped.description || nextMeta.description;
        noindex = Boolean(stripped.noindex || nextMeta.noindex);
        markdown = cleanMdxBody(stripped.body);
        if (stripped.description && !markdown.includes(stripped.description)) {
          markdown = markdown.startsWith("# ")
            ? markdown.replace(/^(# .+)$/m, `$1\n\n${stripped.description}`)
            : `${stripped.description}\n\n${markdown}`;
        }
      } else {
        const stripped = stripFrontmatter(raw);
        title = stripped.title;
        description = stripped.description;
        noindex = Boolean(stripped.noindex);
        markdown = stripped.body.trim();
      }
      if (noindex || !markdown) continue;

      seenRoutes.add(route);
      const resolvedTitle = title || extractTitle(markdown, route === "/" ? "Home" : path.basename(route));
      docs.push({
        route,
        title: resolvedTitle,
        ...(description?.trim() ? { description: description.trim() } : {}),
        markdown: markdown.startsWith("# ") ? markdown : `# ${resolvedTitle}\n\n${markdown}`,
        canonicalUrl: new URL(route, options.siteUrl).toString(),
        sourceRef: relRef,
        sourceHash: collectedHashes[relRef],
        sourceHashes: collectedHashes,
        owner: "generated",
      });
    }
  }

  const openApiResult = await extractOpenApiSources({
    rootDir: rootDir,
    siteUrl: options.siteUrl,
    openApi: options.openApi,
  });
  for (const doc of openApiResult.docs) {
    if (seenRoutes.has(doc.route)) continue;
    seenRoutes.add(doc.route);
    docs.push(doc);
  }

  return docs;
}
