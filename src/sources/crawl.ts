import { isChromeElement, isLinkOnlyLine } from "./chrome.js";
import { sha256, type SourceDocument } from "./repo.js";
import { isSafePublicUrl } from "../net.js";

export { isSafePublicUrl };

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

/** The page's own summary: `<meta name="description">`, else `og:description`. */
function extractHtmlDescription(html: string): string | undefined {
  const head = html.split(/<\/head>/i)[0];
  let og: string | undefined;
  for (const m of head.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = m[1];
    const key = attrs.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = attrs.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const value = decodeHtmlEntities(content?.[1] ?? content?.[2] ?? "").replace(/\s+/g, " ").trim();
    if (!value) continue;
    if (key === "description") return value;
    if (key === "og:description") og ??= value;
  }
  return og;
}

/**
 * The raw HTML is an app shell a script fills in: an empty mount element (`<div id="root"></div>`), a `<noscript>`
 * asking for JavaScript, or a page that loads a script and has no text of its own beyond a loading message (a spinner
 * in the root, `<app-root>`, any mount id). A static page that is merely short has a heading or a sentence.
 */
export function looksClientRendered(html: string): boolean {
  const noscripts = [...html.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)].map((m) => m[1].replace(/<[^>]*>/g, " "));
  if (noscripts.some((t) => /javascript/i.test(t))) return true;
  const body = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  if (/<(?:div|main|section)\b[^>]*\bid\s*=\s*["']?(?:root|app|__next|__nuxt|___gatsby|svelte|application)["']?[^>]*>\s*<\/(?:div|main|section)>/i.test(body)) return true;
  if (!/<script\b/i.test(html)) return false;
  const text = decodeHtmlEntities(body.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  return /^(?:(?:loading|please wait|just a moment)\b.{0,40})?$/i.test(text);
}

/** The page runs a script (not only JSON data in a script tag), so its text may be filled in by the browser. */
function runsScript(html: string): boolean {
  return /<script\b(?![^>]*\btype\s*=\s*["']?application\/(?:ld\+)?json)/i.test(html);
}

/** One path for one page: `/x/index.html`, `/x/index`, `/x.md` and `/x/` are all `/x`. */
function samePagePath(pathname: string): string {
  const p = pathname.replace(/\.md$/i, "").replace(/(^|\/)index(?:\.html?)?$/i, "$1") || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p;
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

/**
 * Drops elements a reader never sees or hears (`hidden`, `aria-hidden="true"`) and interface that isn't
 * content (navigation, footers, buttons, forms, dialogs, tab strips, cookie banners: see chrome.ts), with
 * everything inside them.
 */
function stripNonContentElements(html: string): string {
  // One pass over the tags with an open-element stack; the ranges to drop are spliced out once at the end, so the
  // cost stays linear on pages with thousands of buttons or options.
  const tagRe = /<(\/?)([a-z][\w-]*)(\s(?:"[^"]*"|'[^']*'|[^"'>])*)?>/gi;
  interface Open {
    tag: string;
    attrs: string;
    start: number;
    openEnd: number;
    /** Dropped whole when it closes: hidden, or chrome (a <header> is decided from its inner markup). */
    candidate: boolean;
    /** A row: how many cells it has opened. */
    cells?: number;
    /** A cell that names its row or column, and the buttons in it, decided when the cell closes. */
    names?: boolean;
    buttons?: Array<[number, number]>;
  }
  const stack: Open[] = [];
  const enclosing = (...tags: string[]): Open | undefined => {
    for (let i = stack.length - 1; i >= 0; i--) if (tags.includes(stack[i].tag)) return stack[i];
    return undefined;
  };
  const ranges: Array<[number, number]> = [];
  // An element that never closes drops only its opening tag: nothing after it is known to be inside it.
  const dropOpenTagOnly = (o: Open) => {
    if (o.candidate) ranges.push([o.start, o.openEnd]);
    if (o.buttons) ranges.push(...o.buttons);
  };
  // A comparison table often puts a row's name in a button that opens a tooltip. When that button is all the naming
  // cell says, it is the name ("Data retention | 30 days"), not an action; beside other text it is an action. Text
  // already dropped (the tooltip's own, hidden) doesn't count: those ranges are the last ones, as they closed in the cell.
  const settleButtons = (cell: Open, end: number) => {
    const [only, ...more] = cell.buttons ?? [];
    if (!only) return;
    const inside: Array<[number, number]> = [only];
    for (let i = ranges.length - 1; i >= 0 && ranges[i][0] >= cell.openEnd; i--) inside.push(ranges[i]);
    inside.sort((a, b) => a[0] - b[0]);
    let beside = "";
    let at = cell.openEnd;
    for (const [a, b] of inside) {
      if (a > at) beside += html.slice(at, a);
      at = Math.max(at, b);
    }
    beside = (beside + html.slice(at, end)).replace(/<[^>]+>|&nbsp;|\s/gi, "");
    if (more.length > 0 || beside) ranges.push(only, ...more);
  };
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? "";
    if (m[1]) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].tag !== tag) i--;
      if (i < 0) continue;
      for (let j = stack.length - 1; j > i; j--) dropOpenTagOnly(stack[j]);
      const o = stack[i];
      stack.length = i;
      settleButtons(o, m.index);
      if (!o.candidate) continue;
      const hidden = o.attrs !== "" && isHiddenTag(o.attrs);
      if (tag === "button" && !hidden && isChromeElement(o.tag, o.attrs)) {
        const cell = enclosing("td", "th");
        if (cell?.names) {
          (cell.buttons ??= []).push([o.start, m.index + m[0].length]);
          continue;
        }
      }
      if (hidden || isChromeElement(o.tag, o.attrs, html.slice(o.openEnd, m.index))) ranges.push([o.start, m.index + m[0].length]);
      continue;
    }
    const hidden = attrs !== "" && isHiddenTag(attrs);
    const candidate = hidden || tag === "header" || isChromeElement(tag, attrs);
    if (VOID_TAGS.has(tag) || m[0].endsWith("/>")) {
      if (hidden || (candidate && isChromeElement(tag, attrs))) ranges.push([m.index, m.index + m[0].length]);
      continue;
    }
    const open: Open = { tag, attrs, start: m.index, openEnd: m.index + m[0].length, candidate };
    if (tag === "td" || tag === "th") {
      const row = enclosing("tr");
      const nth = row ? (row.cells = (row.cells ?? 0) + 1) : 0;
      open.names = tag === "th" || nth === 1;
    }
    stack.push(open);
  }
  for (const o of stack) dropOpenTagOnly(o);
  if (ranges.length === 0) return html;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = "";
  let at = 0;
  for (const [a, b] of ranges) {
    if (b <= at) continue;
    if (a > at) out += html.slice(at, a);
    at = Math.max(at, b);
  }
  return out + html.slice(at);
}

/** Elements that start a new line of text, so a card's label and the next card's never run together. */
const BLOCK_BREAK =
  /<\/?(?:div|section|article|aside|header|main|figure|figcaption|blockquote|table|thead|tbody|tfoot|tr|dl|dt|dd|ul|ol|details|summary|address|hgroup)\b[^>]*>/gi;
const LINK_OPEN = "\u0001";
const LINK_CLOSE = "\u0002";

/** Drops lines that are only short link labels (a link bar, a row of calls to action), then unmarks links. */
function dropLinkOnlyLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => {
      if (!line.includes(LINK_OPEN)) return true;
      const segments: Array<{ text: string; link: boolean }> = [];
      for (const part of line.split(LINK_OPEN)) {
        const close = part.indexOf(LINK_CLOSE);
        if (close === -1) segments.push({ text: part, link: false });
        else {
          segments.push({ text: part.slice(0, close), link: true });
          segments.push({ text: part.slice(close + 1), link: false });
        }
      }
      return !isLinkOnlyLine(segments);
    })
    .join("\n")
    .replace(/[\u0001\u0002]/g, "");
}

