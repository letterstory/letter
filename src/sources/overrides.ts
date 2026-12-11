import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { sha256, type SourceDocument } from "./repo.js";

function parseOverrideFrontmatter(raw: string): {
  route?: string;
  title?: string;
  basedOnHashes?: Record<string, string>;
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { body: raw };
  const fm = match[1];
  const route = fm.match(/^route:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim();
  const title = fm.match(/^title:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim();

  // Parse optional YAML block:
  // based_on_hashes:
  //   docs/pricing.md: abc123...
  const basedOnHashes: Record<string, string> = {};
  const lines = fm.split(/\r?\n/);
  let inHashes = false;
  for (const line of lines) {
    if (/^based_on_hashes:\s*$/.test(line)) {
      inHashes = true;
      continue;
    }
    if (inHashes) {
      const kv = line.match(/^\s{2,}([^:]+):\s*["']?([a-f0-9]{8,64})["']?\s*$/i);
      if (kv) {
        basedOnHashes[kv[1].trim()] = kv[2].trim();
      } else if (/^\S/.test(line)) {
        inHashes = false;
      }
    }
  }

  return {
    route,
    title,
    basedOnHashes: Object.keys(basedOnHashes).length > 0 ? basedOnHashes : undefined,
    body: raw.slice(match[0].length),
  };
}

export async function loadCuratedOverrides(options: {
  rootDir: string;
  overridesDir: string;
  siteUrl: string;
}): Promise<SourceDocument[]> {
  const absDir = path.resolve(options.rootDir, options.overridesDir);
  try {
    const info = await stat(absDir);
    if (!info.isDirectory()) return [];
  } catch {
    return [];
  }

  const entries = await readdir(absDir, { withFileTypes: true });
  const docs: SourceDocument[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const full = path.join(absDir, entry.name);
    const raw = await readFile(full, "utf8");
    const parsed = parseOverrideFrontmatter(raw);
    const slug = entry.name.replace(/\.md$/i, "");
    const route = parsed.route || (slug === "index" ? "/" : `/${slug}`);
    const title = parsed.title || parsed.body.match(/^#\s+(.+)$/m)?.[1]?.trim() || slug;
    const relRef = path.relative(options.rootDir, full).replace(/\\/g, "/");

    docs.push({
      route,
      title,
      markdown: parsed.body.trim(),
      canonicalUrl: new URL(route, options.siteUrl).toString(),
      sourceRef: relRef,
      sourceHash: sha256(raw),
      owner: "curated",
      basedOnHashes: parsed.basedOnHashes,
    });
  }
  return docs;
}
