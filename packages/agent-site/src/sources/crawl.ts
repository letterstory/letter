import { sha256, type SourceDocument } from "./repo.js";

const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^::1$/,
  /^fc/i,
  /^fd/i,
];

export function isSafePublicUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase();
  return !BLOCKED_HOST_PATTERNS.some((re) => re.test(host));
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|(nbsp|amp|lt|gt|quot|apos));/g, (match, hex, dec, named) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (named) {
      return NAMED_ENTITIES[named] ?? match;
    }
    return match;
  });
}

function extractHtmlTitle(html: string, fallback: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (m) return decodeHtmlEntities(m[1]).replace(/\s+/g, " ").trim();
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) return decodeHtmlEntities(h1[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  return fallback;
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function isHiddenTag(attrs: string): boolean {
  for (const m of attrs.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)) {
    const name = m[1].toLowerCase();
    const value = (m[2] ?? "").replace(/^["']|["']$/g, "").toLowerCase();
    if (name === "hidden" || (name === "aria-hidden" && value === "true")) return true;
  }
  return false;
}

/** Drops elements a reader never sees or hears (`hidden`, `aria-hidden="true"`), with everything inside them. */
function stripHiddenElements(html: string): string {
  const openTag = /<([a-z][\w-]*)(\s(?:"[^"]*"|'[^']*'|[^"'>])*)?>/gi;
  let out = html;
  let m: RegExpExecArray | null;
  while ((m = openTag.exec(out)) !== null) {
    if (!m[2] || !isHiddenTag(m[2])) continue;
    const tag = m[1].toLowerCase();
    let end = m.index + m[0].length;
    if (!VOID_TAGS.has(tag) && !m[0].endsWith("/>")) {
      const nested = new RegExp(`<(/?)${tag}(?=[\\s/>])[^>]*>`, "gi");
      nested.lastIndex = end;
      let depth = 1;
      let t: RegExpExecArray | null;
      while ((t = nested.exec(out)) !== null) {
        if (!t[1] && t[0].endsWith("/>")) continue;
        depth += t[1] ? -1 : 1;
        if (depth === 0) {
          end = t.index + t[0].length;
          break;
        }
      }
    }
    out = out.slice(0, m.index) + out.slice(end);
    openTag.lastIndex = m.index;
  }
  return out;
}

function htmlPageToMarkdown(html: string, title: string): string {
  html = stripHiddenElements(html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ""));
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const body = mainMatch ? mainMatch[1] : html.replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "");
  const stripped = body.replace(/<(script|style|noscript|svg|nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, "");
  const hasExplicitH1 = /<h1[^>]*>[\s\S]*?<\/h1>/i.test(stripped);
  const withMarkers = stripped
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n\u0000H1\u0000 $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n\u0000H2\u0000 $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n\u0000H3\u0000 $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "\n$1\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  let fenceLen = 0;
  const cleaned = decodeHtmlEntities(withMarkers)
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((line) => {
      const fenceMatch = line.match(/^[ \t]*(`{3,})([^\n]*)$/);
      if (fenceMatch) {
        const ticks = fenceMatch[1].length;
        const rest = fenceMatch[2].trim();
        if (fenceLen === 0 && !rest.includes("`")) {
          fenceLen = ticks;
          return line;
        }
        if (ticks >= fenceLen && rest === "") {
          fenceLen = 0;
          return line;
        }
      }
      const escaped = fenceLen > 0 ? line : line.replace(/^[ \t]*(#{1,6}\s+)/, "\\$1");
      return escaped
        .replace(/^[ \t]*\u0000H1\u0000[ \t]*/, "# ")
        .replace(/^[ \t]*\u0000H2\u0000[ \t]*/, "## ")
        .replace(/^[ \t]*\u0000H3\u0000[ \t]*/, "### ");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return hasExplicitH1 && cleaned.startsWith("# ") ? cleaned : `# ${title}\n\n${cleaned}`;
}

function extractInternalLinks(html: string, baseUrl: URL): string[] {
  const links = new Set<string>();
  const regex = /href=["']([^"'#]+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    try {
      const u = new URL(match[1], baseUrl);
      if (u.origin !== baseUrl.origin) continue;
      if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|pdf|zip|woff2?)$/i.test(u.pathname)) continue;
      u.search = "";
      u.hash = "";
      // A page's Markdown alternate (/cli.md) and /index are the same page as /cli and /.
      u.pathname = u.pathname.replace(/\.md$/i, "").replace(/(^|\/)index$/i, "$1") || "/";
      links.add(u.toString());
    } catch {
      // ignore malformed href
    }
  }
  return [...links];
}

const MAX_REDIRECTS = 5;

async function fetchPublicWithSafeRedirects(
  startUrl: string,
  expectedHostname: string,
  fetchFn: typeof fetch,
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = startUrl;
  let requireHttps = new URL(startUrl).protocol === "https:";
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isSafePublicUrl(currentUrl)) {
      throw new Error(`Refusing to follow redirect to non-public URL: ${currentUrl}`);
    }
    const parsed = new URL(currentUrl);
    if (parsed.hostname.toLowerCase() !== expectedHostname.toLowerCase()) {
      throw new Error(`Refusing to follow cross-host redirect to ${currentUrl}`);
    }
    if (requireHttps && parsed.protocol !== "https:") {
      throw new Error(`Refusing to follow HTTPS-to-HTTP downgrade redirect to ${currentUrl}`);
    }
    if (parsed.protocol === "https:") requireHttps = true;
    const res = await fetchFn(currentUrl, {
      headers: { "user-agent": "LetterAgentSiteCompiler/0.1 (+https://letter.dev)" },
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return { res, finalUrl: currentUrl };
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return { res, finalUrl: currentUrl };
  }
  throw new Error(`Too many redirects while crawling ${startUrl}`);
}

export async function crawlPublicSite(options: {
  siteUrl: string;
  maxPages: number;
  fetchImpl?: typeof fetch;
}): Promise<SourceDocument[]> {
  if (!isSafePublicUrl(options.siteUrl)) {
    throw new Error(`Refusing to crawl non-public URL: ${options.siteUrl}`);
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const originUrl = new URL(options.siteUrl);
  const startUrl = originUrl.origin + "/";
  const queue: string[] = [startUrl];
  const visited = new Set<string>();
  const docs: SourceDocument[] = [];
  let startError: string | null = null;

  while (queue.length > 0 && docs.length < options.maxPages) {
    const nextUrl = queue.shift()!;
    if (visited.has(nextUrl) || !isSafePublicUrl(nextUrl)) continue;
    visited.add(nextUrl);

    let res: Response;
    let finalUrl: string;
    try {
      const fetched = await fetchPublicWithSafeRedirects(nextUrl, originUrl.hostname, fetchFn);
      res = fetched.res;
      finalUrl = fetched.finalUrl;
      visited.add(finalUrl);
    } catch (err) {
      if (nextUrl === startUrl) {
        startError = err instanceof Error ? err.message : String(err);
      }
      continue;
    }
    if (!res.ok) {
      if (nextUrl === startUrl) {
        startError = `HTTP ${res.status} ${res.statusText}`.trim();
      }
      continue;
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("text/markdown")) {
      if (nextUrl === startUrl) {
        startError = `Unsupported content-type: ${contentType || "unknown"}`;
      }
      continue;
    }

    const raw = await res.text();
    const requestUrl = new URL(nextUrl);
    const resolvedUrl = new URL(finalUrl);
    const route = requestUrl.pathname === "/" ? "/" : requestUrl.pathname.replace(/\/+$/, "");
    const title = extractHtmlTitle(raw, route === "/" ? originUrl.hostname : route);
    const markdown = contentType.includes("text/markdown") ? raw.trim() : htmlPageToMarkdown(raw, title);

    docs.push({
      route,
      title,
      markdown,
      canonicalUrl: finalUrl,
      sourceRef: finalUrl,
      sourceHash: sha256(raw),
      owner: "generated",
    });

    if (contentType.includes("text/html")) {
      for (const link of extractInternalLinks(raw, resolvedUrl)) {
        if (!visited.has(link) && queue.length + visited.size < options.maxPages * 3) {
          queue.push(link);
        }
      }
    }
  }

  if (docs.length === 0) {
    throw new Error(
      `Failed to crawl ${options.siteUrl}: ${startError || "no HTML or Markdown pages were retrieved"}`,
    );
  }

  return docs;
}