function htmlPageToMarkdown(html: string, title: string): string {
  html = stripNonContentElements(html.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ""));
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ?? html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const stripped = mainMatch ? mainMatch[1] : html.replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "");
  const hasExplicitH1 = /<h1[^>]*>[\s\S]*?<\/h1>/i.test(stripped);
  const withMarkers = stripped
    // A code sample stays a fenced block, its lines and indentation unbroken and never read as page text.
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, code: string) => `\n\`\`\`\n${code.replace(/<[^>]+>/g, "").replace(/\n/g, "\u0003").replace(/ /g, "\u0004").replace(/\t/g, "\u0005")}\n\`\`\`\n`)
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n\u0000H1\u0000 $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n\u0000H2\u0000 $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n\u0000H3\u0000 $1\n")
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "\n\u0000H4\u0000 $1\n")
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, `${LINK_OPEN}$1${LINK_CLOSE}`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1\n")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "\n$1\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi, " | ")
    .replace(BLOCK_BREAK, "\n")
    .replace(/<[^>]+>/g, " ");
  let fenceLen = 0;
  const cleaned = dropLinkOnlyLines(
    decodeHtmlEntities(withMarkers)
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      // A list item whose content was all interface leaves a bare bullet.
      .filter((line) => !/^[-*]$/.test(line))
      .join("\n"),
  )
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
        .replace(/^[ \t]*\u0000H3\u0000[ \t]*/, "### ")
        .replace(/^[ \t]*\u0000H4\u0000[ \t]*/, "#### ");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\u0003/g, "\n")
    .replace(/\u0004/g, " ")
    .replace(/\u0005/g, "\t")
    .trim();

  return hasExplicitH1 && cleaned.startsWith("# ") ? cleaned : `# ${title}\n\n${cleaned}`;
}

