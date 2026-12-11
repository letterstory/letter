import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cleanMdxBody, extractAstroPage, extractNextJsxPage, extractNextMetadata, parseLocalImports } from "./jsx.js";
import { extractOpenApiSources, type OpenApiSourceOptions } from "./openapi.js";

export interface SourceDocument {
  /** Normalized route path, e.g. "/" or "/pricing". */
  route: string;
  title: string;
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
const NEXT_APP_PAGE_FILES = new Set(["page.tsx", "page.jsx", "page.mdx"]);
const PAGES_ROUTER_EXTENSIONS = new Set([".tsx", ".jsx", ".mdx", ".md", ".astro", ".html", ".txt"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", ".next", ".letter", "dist", "build", ".vercel", ".astro"]);
const COMPONENT_EXTENSIONS = [".tsx", ".jsx", ".ts", ".js", ".astro", ".mdx"];
const MAX_COMPONENT_DEPTH = 3;
const DEFAULT_PRIVATE_ROUTE_PREFIXES = ["/api", "/auth", "/dashboard", "/admin", "/login", "/oauth", "/invite"];

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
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
    title: titleMatch?.[1]?.trim(),
    description: descMatch?.[1]?.trim(),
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

function resolveLocalModuleFile(specifier: string, fromFile: string, rootDir: string): string | null {
  const absRoot = path.resolve(rootDir);
  let realRoot = absRoot;
  try {
    realRoot = realpathSync(absRoot);
  } catch {
    realRoot = absRoot;
  }
  const candidates: string[] = [];
  if (specifier.startsWith(".")) {
    candidates.push(path.resolve(path.dirname(fromFile), specifier));
  } else if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
    const rest = specifier.slice(2);
    candidates.push(path.resolve(absRoot, "src", rest));
    candidates.push(path.resolve(absRoot, rest));
  } else {
    return null;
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

function makeComponentResolver(options: {
  currentFile: string;
  source: string;
  rootDir: string;
  depth: number;
  visited: Set<string>;
  fileCache: Map<string, string | null>;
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
    const targetFile = resolveLocalModuleFile(spec, options.currentFile, options.rootDir);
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
      depth: options.depth + 1,
      visited: nextVisited,
      fileCache: options.fileCache,
      collectedHashes: options.collectedHashes,
    });

    const ext = path.extname(targetFile).toLowerCase();
    let markdown = "";
    if (ext === ".astro") {
      markdown = extractAstroPage(raw, { resolveComponent: nestedResolver }).markdown;
    } else if (ext === ".mdx") {
      markdown = cleanMdxBody(stripFrontmatter(raw).body);
    } else {
      markdown = extractNextJsxPage(raw, { resolveComponent: nestedResolver }).markdown;
    }

    const trimmed = markdown.trim() || undefined;
    if (trimmed) {
      const relRef = path.relative(options.rootDir, targetFile).replace(/\\/g, "/");
      options.collectedHashes[relRef] = sha256(raw);
    }
    resolvedByTag.set(tagName, trimmed);
    return trimmed;
  };
}

function htmlToMarkdown(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "\n$1\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractTitle(markdown: string, fallback: string): string {
  const withoutCodeFences = markdown.replace(/^[ \t]*```[^\n]*\r?\n[\s\S]*?^[ \t]*```[ \t]*$/gm, "");
  const h1 = withoutCodeFences.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return fallback;
}

type DirKind = "next-app" | "pages-or-astro" | "content";

function classifyDir(relDir: string): DirKind {
  const normalized = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (normalized === "app" || normalized === "src/app") return "next-app";
  if (normalized === "pages" || normalized === "src/pages") return "pages-or-astro";
  return "content";
}

function hasDynamicSegment(segments: string[]): boolean {
  return segments.some((seg) => /^\[.*\]$/.test(seg));
}

function filePathToRoute(relFromDir: string, dirPrefix: string, kind: DirKind): string | null {
  const normalizedPath = relFromDir.replace(/\\/g, "/");
  const rawSegments = normalizedPath.split("/").filter(Boolean);
  if (rawSegments.length === 0) return null;

  if (kind === "next-app") {
    const fileName = rawSegments[rawSegments.length - 1].toLowerCase();
    if (!NEXT_APP_PAGE_FILES.has(fileName)) return null;
    const dirSegments = rawSegments.slice(0, -1);
    if (dirSegments.some((seg) => seg.startsWith("_") || seg.startsWith("@"))) return null;
    if (hasDynamicSegment(dirSegments)) return null;
    // Strip Next.js route groups like `(marketing)`
    const routeSegments = dirSegments.filter((seg) => !/^\([^)]+\)$/.test(seg));
    return routeSegments.length ? `/${routeSegments.join("/")}` : "/";
  }

  if (kind === "pages-or-astro") {
    if (rawSegments[0].toLowerCase() === "api") return null;
    const lastBase = rawSegments[rawSegments.length - 1].replace(/\.[^.]+$/, "");
    if (lastBase.startsWith("_")) return null;
    if (rawSegments.some((seg) => seg.startsWith("_"))) return null;
    const withoutExt = normalizedPath.replace(/\.(tsx|jsx|mdx|md|astro|txt|html)$/i, "");
    const segs = withoutExt.split("/").filter(Boolean);
    if (hasDynamicSegment(segs)) return null;
    const normalized = withoutExt.replace(/\/index$|^index$/i, "");
    return normalized ? `/${normalized}` : "/";
  }

  const withoutExt = normalizedPath.replace(/\.(md|mdx|txt|html)$/i, "");
  const normalized = withoutExt.replace(/\/index$|^index$/i, "");
  const prefix = dirPrefix.replace(/^\/+|\/+$/g, "");
  const joined = [prefix, normalized].filter(Boolean).join("/");
  return joined ? `/${joined}` : "/";
}

async function walkFiles(dir: string, kind: DirKind, out: string[], depth = 0): Promise<void> {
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
      if (kind === "next-app" && (entry.name.startsWith("_") || entry.name.startsWith("@"))) continue;
      if (kind === "pages-or-astro" && depth === 0 && entry.name.toLowerCase() === "api") continue;
      await walkFiles(full, kind, out, depth + 1);
    } else {
      const lowerName = entry.name.toLowerCase();
      const ext = path.extname(lowerName);
      if (kind === "next-app") {
        if (NEXT_APP_PAGE_FILES.has(lowerName)) out.push(full);
      } else if (kind === "pages-or-astro") {
        if (PAGES_ROUTER_EXTENSIONS.has(ext)) out.push(full);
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
}): Promise<SourceDocument[]> {
  const docs: SourceDocument[] = [];
  const seenRoutes = new Set<string>();

  for (const relDir of options.contentDirs) {
    const absDir = path.resolve(options.rootDir, relDir);
    try {
      const info = await stat(absDir);
      if (!info.isDirectory()) continue;
    } catch {
      continue;
    }

    const kind = classifyDir(relDir);
    const files: string[] = [];
    await walkFiles(absDir, kind, files);
    files.sort();

    const normalizedRelDir = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const dirPrefix = ["content", "src/content", "pages", "src/pages", "app", "src/app"].includes(normalizedRelDir)
      ? ""
      : normalizedRelDir;

    const fileCache = new Map<string, string | null>();
    for (const file of files) {
      const relFromDir = path.relative(absDir, file);
      const route = filePathToRoute(relFromDir, dirPrefix, kind);
      if (!route || seenRoutes.has(route)) continue;
      if ((kind === "next-app" || kind === "pages-or-astro") && isPrivateAppRoute(route)) continue;

      const raw = await readFile(file, "utf8");
      const ext = path.extname(file).toLowerCase();
      const relRef = path.relative(options.rootDir, file).replace(/\\/g, "/");
      const collectedHashes: Record<string, string> = { [relRef]: sha256(raw) };

      let title: string | undefined;
      let noindex = false;
      let markdown: string;
      if (ext === ".html") {
        noindex = /<meta\s+[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex[^"']*["'][^>]*>/i.test(raw) ||
          /<meta\s+[^>]*content=["'][^"']*noindex[^"']*["'][^>]*name=["']robots["'][^>]*>/i.test(raw);
        markdown = htmlToMarkdown(raw);
      } else if (ext === ".tsx" || ext === ".jsx") {
        const resolveComponent = makeComponentResolver({
          currentFile: file,
          source: raw,
          rootDir: options.rootDir,
          depth: 0,
          visited: new Set([file]),
          fileCache,
          collectedHashes,
        });
        const extracted = extractNextJsxPage(raw, { resolveComponent });
        title = extracted.title;
        noindex = Boolean(extracted.noindex);
        markdown = extracted.markdown;
      } else if (ext === ".astro") {
        const resolveComponent = makeComponentResolver({
          currentFile: file,
          source: raw,
          rootDir: options.rootDir,
          depth: 0,
          visited: new Set([file]),
          fileCache,
          collectedHashes,
        });
        const extracted = extractAstroPage(raw, { resolveComponent });
        title = extracted.title;
        noindex = Boolean(extracted.noindex);
        markdown = extracted.markdown;
      } else if (ext === ".mdx") {
        const stripped = stripFrontmatter(raw);
        const bodyWithoutFences = stripped.body.replace(/```[\s\S]*?```/g, "");
        const nextMeta = extractNextMetadata(bodyWithoutFences);
        title = stripped.title || nextMeta.title;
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
        noindex = Boolean(stripped.noindex);
        markdown = stripped.body.trim();
      }
      if (noindex || !markdown) continue;

      seenRoutes.add(route);
      const resolvedTitle = title || extractTitle(markdown, route === "/" ? "Home" : path.basename(route));
      docs.push({
        route,
        title: resolvedTitle,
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
    rootDir: options.rootDir,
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
