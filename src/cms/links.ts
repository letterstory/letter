import { isSafePublicUrl } from "../net.js";

/** Where on a page a visible link sits: the nearest landmark around it, else the page's body. */
export const LINK_SPOTS = ["footer", "nav", "header", "body"] as const;
export type LinkSpot = { where: (typeof LINK_SPOTS)[number]; text: string };

export interface SiteLinkCheckResult {
  ok: boolean;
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
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, "");
  const linkRe = /<link\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(cleaned)) !== null) {
    const attribs = parseAttributes(match[1]);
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

/** Fetch a site's homepage and `/llms.txt` and check whether both link to `agentHost`. */
export async function checkSiteLinks(options: {
  siteUrl: string;
  agentHost: string;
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
      return await res.text();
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

  return {
    ok: homepageLinked && llmsLinked,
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
