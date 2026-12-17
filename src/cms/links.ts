import { isSafePublicUrl } from "../net.js";

/** Where on a page a visible link sits: the nearest landmark around it, else the page's body. */
export const LINK_SPOTS = ["footer", "nav", "header", "body"] as const;
export type LinkSpot = { where: (typeof LINK_SPOTS)[number]; text: string };

/**
 * Which of the four entry points the setup prompt asks for (`agentSiteEntryPoints`) a site's home page and /llms.txt
 * carry: the hidden first line, the visible footer link, the `<head>` tag and the llms.txt line.
 */
export type LinkPlacements = { line: boolean; link: boolean; head: boolean; llms: boolean };

export type LinkPlacementKey = keyof LinkPlacements;

/** Optional per-placement enablement overrides. Omitted keys keep their default (enabled when applicable). */
export type LinkPlacementConfig = Partial<LinkPlacements>;

/** Optional per-placement custom wording overrides. Empty or omitted strings keep the measured default. */
export interface LinkWordingConfig {
  /** Text inside the visually hidden first line (`line`). */
  line?: string;
  /** Visible footer link label (`link`). */
  link?: string;
  /** Description or line for `/llms.txt` (`llms`). */
  llms?: string;
  /** `title` attribute on `<link rel="alternate" type="text/markdown">` (`head`). */
  head?: string;
}

/** Per-site overrides for which link placements to include and what wording each uses. */
export interface LinkConfig {
  placements?: LinkPlacementConfig;
  wording?: LinkWordingConfig;
}

export const LINK_PLACEMENT_KEYS = ["line", "link", "llms", "head"] as const satisfies readonly LinkPlacementKey[];

/** The words for each placement, once, for the CLI, the Letter app and anything else that lists them. */
export const LINK_PLACEMENTS: Record<keyof LinkPlacements, { label: string; hint: string }> = {
  line: { label: "Agent note", hint: "Hidden line at the top of every page. Optional." },
  link: { label: "Footer link", hint: "Visible on every page." },
  llms: { label: "llms.txt link", hint: "Near the top of /llms.txt." },
  head: { label: "Head link", hint: "Tag in each page's head." },
};

export interface SiteLinkCheckResult {
  /** Linked: a visible link or the hidden line on the page, and the llms.txt line or the head tag (`linkedBy`). */
  ok: boolean;
  linked: boolean;
  placements: LinkPlacements;
  host: string;
  homepageUrl: string;
  llmsUrl: string;
  homepageLinked: boolean;
  llmsLinked: boolean;
  discoveryLink: boolean;
  spot: LinkSpot | null;
  errors: string[];
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title"]);
const UNSEEN_TAGS = new Set(["template", "noscript", "script", "style"]);

function decodeEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (match, name: string) => {
      switch (name.toLowerCase()) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        case "nbsp":
          return " ";
        default:
          return match;
      }
    });
}

function parseAttributes(raw: string): Record<string, string> {
  const attribs: Record<string, string> = {};
  const attrRe = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attribs[key] = decodeEntities(val);
  }
  return attribs;
}

/**
 * React's streamed HTML sends late content inside `<div hidden id="S:0">` and a script (`$RC("B:0","S:0")`) moves it
 * into the page straight away, so a visitor sees it: openecommerce.ai's whole footer, 2026-12-15.
 */
function streamedSegment(name: string, attribs: Record<string, string>): boolean {
  return name === "div" && /^S:\d+$/.test(attribs.id ?? "");
}

function hides(name: string, attribs: Record<string, string>): boolean {
  return (
    UNSEEN_TAGS.has(name) ||
    ("hidden" in attribs && !streamedSegment(name, attribs)) ||
    attribs["aria-hidden"] === "true" ||
    /(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attribs.style ?? "")
  );
}

function landmarkOf(name: string, attribs: Record<string, string>): LinkSpot["where"] | null {
  const role = (attribs.role ?? "").toLowerCase();
  if (name === "footer" || role === "contentinfo") return "footer";
  if (name === "nav" || role === "navigation") return "nav";
  if (name === "header" || role === "banner") return "header";
  if (name === "html" || name === "body" || name === "main") return null;
  const named = `${attribs.id ?? ""} ${attribs.class ?? ""}`.toLowerCase();
  if (/\bfooter\b|site-footer|footer[-_]/.test(named)) return "footer";
  return null;
}

