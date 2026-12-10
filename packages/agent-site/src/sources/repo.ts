import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export interface SourceDocument {
  /** Normalized route path, e.g. "/" or "/pricing". */
  route: string;
  title: string;
  markdown: string;
  canonicalUrl: string;
  /** File path (repo mode) or URL (crawl mode) for lineage tracking. */
  sourceRef: string;
  /** SHA-256 of raw source content. */
  sourceHash: string;
  owner: "generated" | "curated" | "evidence";
  /** For curated overrides: map of sourceRef -> SHA-256 at the time the override was written. */
  basedOnHashes?: Record<string, string>;
}

const SUPPORTED_EXTENSIONS = new Set([".md", ".mdx", ".txt", ".html"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", ".next", ".letter", "dist", "build", ".vercel"]);

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function stripFrontmatter(raw: string): { title?: string; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { body: raw };
  const fm = match[1];
  const titleMatch = fm.match(/^title:\s*["']?(.+?)["']?\s*$/m);
  return {
    title: titleMatch?.[1]?.trim(),
    body: raw.slice(match[0].length),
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
  const h1 = markdown.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return fallback;
}

function filePathToRoute(relFromDir: string, dirPrefix: string): string {
  const withoutExt = relFromDir.replace(/\.(md|mdx|txt|html)$/i, "");
  const normalized = withoutExt.replace(/\\/g, "/").replace(/\/index$|^index$/i, "");
  const prefix = dirPrefix.replace(/^\/+|\/+$/g, "");
  const joined = [prefix, normalized].filter(Boolean).join("/");
  return joined ? `/${joined}` : "/";
}

async function walkFiles(dir: string, out: string[]): Promise<void> {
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
      await walkFiles(full, out);
    } else if (SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
}

export async function extractRepoSources(options: {
  rootDir: string;
  siteUrl: string;
  contentDirs: string[];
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

    const files: string[] = [];
    await walkFiles(absDir, files);
    files.sort();

    const dirPrefix = ["content", "src/content", "pages", "app"].includes(relDir) ? "" : relDir;
    for (const file of files) {
      const raw = await readFile(file, "utf8");
      const ext = path.extname(file).toLowerCase();
      const relFromDir = path.relative(absDir, file);
      const route = filePathToRoute(relFromDir, dirPrefix);
      if (seenRoutes.has(route)) continue;
      seenRoutes.add(route);

      let title: string | undefined;
      let markdown: string;
      if (ext === ".html") {
        markdown = htmlToMarkdown(raw);
      } else {
        const stripped = stripFrontmatter(raw);
        title = stripped.title;
        markdown = stripped.body.trim();
      }
      if (!markdown) continue;

      const resolvedTitle = title || extractTitle(markdown, route === "/" ? "Home" : path.basename(route));
      const relRef = path.relative(options.rootDir, file).replace(/\\/g, "/");
      docs.push({
        route,
        title: resolvedTitle,
        markdown: markdown.startsWith("# ") ? markdown : `# ${resolvedTitle}\n\n${markdown}`,
        canonicalUrl: new URL(route, options.siteUrl).toString(),
        sourceRef: relRef,
        sourceHash: sha256(raw),
        owner: "generated",
      });
    }
  }

  return docs;
}