function internalLink(href: string, baseUrl: URL): string | null {
  try {
    const u = new URL(href, baseUrl);
    if (u.origin !== baseUrl.origin) return null;
    if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|pdf|zip|woff2?)$/i.test(u.pathname)) return null;
    u.search = "";
    u.hash = "";
    // A page's Markdown alternate (/cli.md) and /index are the same page as /cli and /.
    u.pathname = u.pathname.replace(/\.md$/i, "").replace(/(^|\/)index$/i, "$1") || "/";
    return u.toString();
  } catch {
    return null;
  }
}

function extractInternalLinks(html: string, baseUrl: URL): string[] {
  const links = new Set<string>();
  for (const match of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    const link = internalLink(match[1], baseUrl);
    if (link) links.add(link);
  }
  return [...links];
}

/** A page as a browser renders it, read by `renderPage` when the raw HTML has almost no text. */
export interface RenderedPage {
  markdown: string;
  title?: string | null;
  /** Links on the rendered page (absolute or relative); Markdown links in `markdown` are followed too. */
  links?: string[];
}

export type RenderPage = (url: string, sourceHash: string) => Promise<RenderedPage | null>;

/** A page that runs a script and whose raw HTML reads under this many characters is read as a browser renders it. */
export const MIN_PAGE_TEXT_CHARS = 400;

/** A page under MIN_PAGE_TEXT_CHARS that a rendered read replaced, or an app shell (looksClientRendered) it did not. */
export interface ThinPage {
  url: string;
  rendered: boolean;
}