/** Whether `href` points at `https://<host>/` (the Agent Site index root, without query parameters). */
export function linksToIndex(href: string, host: string): boolean {
  try {
    const url = new URL(href, "https://page.invalid/");
    return url.origin === `https://${host.toLowerCase()}` && url.pathname === "/" && !url.search;
  } catch {
    return false;
  }
}

/** Whether a text file (e.g. `/llms.txt`) links to `host`'s index, excluding HTML catch-all responses. */
export function linksTo(text: string | null | undefined, host: string): boolean {
  if (!text || /<(?:!doctype\s+html|html|head|body)\b/i.test(text)) return false;
  return (text.match(/https?:\/\/[^\s<>()"'`[\]]+/gi) ?? []).some((url) => linksToIndex(url, host));
}

/** Whether HTML includes `<link rel="alternate" type="text/markdown">` pointing at `host` (`/` or `/llms.txt`). */
export function showsDiscoveryLinkTo(html: string | null | undefined, host: string): boolean {
  if (!html) return false;
  const targetOrigin = `https://${host.toLowerCase()}`;
  const length = html.length;
  let i = 0;
  let comment = html.indexOf("<!--");
  while (i < length) {
    if (comment !== -1 && comment < i) comment = html.indexOf("<!--", i);
    const tag = indexOfLinkTag(html, i);
    if (tag === -1) return false;
    if (comment !== -1 && comment < tag) {
      const end = html.indexOf("-->", comment + 4);
      if (end !== -1) {
        i = end + 3;
        continue;
      }
    }
    const gt = html.indexOf(">", tag + 5);
    if (gt === -1) return false;
    i = gt + 1;
    const attribs = parseAttributes(html.slice(tag + 5, html[gt - 1] === "/" ? gt - 1 : gt));
    const rel = (attribs.rel ?? "").toLowerCase().split(/\s+/);
    const type = (attribs.type ?? "").toLowerCase();
    if (!rel.includes("alternate") || !type.includes("text/markdown") || !attribs.href) continue;
    try {
      const u = new URL(attribs.href, "https://page.invalid/");
      if (u.origin === targetOrigin && (u.pathname === "/llms.txt" || u.pathname === "/")) return true;
    } catch {
      // ignore malformed href
    }
  }
  return false;
}

/** The index of the next `<link` tag start (case-insensitive, whole word) at or after `from`, or -1. */
function indexOfLinkTag(html: string, from: number): number {
  const re = /<link(?=[\s/>])/gi;
  re.lastIndex = from;
  const found = re.exec(html);
  return found ? found.index : -1;
}

/**
 * The first visible `<a href>` link to `host`'s index on a page, with its landmark and link text.
 * Links inside hidden elements (`hidden`, `aria-hidden="true"`, `display:none`, `visibility:hidden`,
 * `<template>`, `<noscript>`, `<script>`, `<style>`) do not count.
 */
export function linkSpotOf(html: string | null | undefined, host: string): LinkSpot | null {
  if (!html) return null;

  const open: Array<{ tag: string; hidden: boolean; landmark: LinkSpot["where"] | null; anchor: boolean }> = [];
  let found: LinkSpot | null = null;
  let text: string[] | null = null;
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (text && !open.at(-1)?.hidden) text.push(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i && text && !open.at(-1)?.hidden) {
      text.push(decodeEntities(html.slice(i, lt)));
    }

    // Comment
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // Doctype / declaration / processing instruction
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Find tag end respecting quoted attribute values
    let gt = -1;
    let quote = "";
    for (let j = lt + 1; j < len; j++) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = j;
        break;
      }
    }
    if (gt === -1) break;

    const rawTag = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!rawTag) continue;

    // Closing tag
    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      for (let k = open.length - 1; k >= 0; k--) {
        if (open[k].tag === closeName) {
          const popped = open.splice(k);
          for (const frame of popped) {
            if (frame.anchor && found && text) {
              found.text = text.join("").replace(/\s+/g, " ").trim().slice(0, 80);
              text = null;
            }
          }
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = tagBody.search(/\s/);
    const name = (spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx)).toLowerCase();
    if (!/^[a-z][a-z0-9:-]*$/.test(name)) continue;

    // Skip raw text tags (script, style, textarea, title) until their closing tag
    if (RAW_TEXT_TAGS.has(name) && !selfClosing) {
      const closeRe = new RegExp(`</${name}\\b[^>]*>`, "i");
      closeRe.lastIndex = 0;
      const rest = html.slice(i);
      const closeMatch = closeRe.exec(rest);
      i = closeMatch ? i + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    const attribs = spaceIdx === -1 ? {} : parseAttributes(tagBody.slice(spaceIdx + 1));
    const parent = open.at(-1);
    const hidden = (parent?.hidden ?? false) || hides(name, attribs);
    const landmark =
      parent?.landmark === "footer" ? "footer" : (landmarkOf(name, attribs) ?? parent?.landmark ?? null);
    const anchor = !found && !hidden && name === "a" && Boolean(attribs.href) && linksToIndex(attribs.href, host);

    if (anchor) {
      found = { where: landmark ?? "body", text: "" };
      text = [];
    }

    if (!selfClosing && !VOID_TAGS.has(name)) {
      open.push({ tag: name, hidden, landmark, anchor });
    } else if (anchor && found && text) {
      found.text = "";
      text = null;
    }
  }

  if (found && text) {
    found.text = text.join("").replace(/\s+/g, " ").trim().slice(0, 80);
  }
  return found;
}

/** Whether a page shows a visitor a visible link to `host`'s index. */
export function showsLinkTo(html: string | null | undefined, host: string): boolean {
  return linkSpotOf(html, host) !== null;
}

/** Elements whose content is not the hidden line: scripts, styles, templates and links (a visible link counts as `link`). */
const UNREAD_TAGS = new Set(["script", "style", "template", "a"]);

/**
 * The page's text with comments, and the content of scripts, styles, templates and links, left out. One pass: a page
 * made of thousands of unclosed tags (a customer's site is untrusted) costs no more than a well-formed one.
 */
function readableText(html: string): string {
  const out: string[] = [];
  const noCloser = new Set<string>();
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, lt), " ");
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end !== -1) {
        i = end + 3;
        continue;
      }
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) {
      out.push(html.slice(lt));
      break;
    }
    let j = lt + 1;
    while (j < gt && !/[\s/]/.test(html[j])) j++;
    const name = html.slice(lt + 1, j).toLowerCase();
    i = gt + 1;
    if (!UNREAD_TAGS.has(name) || noCloser.has(name)) continue;
    // Its content runs to the closing tag; with none, only the tag itself is dropped (and no later one has a closer either).
    const closer = new RegExp(`</${name}\\s*>`, "gi");
    closer.lastIndex = i;
    const found = closer.exec(html);
    if (found) i = found.index + found[0].length;
    else noCloser.add(name);
  }
  return out.join("");
}

/**
 * Whether a page's text names a URL on `host`: the hidden first line (`agentSiteEntryPoints().hidden`) names
 * `https://<host>/ask?q=…`. It is hidden from people on purpose, so unlike `linkSpotOf` hidden text counts; text in
 * attributes, scripts (a framework's payload), styles and comments does not. `askHost` is the site's own host (or its
 * hosts): a site that forwards `/ask` on its own domain names `https://<askHost>/ask`, which counts too, and only that path.
 */
export function namesAgentSite(
  html: string | null | undefined,
  host: string,
  options: { askHost?: string | string[] | null } = {},
): boolean {
  if (!html) return false;
  const text = readableText(html).replace(/&amp;/gi, "&");
  const origin = `https://${host.toLowerCase()}`;
  const askOrigins = (Array.isArray(options.askHost) ? options.askHost : [options.askHost])
    .filter((h): h is string => Boolean(h))
    .map((h) => `https://${h.toLowerCase()}`);
  return (text.match(/https?:\/\/[^\s<>"'`()]+/gi) ?? []).some((u) => {
    try {
      const url = new URL(u);
      return url.origin === origin || (url.pathname === "/ask" && askOrigins.includes(url.origin));
    } catch {
      return false;
    }
  });
}

/** Which entry points a home page and its /llms.txt carry for `host`. */
export function placementsOf(
  home: string | null | undefined,
  llms: string | null | undefined,
  host: string,
  options: { askHost?: string | string[] | null } = {},
): LinkPlacements {
  return {
    line: namesAgentSite(home, host, options),
    link: showsLinkTo(home, host),
    head: showsDiscoveryLinkTo(home, host),
    llms: linksTo(llms, host),
  };
}

/**
 * Whether those entry points link the Agent Site. By default, on the page a visible link or the hidden line (agents
 * read both), and for discovery the llms.txt line or the `<head>` tag. When `expected` is provided (e.g. a site
 * configured a subset of placements), each non-empty group present in `expected` must have at least one match.
 */
export function linkedBy(p: LinkPlacements, expected?: readonly LinkPlacementKey[]): boolean {
  if (!expected) return (p.link || p.line) && (p.llms || p.head);
  if (expected.length === 0) return false;
  const page = expected.filter((k) => k === "link" || k === "line");
  const disc = expected.filter((k) => k === "llms" || k === "head");
  const pageOk = page.length === 0 || page.some((k) => p[k]);
  const discOk = disc.length === 0 || disc.some((k) => p[k]);
  return pageOk && discOk;
}

const MAX_CHECK_BYTES = 2 * 1024 * 1024;

/** The response's text, up to 2 MiB: a site is untrusted and a link check never needs more than its first screens. */
async function readCappedText(res: Response): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, MAX_CHECK_BYTES);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  while (bytes < MAX_CHECK_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return text + decoder.decode();
}