function pageTextChars(markdown: string): number {
  return markdown
    .replace(/^# .*$/m, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

function renderedLinks(page: RenderedPage, baseUrl: URL): string[] {
  const hrefs = [...(page.links ?? []), ...[...page.markdown.matchAll(/(?<!!)\[[^\]\n]*\]\(([^\s)]+)/g)].map((m) => m[1])];
  return [...new Set(hrefs.map((h) => internalLink(h, baseUrl)).filter((l): l is string => Boolean(l)))];
}

const MAX_REDIRECTS = 5;
const MAX_CHILD_SITEMAPS = 5;
const ASSET_EXT_RE = /\.(png|jpe?g|gif|svg|webp|ico|css|js|pdf|zip|woff2?|xml|mp4|webm|mp3)$/i;

function isCanonicalSameHost(a: string, b: string): boolean {
  return a.toLowerCase().replace(/^www\./, "") === b.toLowerCase().replace(/^www\./, "");
}

function normalizeCrawlUrl(raw: string, baseUrl: URL): string | null {
  try {
    const u = new URL(raw, baseUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (baseUrl.protocol === "https:" && u.protocol !== "https:") return null;
    if (!isCanonicalSameHost(u.hostname, baseUrl.hostname)) return null;
    if (ASSET_EXT_RE.test(u.pathname)) return null;
    u.search = "";
    u.hash = "";
    // A page's Markdown alternate (/cli.md) and /index are the same page as /cli and /.
    u.pathname = u.pathname.replace(/\.md$/i, "").replace(/(^|\/)index$/i, "$1") || "/";
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
    return u.toString();
  } catch {
    return null;
  }
}

function extractSitemapLocs(xml: string): string[] {
  const locs: string[] = [];
  const regex = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const raw = decodeHtmlEntities(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
    if (raw) locs.push(raw);
  }
  return locs;
}

/** Sitemap URLs on the site's host, up to `maxUrls` of those `keep` accepts (all of them when it is omitted). */
async function discoverSitemapUrls(
  originUrl: URL,
  maxUrls: number,
  fetchFn: typeof fetch,
  keep?: (url: string) => boolean,
): Promise<string[]> {
  const found: string[] = [];
  const seen = new Set<string>();
  const sitemapQueue: string[] = [`${originUrl.origin}/sitemap.xml`];
  const visitedSitemaps = new Set<string>();
  let childSitemapsRead = 0;

  while (sitemapQueue.length > 0 && found.length < maxUrls) {
    const smUrl = sitemapQueue.shift()!;
    if (visitedSitemaps.has(smUrl) || !isSafePublicUrl(smUrl)) continue;
    visitedSitemaps.add(smUrl);

    let res: Response;
    let finalUrl: string;
    try {
      const fetched = await fetchPublicWithSafeRedirects(smUrl, originUrl.hostname, fetchFn);
      res = fetched.res;
      finalUrl = fetched.finalUrl;
    } catch {
      continue;
    }
    if (!res.ok) continue;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    let xml: string;
    try {
      xml = await res.text();
    } catch {
      continue;
    }
    if (!ct.includes("xml") && !xml.trimStart().startsWith("<")) continue;

    const base = new URL(finalUrl);
    const locs = extractSitemapLocs(xml);
    const isIndex = /<sitemapindex\b/i.test(xml);

    if (isIndex) {
      for (const loc of locs) {
        if (childSitemapsRead >= MAX_CHILD_SITEMAPS) break;
        try {
          const child = new URL(loc, base);
          if (!isCanonicalSameHost(child.hostname, originUrl.hostname)) continue;
          if (!visitedSitemaps.has(child.toString())) {
            sitemapQueue.push(child.toString());
            childSitemapsRead++;
          }
        } catch {
          // ignore malformed child sitemap URL
        }
      }
      continue;
    }

    for (const loc of locs) {
      if (found.length >= maxUrls) break;
      const normalized = normalizeCrawlUrl(loc, base);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        if (keep && !keep(normalized)) continue;
        found.push(normalized);
      }
    }
  }

  return found;
}

/** `acme.com` and `www.acme.com`: the one redirect between hosts a site's own homepage commonly makes. */
function isWwwTwin(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x === `www.${y}` || y === `www.${x}`;
}

/** The page asks not to be indexed (`X-Robots-Tag`, or `<meta name="robots">` in its live `<head>`). */
function isNoindex(res: Response, raw: string): boolean {
  if (/noindex/i.test(res.headers.get("x-robots-tag") ?? "")) return true;
  if (!(res.headers.get("content-type") ?? "").includes("text/html")) return false;
  const head = raw.replace(/<!--[\s\S]*?-->/g, "").split(/<\/head>/i)[0];
  const robots = head.match(/<meta\b[^>]*\bname=["']robots["'][^>]*>/i)?.[0];
  return Boolean(robots && /noindex/i.test(robots));
}

/** `shop.acme.com` under `acme.com` (or `www.acme.com`): a host the same owner controls. */
function isSubdomainOf(host: string, parent: string): boolean {
  return host.toLowerCase().endsWith(`.${parent.toLowerCase().replace(/^www\./, "")}`);
}

async function fetchPublicWithSafeRedirects(
  startUrl: string,
  expectedHostname: string,
  fetchFn: typeof fetch,
  allowSubdomain = false,
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = startUrl;
  let requireHttps = new URL(startUrl).protocol === "https:";
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isSafePublicUrl(currentUrl)) {
      throw new Error(`Refusing to follow redirect to non-public URL: ${currentUrl}`);
    }
    const parsed = new URL(currentUrl);
    if (
      !isCanonicalSameHost(parsed.hostname, expectedHostname) &&
      !(allowSubdomain && isSubdomainOf(parsed.hostname, expectedHostname))
    ) {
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

/** Pages people ask about most: crawled first when the page budget can't cover the whole site. */
const KEY_PAGE = /^\/(?:pricing|plans?|about|about-us|company|security|trust|faq|faqs|docs|documentation|product|products|features|platform|customers|contact|contact-us|enterprise|integrations|careers|jobs|support|how-it-works|solutions|compare|why-[\w-]+)$/i;

/**
 * Crawl order within the page budget: the homepage, then key pages, then shallow paths before deep ones, and dated
 * or paginated posts last. Ties keep discovery order.
 */
export function crawlRank(url: string): number {
  let path: string;
  let found: string;
  try {
    found = new URL(url).pathname.replace(/\/+$/, "") || "/";
    path = samePagePath(found);
  } catch {
    return 1e9;
  }
  // /pricing/index.html ranks as /pricing, just behind that address itself.
  const longer = path === found ? 0 : 1;
  if (path === "/") return -100 + longer;
  const depth = path.split("/").filter(Boolean).length;
  let score = depth * 10 + longer;
  if (KEY_PAGE.test(path)) score -= 25;
  if (/\/(?:19|20)\d\d\b|\/page\/\d+|\/tags?\/|\/authors?\//i.test(path)) score += 20;
  return score;
}

export async function crawlPublicSite(options: {
  siteUrl: string;
  maxPages: number;
  fetchImpl?: typeof fetch;
  /** Reads a page whose raw HTML is thin as a browser renders it; null keeps the raw read. */
  renderPage?: RenderPage;
  onThinPage?: (page: ThinPage) => void;
}): Promise<SourceDocument[]> {
  if (!isSafePublicUrl(options.siteUrl)) {
    throw new Error(`Refusing to crawl non-public URL: ${options.siteUrl}`);
  }
  const fetchFn = options.fetchImpl ?? fetch;
  let originUrl = new URL(options.siteUrl);
  const startUrl = originUrl.origin + "/";
  const queue: string[] = [startUrl];
  const visited = new Set<string>();
  const seenRoutes = new Set<string>();
  const docs: SourceDocument[] = [];
  let startError: string | null = null;

  // Seed with /sitemap.xml URLs so CMS/builder pages not linked from "/" are still discovered.
  const sitemapUrls = await discoverSitemapUrls(originUrl, options.maxPages * 2, fetchFn);
  for (const smUrl of sitemapUrls) {
    if (smUrl !== startUrl && queue.length < options.maxPages * 3) {
      queue.push(smUrl);
    }
  }

  while (queue.length > 0 && docs.length < options.maxPages) {
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (crawlRank(queue[i]) < crawlRank(queue[best])) best = i;
    const nextUrl = queue.splice(best, 1)[0];
    if (visited.has(nextUrl) || !isSafePublicUrl(nextUrl)) continue;
    visited.add(nextUrl);
    // Another address of a page already read. One not read yet is fetched as it was found: a host may serve only
    // /docs/index.html and not /docs.
    if (seenRoutes.has(samePagePath(new URL(nextUrl).pathname))) continue;

    let res: Response;
    let finalUrl: string;
    try {
      const fetched = await fetchPublicWithSafeRedirects(nextUrl, originUrl.hostname, fetchFn, nextUrl === startUrl);
      res = fetched.res;
      finalUrl = fetched.finalUrl;
      visited.add(finalUrl);
      // The homepage moved to a host of its own domain (acme.com -> www.acme.com or shop.acme.com): crawl that host.
      const finalHost = new URL(finalUrl).hostname;
      if (nextUrl === startUrl && finalHost !== originUrl.hostname) {
        const movedToSubdomain = !isWwwTwin(finalHost, originUrl.hostname);
        originUrl = new URL(new URL(finalUrl).origin);
        if (movedToSubdomain) {
          for (const smUrl of await discoverSitemapUrls(originUrl, options.maxPages * 2, fetchFn)) {
            if (queue.length < options.maxPages * 3 && !queue.includes(smUrl)) queue.push(smUrl);
          }
        }
      }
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
    // A redirect to a page already read (/old -> /new, /x -> /x/index.html) is that page again.
    const route = samePagePath(requestUrl.pathname);
    const finalRoute = samePagePath(resolvedUrl.pathname);
    if (seenRoutes.has(route) || (resolvedUrl.origin === originUrl.origin && seenRoutes.has(finalRoute))) continue;
    seenRoutes.add(route);
    if (resolvedUrl.origin === originUrl.origin) seenRoutes.add(finalRoute);
    const links = contentType.includes("text/html") ? extractInternalLinks(raw, resolvedUrl) : [];
    // A noindex page isn't published, but its links are still followed.
    if (!isNoindex(res, raw)) {
      let title = extractHtmlTitle(raw, route === "/" ? originUrl.hostname : route);
      let markdown = contentType.includes("text/markdown") ? raw.trim() : htmlPageToMarkdown(raw, title);
      let sourceHash = sha256(raw);
      const plainChars = pageTextChars(markdown);
      if (contentType.includes("text/html") && plainChars < MIN_PAGE_TEXT_CHARS && (runsScript(raw) || looksClientRendered(raw))) {
        const rendered = options.renderPage ? await options.renderPage(finalUrl, sha256(raw)).catch(() => null) : null;
        const better = rendered && pageTextChars(rendered.markdown) > plainChars;
        if (rendered) links.push(...renderedLinks(rendered, resolvedUrl));
        if (rendered && better) {
          title = rendered.title?.trim() || title;
          const text = rendered.markdown.trim();
          markdown = /^# /m.test(text) ? text : `# ${title}\n\n${text}`;
          // The HTML shell stays the same when the rendered text changes: drift is read from the text.
          sourceHash = sha256(markdown);
        }
        // A page with some text of its own that a rendered read didn't add to is only short: nothing to report.
        if (better || looksClientRendered(raw)) options.onThinPage?.({ url: finalUrl, rendered: Boolean(better) });
      }
      const description = contentType.includes("text/html") ? extractHtmlDescription(raw) : undefined;
      docs.push({
        route,
        title,
        ...(description ? { description } : {}),
        markdown,
        canonicalUrl: finalUrl,
        sourceRef: finalUrl,
        sourceHash,
        owner: "generated",
      });
    }

    for (const link of links) {
      // Links are always queued: the rank, not the order found, decides what the page budget covers.
      if (!visited.has(link) && !queue.includes(link) && queue.length < options.maxPages * 20) {
        queue.push(link);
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

/** `/blog/[slug]` -> a regex over URL paths. `[x]` is one segment, `[...x]` one or more, `[[...x]]` zero or more. */
export function routePatternRegex(pattern: string): RegExp {
  const esc = (s: string) => s.replace(/[.*+?^${}()|\\]/g, "\\$&");
  let re = "";
  for (const seg of pattern.split("/").filter(Boolean)) {
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(seg)) re += "(?:/[^?#]+)?";
    else if (/^\[\.\.\.[^\]]+\]$/.test(seg)) re += "/[^?#]+";
    else if (/^\[[^\]]+\]$/.test(seg)) re += "/[^/?#]+";
    else re += `/${esc(seg)}`;
  }
  return new RegExp(`^${re || "/"}/?$`, "i");
}

/**
 * The pages behind a repo's dynamic routes, read from the live site: the paths the repo lists itself
 * (`generateStaticParams`), then the site's sitemap URLs that match a pattern. A page marked noindex is skipped.
 */
export async function crawlDynamicRoutes(options: {
  siteUrl: string;
  routes: Array<{ pattern: string; paths: string[] }>;
  skipRoutes: Set<string>;
  maxPages: number;
  fetchImpl?: typeof fetch;
}): Promise<SourceDocument[]> {
  if (options.routes.length === 0 || options.maxPages <= 0 || !isSafePublicUrl(options.siteUrl)) return [];
  const fetchFn = options.fetchImpl ?? fetch;
  const originUrl = new URL(options.siteUrl);
  const regexes = options.routes.map((r) => routePatternRegex(r.pattern));
  const routeOf = (u: string) => {
    const p = new URL(u).pathname;
    return p === "/" ? "/" : p.replace(/\/+$/, "");
  };
  const candidates: string[] = [];
  const add = (u: string | null) => {
    if (!u || candidates.includes(u) || options.skipRoutes.has(routeOf(u))) return;
    candidates.push(u);
  };
  for (const r of options.routes) for (const p of r.paths) add(normalizeCrawlUrl(p, originUrl));
  let sitemap: string[] = [];
  try {
    // Only URLs a dynamic route matches count toward the cap, so a large sitemap of other pages can't use it up.
    const matches = (u: string) => regexes.some((re) => re.test(new URL(u).pathname));
    sitemap = await discoverSitemapUrls(originUrl, Math.max(options.maxPages * 4, 200), fetchFn, matches);
  } catch {
    sitemap = [];
  }
  for (const u of sitemap) if (regexes.some((re) => re.test(new URL(u).pathname))) add(u);

  const docs: SourceDocument[] = [];
  for (const url of candidates) {
    if (docs.length >= options.maxPages) break;
    try {
      const { res, finalUrl } = await fetchPublicWithSafeRedirects(url, originUrl.hostname, fetchFn);
      if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) continue;
      const raw = await res.text();
      if (isNoindex(res, raw)) continue;
      const route = routeOf(url);
      if (docs.some((d) => d.route === route)) continue;
      const title = extractHtmlTitle(raw, route);
      const description = extractHtmlDescription(raw);
      docs.push({
        route,
        title,
        ...(description ? { description } : {}),
        markdown: htmlPageToMarkdown(raw, title),
        canonicalUrl: finalUrl,
        sourceRef: finalUrl,
        sourceHash: sha256(raw),
        owner: "generated",
      });
    } catch {
      // One page failing to load doesn't stop the build.
    }
  }
  return docs;
}