/** Fetch a site's homepage and `/llms.txt` and check which entry points link to `agentHost`. */
export async function checkSiteLinks(options: {
  siteUrl: string;
  agentHost: string;
  expected?: readonly LinkPlacementKey[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<SiteLinkCheckResult> {
  const origin = new URL(options.siteUrl).origin;
  const host = options.agentHost.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  const homepageUrl = `${origin}/`;
  const llmsUrl = `${origin}/llms.txt`;
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const errors: string[] = [];

  const finalHosts = new Set<string>();
  const safeRead = async (targetUrl: string): Promise<string | null> => {
    if (!isSafePublicUrl(targetUrl)) {
      errors.push(`Refused non-public URL: ${targetUrl}`);
      return null;
    }
    try {
      const res = await fetchFn(targetUrl, {
        redirect: "follow",
        headers: { "user-agent": "LetterAgentSiteCheck/1.0" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        errors.push(`${targetUrl} returned HTTP ${res.status}`);
        return null;
      }
      if (targetUrl === homepageUrl && res.url) {
        try {
          finalHosts.add(new URL(res.url).hostname.toLowerCase());
        } catch {
          // no usable final address
        }
      }
      return await readCappedText(res);
    } catch (err) {
      errors.push(`${targetUrl}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  const [html, llmsText] = await Promise.all([safeRead(homepageUrl), safeRead(llmsUrl)]);
  const spot = linkSpotOf(html, host);
  const homepageLinked = spot !== null;
  const llmsLinked = linksTo(llmsText, host);
  const discoveryLink = showsDiscoveryLinkTo(html, host);
  // The site's own host, with and without www, and where its home page ended up (www often redirects to the apex).
  const own = new URL(origin).hostname.toLowerCase();
  const askHost = [...new Set([own, own.replace(/^www\./, ""), ...finalHosts])];
  const placements = placementsOf(html, llmsText, host, { askHost });
  const linked = linkedBy(placements, options.expected);

  return {
    ok: linked,
    linked,
    placements,
    host,
    homepageUrl,
    llmsUrl,
    homepageLinked,
    llmsLinked,
    discoveryLink,
    spot,
    errors,
  };
}
