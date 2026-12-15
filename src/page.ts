/**
 * The page a person sees when they open an Agent Site in a browser (`index.html`), themed by the site's brand kit:
 * their header, an ask box with cited answers, how to connect an agent, the discovery files and every page agents
 * read. The claim banner shows only when the URL hash carries a claim token (`#claim=<token>&exp=<unix seconds>`),
 * so the token is never in the page source. A site that is already someone's (`claimable: false`) has no banner at all.
 */
import { contrast, parseColor, type BrandKit } from "./sources/brand.js";

export interface PageEntry {
  route: string;
  title: string;
  markdownPath: string;
  canonicalUrl: string;
  words: number;
}

export interface ExampleAnswer {
  outcome: "answered" | "not_in_sources";
  /** A written answer whose `[n]` marks point at `citations[n - 1]`. Without it the page shows the citations' quotes. */
  text?: string;
  /** `n`: the citation's mark in `text`, when its marks aren't simply 1, 2, 3 in order. */
  citations: Array<{ route: string; title: string; canonicalUrl: string; quote: string; n?: number }>;
}

export interface AgentSitePageInput {
  name: string;
  siteUrl: string;
  agentHost: string;
  kit: BrandKit;
  pages: PageEntry[];
  examples: Array<{ question: string; answer: ExampleAnswer }>;
  discovery: string[];
  visitorScriptTag?: string;
  /** False for a site that already has an owner: the page leaves out the claim banner. Default true. */
  claimable?: boolean;
  /**
   * Answer pages the site serves beside the Markdown (a site published by Letter's app), listed as plain links so
   * crawlers reach every one. An href is http(s) or relative; anything else is dropped.
   */
  links?: Array<{ title: string; href: string }>;
}

const MAX_LINKS_SHOWN = 12;

const MAX_PAGE_CARDS = 12;

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** JSON safe inside <script type="application/json">: no `</script>`, no comment openers, no line separators. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const cssString = (s: string) => (s === "system-ui" ? "system-ui" : `"${s.replace(/["\\<>;{}\n\r\f]/g, "")}"`);
const HEX = /^#[0-9a-f]{6}$/i;
const cssColor = (s: string | undefined, fallback: string) => (s && HEX.test(s) ? s : fallback);
const cssRadius = (s: string) => (/^\d{1,4}(?:\.\d+)?(px|rem|em|%)$/.test(s) ? s : "10px");
const httpUrl = (s: string | undefined | null): string | null => {
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};

/** Strips a "Page | Brand" suffix from a title. */
export function shortTitle(title: string): string {
  const t = title.replace(/\s+[·|–—-]\s+[^·|–—-]*$/, "").trim();
  return t || title;
}

function fontCss(kit: BrandKit): { links: string; faces: string } {
  const links: string[] = [];
  const faces: string[] = [];
  const seen = new Set<string>();
  const { heading, body } = kit.fonts;
  // One family with a bold file for headings and a regular one for text: each file covers its half of the weights.
  const split = heading.family === body.family && heading.src !== body.src && (heading.weight ?? 700) > 500;
  for (const [f, weights] of [
    [heading, split ? "501 1000" : "100 900"],
    [body, split ? "1 500" : "100 900"],
  ] as const) {
    const src = httpUrl(f.src);
    if (!src || seen.has(src)) continue;
    seen.add(src);
    if (/^https:\/\/fonts\.googleapis\.com\/css2?\?/.test(src)) links.push(`<link rel="stylesheet" href="${escapeHtml(src)}">`);
    else
      faces.push(
        `@font-face{font-family:${cssString(f.family)};src:url(${JSON.stringify(src).replace(/[<>]/g, "")});font-weight:${weights};font-display:swap}`,
      );
  }
  return { links: links.join("\n"), faces: faces.join("") };
}

/** The ask questions' URL-safe markdown address: `pages/about.md` → `/about.md`, `pages/index.md` → `/index.md`. */
export function markdownUrl(markdownPath: string): string {
  return `/${markdownPath.replace(/^pages\//, "")}`;
}

const LETTER_TILES =
  '<i style="background:#F0DD6D;border-radius:2px"></i><i style="background:#9CD1F5;border-radius:50%"></i><i style="background:#EE724A;border-radius:9px 0 0 0"></i><i style="background:#9AF2E0;border-radius:50%"></i><i style="background:#EE724A;border-radius:2px"></i><i style="background:#9CD1F5;border-radius:0 9px 0 0"></i><i style="background:#9AF2E0;border-radius:0 0 0 9px"></i><i style="background:#F0DD6D;border-radius:50%"></i><i style="background:#9CD1F5;border-radius:2px"></i>';

const TICK =
  '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor" opacity=".18"/><path d="M6 10.2l2.6 2.6L14 7.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function buildAgentSitePage(input: AgentSitePageInput): string {
  const { kit, name } = input;
  const claimable = input.claimable !== false;
  const host = new URL(input.siteUrl).hostname.replace(/^www\./, "");
  const c = kit.colors;
  const dark = kit.scheme === "dark";
  const fonts = fontCss(kit);
  // Their own family first, for visitors who have it, then the Google Font that stands in for it.
  const stack = (f: BrandKit["fonts"]["heading"]) => (f.like ? `${cssString(f.like)},${cssString(f.family)}` : cssString(f.family));
  const headFamily = stack(kit.fonts.heading);
  const bodyFamily = stack(kit.fonts.body);
  const hw = Math.min(1000, Math.max(100, Math.round(kit.fonts.heading.weight ?? 700)));
  const accent = cssColor(c.accent, cssColor(c.ink, "#111111"));
  // The site's hero colour, as a band behind the ask box. The header stays on the page colour so the logo keeps its
  // own contrast.
  // In the band, a button or accent that blends into the hero colour (a brand that uses one colour for both)
  // takes the hero's ink instead, so the Ask button, focus ring and citation marks stay visible.
  const reads = (fg: string | undefined, bg: string) => {
    const f = fg ? parseColor(fg) : null;
    const b = parseColor(bg);
    return Boolean(f && b && contrast(f, b) >= 3);
  };
  const band = c.hero
    ? `.band{--bg:${cssColor(c.hero.bg, "#ffffff")};--ink:${cssColor(c.hero.ink, "#111111")};--mute:color-mix(in srgb,var(--ink) 72%,var(--bg));--line:color-mix(in srgb,var(--ink) 22%,var(--bg));--soft:color-mix(in srgb,var(--ink) 8%,var(--bg));--soft2:color-mix(in srgb,var(--ink) 13%,var(--bg));` +
      (reads(c.button.bg, c.hero.bg) ? "" : `--btn:${cssColor(c.hero.ink, "#111111")};--btn-ink:${cssColor(c.hero.bg, "#ffffff")};`) +
      (reads(c.accent, c.hero.bg) ? "" : `--acc:${cssColor(c.hero.ink, "#111111")};`) +
      "background:var(--bg);color:var(--ink)}"
    : "";

  const logo = kit.logo
    ? "svg" in kit.logo
      ? `${kit.logo.svg}${kit.logo.square ? `<span class="nm">${escapeHtml(name)}</span>` : ""}`
      : `<img src="${escapeHtml(httpUrl(kit.logo.src) ?? (/^data:image\/(?:png|webp|jpeg|svg\+xml)[;,]/.test(kit.logo.src) ? kit.logo.src : ""))}" alt="${escapeHtml(name)}">${kit.logo.square ? `<span class="nm">${escapeHtml(name)}</span>` : ""}`
    : `<span class="init">${escapeHtml((name.trim()[0] ?? "?").toUpperCase())}</span><span class="nm">${escapeHtml(name)}</span>`;

  const navLinks = kit.nav
    .slice(0, 5)
    .map((l) => {
      const href = httpUrl(l.href);
      return href ? `<a href="${escapeHtml(href)}">${escapeHtml(l.text)}</a>` : "";
    })
    .join("");
  const ctaHref = httpUrl(kit.cta?.href) ?? input.siteUrl;
  const ctaText = kit.cta?.text ?? `Visit ${host}`;

  const cards = input.pages.slice(0, MAX_PAGE_CARDS);
  const pageCards = cards
    .map(
      (p, i) =>
        `<button class="pg" type="button" data-i="${i}"><b>${escapeHtml(shortTitle(p.title))}</b><span><code>${escapeHtml(p.route)}</code><span>${p.words.toLocaleString("en-US")} words</span></span></button>`,
    )
    .join("");
  const more = input.pages.length > cards.length ? `And ${input.pages.length - cards.length} more pages.` : "";

  // Browsers drop whitespace and control characters before reading a scheme, so they go first; then only http(s) or
  // an address with no scheme at all (relative) is kept.
  const links = (input.links ?? [])
    .map((l) => ({ title: l.title, href: l.href.replace(/[\u0000-\u0020\u007f]/g, "") }))
    .filter((l) => l.title.trim() && l.href && (/^https?:\/\//i.test(l.href) || !l.href.includes(":")));
  const linkItem = (l: { title: string; href: string }) => `<li><a href="${escapeHtml(l.href)}">${escapeHtml(l.title)}</a></li>`;
  const answers = links.length
    ? `<section><div class="wrap">
    <h2>Answers</h2>
    <ul class="links">${links.slice(0, MAX_LINKS_SHOWN).map(linkItem).join("")}</ul>${
      links.length > MAX_LINKS_SHOWN
        ? `\n    <details class="more"><summary>All ${links.length} answers</summary><ul class="links">${links.slice(MAX_LINKS_SHOWN).map(linkItem).join("")}</ul></details>`
        : ""
    }
  </div></section>`
    : "";

  const files = input.discovery
    .map((p) => `<li><a href="/${escapeHtml(p)}">${TICK}<code>/${escapeHtml(p)}</code></a></li>`)
    .join("");

  const data = {
    name,
    host,
    agentHost: input.agentHost,
    siteUrl: input.siteUrl,
    examples: input.examples,
    // Every page, so a deep link (/about) opens its panel even when it has no card.
    pages: input.pages.map((p) => ({ r: p.route, t: p.title, md: markdownUrl(p.markdownPath), u: p.canonicalUrl })),
    cards: cards.length,
  };

  const chips = input.examples
    .map((e, i) => `<button type="button" data-i="${i}">${escapeHtml(e.question)}</button>`)
    .join("");

  return `<!doctype html>
<html lang="en" style="color-scheme:${dark ? "dark" : "light"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ask ${escapeHtml(name)} · Agent Site</title>
<meta name="description" content="${escapeHtml(`Ask ${name} anything. Answers quoted from ${host}, with sources.`)}">
<link rel="canonical" href="${escapeHtml(input.siteUrl)}">${httpUrl(kit.icon) ? `\n<link rel="icon" href="${escapeHtml(httpUrl(kit.icon)!)}">` : ""}${input.visitorScriptTag ? `\n${input.visitorScriptTag}` : ""}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Ibarra+Real+Nova:wght@400&family=DM+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400&display=swap">
${fonts.links}
<style>
${fonts.faces}
:root{--bg:${cssColor(c.bg, "#ffffff")};--ink:${cssColor(c.ink, "#111111")};--acc:${accent};--btn:${cssColor(c.button.bg, "#111111")};--btn-ink:${cssColor(c.button.ink, "#ffffff")};--r:${cssRadius(c.button.radius)};--head:${headFamily};--hw:${hw};--body:${bodyFamily};
--rc:min(var(--r),12px);--mute:color-mix(in srgb,var(--ink) 62%,var(--bg));--line:color-mix(in srgb,var(--ink) 14%,var(--bg));
--soft:color-mix(in srgb,var(--ink) 5%,var(--bg));--soft2:color-mix(in srgb,var(--ink) 9%,var(--bg));
--mono:"JetBrains Mono",ui-monospace,Menlo,monospace}
${band}
*{box-sizing:border-box;min-width:0}
html,body{margin:0}
body{background:var(--bg);color:var(--ink);font:16px/1.55 var(--body),system-ui,sans-serif;overflow-x:clip}
a{color:inherit}button,input{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
code,pre{font-family:var(--mono);font-size:13.5px}pre{overflow-x:auto;margin:0}code{overflow-wrap:anywhere}
.wrap{max-width:1180px;margin:0 auto;padding-inline:max(16px,4vw)}
.btn{background:var(--btn);color:var(--btn-ink);border:0;border-radius:var(--r);font-weight:500;padding:0 18px;min-height:42px;display:inline-flex;align-items:center;text-decoration:none;cursor:pointer;white-space:nowrap}
.btn:hover{filter:brightness(1.06)}
.claim{position:sticky;top:0;z-index:5;background:#201e1f;color:#f3f1ec;font-family:"DM Sans",system-ui,sans-serif;box-shadow:0 6px 24px #0005}
.claim[hidden]{display:none}
.claim .wrap{display:flex;flex-wrap:wrap;gap:12px 22px;align-items:center;padding-block:14px}
.claim .tiles{display:grid;grid-template-columns:repeat(3,9px);gap:2px;flex:none}
.claim .tiles i{width:9px;height:9px;display:block}
.claim .msg{flex:1 1 300px;display:grid;gap:2px}
.claim .msg b{font:400 22px/1.15 "Ibarra Real Nova",Georgia,serif}
.claim .msg span{color:#bdb7b0;font-size:14.5px}
.clock{display:flex;gap:6px;flex:none}
.clock div{background:#2f2b2c;border:1px solid #403b3c;border-radius:8px;padding:5px 9px;text-align:center;min-width:52px}
.clock strong{display:block;font:500 20px/1.1 "DM Sans",system-ui;font-variant-numeric:tabular-nums}
.clock small{font-size:11.5px;color:#a39e98}
.claim a.go{background:#ee724a;color:#201e1f;text-decoration:none;font-weight:600;font-size:16px;border-radius:8px;padding:0 22px;min-height:48px;display:inline-flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.claim a.go:hover{background:#f4885f}
@media(max-width:640px){.claim .msg b{font-size:19px}.clock div{min-width:46px}.claim a.go{flex:1;justify-content:center}.clock div:last-child{display:none}}
header .wrap{display:flex;align-items:center;gap:22px;padding-block:16px;border-bottom:1px solid var(--line)}
.logo{display:flex;align-items:center;gap:10px;text-decoration:none;height:30px;color:var(--ink);flex:none;max-width:45%}
.logo svg,.logo img{height:100%;width:auto;max-width:180px;display:block;object-fit:contain}
.logo .init{width:30px;height:30px;border-radius:8px;background:var(--ink);color:var(--bg);display:grid;place-items:center;font:800 17px/1 var(--head),system-ui}
.logo .nm{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tag{font-size:12.5px;color:var(--mute);border:1px solid var(--line);border-radius:999px;padding:2px 9px;white-space:nowrap}
nav{display:flex;gap:20px;margin-left:auto;align-items:center;font-size:14.5px}
nav a{text-decoration:none;color:var(--mute);white-space:nowrap}nav a:hover{color:var(--ink)}
@media(max-width:860px){nav a:not(.btn){display:none}}
@media(max-width:420px){.tag{display:none}}
.hero{padding-block:clamp(32px,6vw,72px) clamp(28px,4vw,44px)}
h1{font:var(--hw) clamp(36px,5.6vw,66px)/1.04 var(--head),system-ui,sans-serif;letter-spacing:-.01em;margin:0 0 24px;max-width:20ch;overflow-wrap:anywhere}
.ask{background:var(--soft);border:1px solid var(--line);border-radius:calc(var(--rc) + 6px);padding:clamp(14px,2.2vw,24px)}
.ask form{display:flex;gap:8px;background:var(--bg);border:1px solid var(--line);border-radius:max(var(--rc),min(var(--r),26px));padding:5px 5px 5px 16px;align-items:center}
.ask form:focus-within{border-color:var(--ink)}
.ask input{flex:1;background:none;border:0;font-size:17px;padding:9px 0;outline:none}
.ask input::placeholder{color:var(--mute)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chips button{background:none;border:1px solid var(--line);color:var(--mute);border-radius:999px;padding:7px 13px;min-height:38px;cursor:pointer;font-size:14px;text-align:left}
.chips button:hover{color:var(--ink);border-color:var(--mute)}
.ans{margin-top:20px;padding-top:18px;border-top:1px solid var(--line);display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:24px}
.ans .q{color:var(--mute);font-size:14px;margin:0 0 8px}
.ans .a{font-size:17.5px;line-height:1.6;margin:0;white-space:pre-line;overflow-wrap:anywhere}
.ans sup{color:var(--acc);font-weight:700;font-size:11.5px;margin-left:2px}
.srcs{display:grid;gap:8px;align-content:start}
.srcs h3{margin:0;font-size:13px;font-weight:500;color:var(--mute)}
.src{display:block;text-decoration:none;background:var(--bg);border:1px solid var(--line);border-radius:var(--rc);padding:10px 13px}
.src:hover{border-color:var(--mute)}
.src b{display:flex;gap:8px;font-weight:600;font-size:14px}.src b i{font-style:normal;color:var(--acc);font-size:12px}
.src span{display:block;color:var(--mute);font-size:13px;margin-top:2px;overflow-wrap:anywhere}
.meta{margin-top:14px;color:var(--mute);font-size:13px}
.gap{font-size:17.5px;margin:0}
.gap+p{color:var(--mute);font-size:14px;margin:8px 0 0}
@media(max-width:760px){.ans{grid-template-columns:minmax(0,1fr)}}
section{padding-block:clamp(28px,4vw,52px);border-top:1px solid var(--line)}
h2{font:var(--hw) clamp(26px,3.2vw,36px)/1.08 var(--head),system-ui,sans-serif;margin:0 0 6px}
.lede{color:var(--mute);margin:0 0 20px}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:clamp(24px,4vw,56px)}
@media(max-width:860px){.cols{grid-template-columns:minmax(0,1fr)}}
.tabs{display:flex;gap:4px;background:var(--soft);border-radius:calc(var(--rc) + 2px);padding:4px;overflow-x:auto}
.tabs button{flex:1 0 auto;border:0;background:none;border-radius:var(--rc);padding:7px 13px;min-height:38px;cursor:pointer;color:var(--mute)}
.tabs button[aria-pressed=true]{background:var(--bg);color:var(--ink);box-shadow:0 1px 2px #0002}
.cmd{position:relative;margin-top:10px;background:var(--soft);border:1px solid var(--line);border-radius:var(--rc);padding:16px}
.cmd pre{padding-right:72px;line-height:1.6}
.copy{position:absolute;top:9px;right:9px;min-height:34px;padding:0 12px;font-size:13px}
.files{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:8px}
.files a{display:flex;align-items:center;gap:10px;text-decoration:none;border:1px solid var(--line);border-radius:var(--rc);padding:10px 13px;min-height:46px}
.files a:hover{border-color:var(--mute)}
.files svg{flex:none;color:var(--acc)}
.pages{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:8px}
.pg{text-align:left;background:var(--soft);border:1px solid transparent;border-radius:var(--rc);padding:14px;cursor:pointer;display:grid;gap:4px;min-height:84px}
.pg:hover{border-color:var(--line);background:var(--soft2)}
.pg b{font-weight:600;overflow-wrap:anywhere}.pg span{display:flex;justify-content:space-between;gap:10px;color:var(--mute);font-size:13px}
.pg code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.more{margin-top:12px;color:var(--mute);font-size:14px}
.links{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:4px 24px}
.links a{display:block;padding:8px 0;border-bottom:1px solid var(--line);text-decoration:none;overflow-wrap:anywhere}
.links a:hover{color:var(--acc)}
details.more summary{cursor:pointer;padding-block:8px}details.more .links{margin-top:8px}
footer{border-top:1px solid var(--line);padding-block:24px;color:var(--mute);font-size:14px}
footer .wrap{display:flex;flex-wrap:wrap;gap:8px 22px;align-items:center}
footer a{text-decoration:none;color:var(--ink);font-weight:500}
dialog{border:0;padding:0;margin:0 0 0 auto;height:100%;max-height:100%;width:min(700px,100%);background:var(--bg);color:var(--ink);box-shadow:-20px 0 60px #0006}
dialog::backdrop{background:#0007}
.dh{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg)}
.dh h3{margin:0;font-size:16px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dh a{color:var(--mute);font-size:14px;white-space:nowrap}
.db{padding:16px 18px 40px}.db pre{white-space:pre-wrap;line-height:1.65;background:var(--soft);border-radius:var(--rc);padding:14px;overflow-wrap:anywhere}
</style>
</head>
<body>
${claimable ? `<div class="claim" id="claim" role="region" aria-label="Claim this Agent Site" hidden><div class="wrap">
  <div class="tiles" aria-hidden="true">${LETTER_TILES}</div>
  <div class="msg"><b>This Agent Site is a preview.</b><span>Claim it to keep it live and put it on letter.${escapeHtml(host)}.</span></div>
  <div class="clock" id="clock" aria-label="Time left"></div>
  <a class="go" id="claimGo" href="https://letter.dev/agentsite" rel="noreferrer">Claim it free <span aria-hidden="true">→</span></a>
</div></div>
` : ""}
<header><div class="wrap">
  <a class="logo" href="${escapeHtml(input.siteUrl)}" aria-label="${escapeHtml(name)}">${logo}</a>
  <span class="tag">Agent Site</span>
  <nav>${navLinks}<a class="btn" href="${escapeHtml(ctaHref)}">${escapeHtml(ctaText)}</a></nav>
</div></header>

<main>
  ${c.hero ? '<div class="band">' : ""}<div class="wrap hero">
    <h1>Ask ${escapeHtml(name)} anything.</h1>
    <div class="ask">
      <form id="askForm" autocomplete="off"><input id="q" name="q" aria-label="Your question" placeholder="Ask about ${escapeHtml(name)}" maxlength="500"><button class="btn" type="submit">Ask</button></form>
      <div class="chips" id="chips">${chips}</div>
      <div id="out" aria-live="polite"></div>
    </div>
  </div>${c.hero ? "</div>" : ""}

  <section><div class="wrap cols">
    <div>
      <h2>Connect your agent</h2>
      <p class="lede">One line, and your agent can ask this site directly.</p>
      <div class="tabs" id="tabs"></div>
      <div class="cmd"><pre id="cmd"></pre><button class="btn copy" id="copy" type="button">Copy</button></div>
    </div>
    <div>
      <h2>Discovery files</h2>
      <p class="lede">Where agents look first.</p>
      <ul class="files">${files}</ul>
    </div>
  </div></section>

  <section${cards.length ? "" : " hidden"}><div class="wrap">
    <h2>What agents read</h2>
    <p class="lede">Every page, as clean Markdown.</p>
    <div class="pages" id="pages">${pageCards}</div>
    ${more ? `<p class="more">${escapeHtml(more)}</p>` : ""}
  </div></section>
  ${answers}
</main>

<footer><div class="wrap"><span>The Agent Site for ${escapeHtml(host)}.</span><a href="https://github.com/letterstory/letter">Built with Letter</a><a href="https://letter.dev/agentsite">Make one for your site</a></div></footer>

<dialog id="dlg" aria-labelledby="dT"><div class="dh"><h3 id="dT"></h3><a id="dU" href="#">Open page</a><button class="btn" id="dX" type="button">Close</button></div><div class="db"><pre id="dB"></pre></div></dialog>

<script type="application/json" id="data">${jsonForScript(data)}</script>
<script>
${PAGE_SCRIPT}
</script>
<script>
if (typeof navigator !== "undefined" && navigator.modelContext && typeof navigator.modelContext.registerTool === "function") {
  navigator.modelContext.registerTool({
    name: "ask",
    description: ${jsonForScript(`Ask a grounded question about ${name}`)},
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    execute: async ({ query }) => {
      const res = await fetch("/ask?via=webmcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: { text: query } }),
      });
      return res.json();
    },
  });
}
</script>
</body>
</html>
`;
}

/** The page's behaviour. Every value from data or the network goes through esc() or textContent. */
const PAGE_SCRIPT = String.raw`{
const D = JSON.parse(document.getElementById("data").textContent);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const http = (u) => { try { const x = new URL(u, location.href); return x.protocol === "https:" || x.protocol === "http:" ? x.href : ""; } catch (e) { return ""; } };
const short = (t) => String(t || "").replace(/\s+[·|–—-]\s+[^·|–—-]*$/, "").trim() || String(t || "");
const origin = /^https?:$/.test(location.protocol) ? location.origin : "https://" + D.agentHost;
// One request per question or file, read by the page and by the Bot view alike.
const raw = new Map();
function fetchRaw(key, url, init) {
  if (!raw.has(key)) {
    raw.set(key, fetch(url, init).then(async (res) => ({ ok: res.ok, status: res.status, type: String((res.headers && res.headers.get("content-type")) || "").split(";")[0].trim(), text: await res.text() })));
    raw.get(key).then((r) => { if (!r.ok) raw.delete(key); }, () => raw.delete(key));
  }
  return raw.get(key);
}
const askInit = (q) => ({ method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ question: q, query: { text: q } }) });
const mdInit = { headers: { accept: "text/markdown" } };
let view = "human", asked = null, last = "", syncBot = () => {}, afterLoad = () => {};

function render(q, r) {
  const text = r && typeof r.text === "string" && r.text.trim() ? r.text.trim() : "";
  // A written answer keeps every source it cites; quotes alone show three.
  const cites = (r && r.citations || []).slice(0, text ? 20 : 3);
  const mark = (c, i) => (typeof c.n === "number" ? c.n : i + 1);
  const marks = new Set(cites.map(mark));
  if (!r || r.outcome !== "answered" || (!cites.length && !text)) {
    $("out").innerHTML = '<div class="ans"><div><p class="q">' + esc(q) + '</p><p class="gap">' + esc(D.name) + "'s pages don't answer that yet.</p><p>The team sees this question and can add the answer.</p></div></div>";
    return;
  }
  const body = text
    ? esc(text).replace(/\[(\d{1,2})\]/g, (m, n) => (marks.has(+n) ? "<sup>" + +n + "</sup>" : m))
    : cites.map((c, i) => esc(c.quote) + "<sup>" + (i + 1) + "</sup>").join("\n\n");
  $("out").innerHTML = '<div class="ans"><div><p class="q">' + esc(q) + '</p><p class="a">' + body +
    '</p><p class="meta">' + (text ? "From " : "Quoted from ") + esc(D.host) + '</p></div>' + (cites.length ? '<div class="srcs"><h3>Sources</h3>' +
    cites.map((c, i) => '<a class="src" href="' + esc(http(c.canonicalUrl) || "#") + '"><b><i>' + mark(c, i) + "</i>" + esc(short(c.title)) + "</b><span>" + esc(c.route) + "</span></a>").join("") +
    "</div>" : "") + "</div>";
}
function fail(q) {
  $("out").innerHTML = '<div class="ans"><div><p class="q">' + esc(q) + '</p><p class="gap">Couldn\'t reach this site. Try again.</p></div></div>';
}
const routeOf = (u) => { try { return new URL(u).pathname; } catch (e) { return "/"; } };
// The local /ask returns citations; the self-hosted one returns NLWeb results. Both become citations. Numbered
// citations ({ n }) are marks in a written answer, so that answer is shown with them.
function normalize(j) {
  if (!j || typeof j !== "object") return null;
  if (Array.isArray(j.citations)) {
    const numbered = j.citations.length > 0 && j.citations.every((c) => c && typeof c.n === "number");
    const citations = j.citations.map((c) => ({ n: numbered ? c.n : undefined, title: c.title || "", canonicalUrl: c.canonicalUrl || c.url || "", quote: c.quote || "", route: c.route || (c.url ? routeOf(c.url) : "") }));
    if (numbered) citations.sort((a, b) => a.n - b.n);
    const text = numbered || (!j.citations.length && j.outcome === "answered") ? j.answer : undefined;
    return { outcome: j.outcome, citations: citations, text: text };
  }
  const outcome = j.outcome || (j._meta && j._meta.outcome);
  const citations = (Array.isArray(j.results) ? j.results : []).map((x) => {
    let route = "/"; try { route = new URL(x.url).pathname; } catch (e) {}
    return { title: x.name || "", canonicalUrl: x.url || "", quote: (x.grounding && x.grounding.evidence) || x.description || "", route: route };
  });
  return { outcome: outcome, citations: citations };
}
let pending = 0;
async function ask(q) {
  asked = q; last = "ask"; syncBot(true);
  const n = ++pending;
  const ex = D.examples.find((e) => e.question === q);
  if (ex) return render(q, ex.answer);
  $("out").innerHTML = '<div class="ans"><div><p class="q">' + esc(q) + '</p><p class="meta">Reading ' + esc(D.host) + "…</p></div></div>";
  try {
    const res = await fetchRaw("ask:" + q, "/ask", askInit(q));
    let j = null; try { j = normalize(JSON.parse(res.text)); } catch (e) {}
    if (n !== pending) return;
    if (!res.ok || !j) return fail(q);
    render(q, j);
  } catch (e) { if (n === pending) fail(q); }
}
$("chips").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; const q = D.examples[+b.dataset.i].question; $("q").value = q; ask(q); });
$("askForm").addEventListener("submit", (e) => { e.preventDefault(); const q = $("q").value.trim(); if (q) ask(q.slice(0, 500)); });
if (D.examples.length) { $("q").value = D.examples[0].question; render(D.examples[0].question, D.examples[0].answer); }

const slug = (D.host.replace(/^www\./, "").split(".")[0] || "site").replace(/[^a-z0-9-]/gi, "-").toLowerCase();
const mcp = origin + "/mcp";
const sampleQ = (D.examples[0] && D.examples[0].question) || "What does " + D.name + " do?";
const clients = [
  ["Claude Code", "claude mcp add --transport http " + slug + " " + mcp],
  ["Codex", "codex mcp add " + slug + " --url " + mcp],
  ["Cursor", JSON.stringify({ mcpServers: { [slug]: { url: mcp } } }, null, 2)],
  ["curl", 'curl "' + origin + "/ask?q=" + encodeURIComponent(sampleQ) + '"'],
];
function pickTab(i) {
  $("tabs").innerHTML = clients.map((c, j) => '<button type="button" data-i="' + j + '" aria-pressed="' + (i === j) + '">' + esc(c[0]) + "</button>").join("");
  $("cmd").textContent = clients[i][1];
}
pickTab(0);
$("tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) pickTab(+b.dataset.i); });
$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("cmd").textContent); $("copy").textContent = "Copied"; } catch (e) { $("copy").textContent = "Select to copy"; }
  setTimeout(() => { $("copy").textContent = "Copy"; }, 1500);
});

// Side panel: a page's Markdown, fetched from its .md twin.
let opened = null, modal = false, keep = 0;
// Modal for a person; beside the Bot view (Cyborg, Bot) it opens without a backdrop so the switch stays usable.
function showPanel() {
  const m = view === "human";
  if ($("dlg").open && modal === m) return;
  if ($("dlg").open) { keep++; $("dlg").close(); }
  modal = m;
  if (m) $("dlg").showModal(); else { $("dlg").show(); if (view === "cyborg") $("dX").focus(); }
}
async function openPage(p, push) {
  opened = p; last = "page";
  $("dT").textContent = short(p.t);
  const u = http(p.u); $("dU").href = u || "#"; $("dU").hidden = !u;
  $("dB").textContent = "Loading…";
  showPanel();
  if (push && /^https?:$/.test(location.protocol) && location.pathname !== p.r) { try { history.pushState({ r: p.r }, "", p.r + location.search + location.hash); } catch (e) {} }
  syncBot();
  try {
    const res = await fetchRaw(p.md, p.md, mdInit);
    if (opened === p) $("dB").textContent = res.ok ? res.text : "This page couldn't be loaded.";
  } catch (e) { if (opened === p) $("dB").textContent = "This page couldn't be loaded."; }
}
let fromHistory = false;
function closePage() { if ($("dlg").open) $("dlg").close(); }
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("dlg").open && !modal && !(e.target && e.target.tagName === "INPUT")) closePage(); });
$("dlg").addEventListener("close", () => {
  if (keep) { keep--; return; }
  opened = null;
  syncBot();
  // Closing by Back already moved the URL; closing by hand returns it to /.
  if (fromHistory) { fromHistory = false; return; }
  if (/^https?:$/.test(location.protocol) && location.pathname !== "/") { try { history.pushState({}, "", "/" + location.search + location.hash); } catch (e) {} }
});
$("pages").addEventListener("click", (e) => { const b = e.target.closest(".pg"); if (b) openPage(D.pages[+b.dataset.i], true); });
$("dX").addEventListener("click", closePage);
$("dlg").addEventListener("click", (e) => { if (e.target === $("dlg")) closePage(); });
function fromPath() {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch (e) {}
  const p = path !== "/" && D.pages.find((x) => x.r === path || x.r === decoded);
  if (p) openPage(p, false);
  else if ($("dlg").open) { fromHistory = true; closePage(); }
}
window.addEventListener("popstate", fromPath);

// Human · Cyborg · Bot: the page, what an agent fetches for what is on screen, or both. Added here, so the HTML an
// agent reads has none of it. The view is ?view=, never the hash (the claim token) or storage.
(function () {
  const VIEWS = ["human", "cyborg", "bot"];
  const st = document.createElement("style");
  st.textContent = 'header .wrap{flex-wrap:wrap}.view{display:flex;border:1px solid var(--line);border-radius:999px;padding:2px;font-size:13px;flex:none}.view label{position:relative;border-radius:999px;padding:4px 11px;min-height:30px;display:flex;align-items:center;cursor:pointer;color:var(--mute)}.view input{position:absolute;opacity:0;width:1px;height:1px;margin:0}.view label:has(:checked){background:var(--btn);color:var(--btn-ink)}.view label:has(:focus-visible){outline:2px solid var(--acc);outline-offset:1px}@media(prefers-reduced-motion:no-preference){.view label{transition:background-color .15s,color .15s}}@media(max-width:640px){.view{order:3;flex:1 0 100%}.view label{flex:1;justify-content:center;min-height:36px}}#bot{display:none;background:var(--soft);font:13px/1.6 var(--mono)}#bot .req{margin:0;padding:10px 16px;border-bottom:1px solid var(--line);color:var(--mute);position:sticky;top:0;background:var(--soft);overflow-wrap:anywhere;white-space:pre-wrap}#bot .req b{color:var(--ink);font-weight:400}#bot pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:14px 16px 40px;font-size:13px;line-height:1.6}#bot pre a{color:var(--acc)}[data-view=bot] #human{display:none}[data-view] .claim{position:static}[data-view=bot] #bot{display:block;min-height:calc(100vh - var(--hh,0px))}[data-view=bot] #bot .req{top:var(--hh,0)}[data-view=bot] #bot>*{max-width:1180px;margin-inline:auto;padding-inline:max(16px,4vw)}[data-view=bot] dialog{display:none}[data-view=cyborg] #bot{display:block;position:sticky;bottom:0;height:45vh;overflow:auto;border-top:1px solid var(--line)}[data-view=cyborg] dialog{position:fixed;inset:var(--hh,0) auto 45vh 0;margin:0;width:100%;height:auto;overflow:auto;z-index:4}@media(min-width:761px){[data-view=cyborg] header,[data-view=bot] header{position:sticky;top:0;z-index:6;background:var(--bg)}[data-view=cyborg] .split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start}[data-view=cyborg] #bot{top:var(--hh,0);height:calc(100vh - var(--hh,0px));border-top:0;border-left:1px solid var(--line)}[data-view=cyborg] dialog{bottom:0;width:50%}}';
  document.head.append(st);
  const want = new URLSearchParams(location.search).get("view");
  view = VIEWS.indexOf(want) > 0 ? want : "human";
  const sw = document.createElement("div");
  sw.className = "view"; sw.setAttribute("role", "radiogroup"); sw.setAttribute("aria-label", "View");
  sw.innerHTML = VIEWS.map((v) => '<label><input type="radio" name="view" value="' + v + '"' + (v === view ? " checked" : "") + ">" + v[0].toUpperCase() + v.slice(1) + "</label>").join("");
  document.querySelector("header .tag").after(sw);
  const split = document.createElement("div"), human = document.createElement("div"), bot = document.createElement("aside");
  split.className = "split"; human.id = "human"; bot.id = "bot"; bot.setAttribute("aria-label", "Bot");
  bot.innerHTML = '<p class="req" id="botReq"></p><pre id="botBody"></pre>';
  const main = document.querySelector("main");
  main.before(split); human.append(main, document.querySelector("footer")); split.append(human, bot);
  let shown = "";
  // Page URLs in what the agent read open that page, so a visitor can move around the Bot view too.
  const mdLink = (u) => { let x; try { x = new URL(u, location.href); } catch (e) { return -1; } if (x.host !== location.host && x.host !== D.agentHost) return -1; return D.pages.findIndex((p) => p.md === x.pathname); };
  const linkify = (t) => esc(t).replace(/https?:\/\/[^\s<>"'()\[\]&]+/g, (m) => { const i = mdLink(m.replace(/&amp;/g, "&")); return i < 0 ? m : '<a href="' + esc(D.pages[i].md) + '" data-i="' + i + '">' + m + "</a>"; });
  syncBot = async (again) => {
    if (view === "human") { shown = ""; return; }
    const t = opened && (last === "page" || asked == null) ? ["GET", opened.md, opened.md, mdInit] : asked != null ? ["POST", "/ask", "ask:" + asked, askInit(asked)] : ["GET", "/llms.txt", "/llms.txt", undefined];
    const key = t[2];
    if (key === shown && !again) return;
    shown = key;
    const line = "<b>" + t[0] + " " + esc(t[1]) + "</b>" + (t[0] === "POST" ? "\n" + esc(t[3].body) : "");
    $("botReq").innerHTML = line; $("botBody").textContent = "";
    try {
      const r = await fetchRaw(key, key === "/llms.txt" ? "/llms.txt" : t[1], t[3]);
      if (shown !== key) return;
      let text = r.text;
      if (/json/.test(r.type)) { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {} }
      $("botReq").innerHTML = line.replace("</b>", () => "</b>  " + esc(r.type || "") + (r.ok ? "" : "  " + r.status));
      $("botBody").innerHTML = linkify(text);
    } catch (e) { if (shown === key) $("botBody").textContent = "Couldn't reach this site."; }
  };
  $("botBody").addEventListener("click", (e) => { const a = e.target.closest && e.target.closest("a[data-i]"); if (a) { e.preventDefault(); openPage(D.pages[+a.dataset.i], true); } });
  // Where the header ends, so the panel and the Bot view sit under it and the switch stays in reach.
  const header = document.querySelector("header");
  const place = () => { if (view !== "human") document.body.style.setProperty("--hh", Math.max(0, Math.round(header.getBoundingClientRect().bottom)) + "px"); };
  window.addEventListener("scroll", place, { passive: true });
  window.addEventListener("resize", place);
  function setView(v, quiet) {
    view = v;
    if (v === "human") document.body.removeAttribute("data-view"); else document.body.setAttribute("data-view", v);
    place();
    if ($("dlg").open) showPanel();
    if (!quiet) syncBot();
  }
  // Back and Forward carry the view their entry was made with.
  window.addEventListener("popstate", () => {
    const v = new URLSearchParams(location.search).get("view");
    const w = VIEWS.indexOf(v) > 0 ? v : "human";
    if (w === view) return;
    sw.querySelector('input[value="' + w + '"]').checked = true;
    setView(w);
  });
  // After the claim banner and a deep link's panel, which change where the header ends and what is on screen.
  afterLoad = () => { place(); syncBot(); };
  sw.addEventListener("change", (e) => {
    const v = e.target.value;
    if (VIEWS.indexOf(v) < 0) return;
    setView(v);
    const u = new URL(location.href);
    if (v === "human") u.searchParams.delete("view"); else u.searchParams.set("view", v);
    try { history.replaceState(history.state, "", u.pathname + u.search + u.hash); } catch (e) {}
  });
  setView(view, true);
})();
fromPath();

// Claim banner: only on a claimable page, and only while the URL hash carries the claim token, so the token is never in the page or in storage.
(function () {
  if (!$("claim")) return;
  const h = location.hash.slice(1);
  if (!/^claim=/.test(h)) return;
  const p = new URLSearchParams(h);
  const token = p.get("claim") || "", exp = Number(p.get("exp") || 0);
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(token)) return;
  // The claim page is Letter's app; another origin is allowed only when this page itself runs locally.
  let app = "https://app.letterstory.com";
  const local = /^(localhost|127\.0\.0\.1)$/;
  try { const a = new URL(p.get("app") || app); if (local.test(location.hostname) && local.test(a.hostname)) app = a.origin; } catch (e) {}
  const q = new URLSearchParams({ slug: location.hostname.split(".")[0], token: token, domain: D.host });
  $("claimGo").href = app + "/agent-sites/claim?" + q.toString();
  $("claim").hidden = false;
  const clock = $("clock");
  if (!exp) { clock.hidden = true; return; }
  const tick = () => {
    const left = Math.max(0, exp * 1000 - Date.now()), d = Math.floor(left / 864e5), hr = Math.floor(left / 36e5) % 24, m = Math.floor(left / 6e4) % 60, s = Math.floor(left / 1e3) % 60;
    clock.innerHTML = [[d, "days"], [hr, "hours"], [m, "min"], [s, "sec"]].map((x) => "<div><strong>" + String(x[0]).padStart(2, "0") + "</strong><small>" + x[1] + "</small></div>").join("");
  };
  tick(); setInterval(tick, 1000);
})();
afterLoad();
}`;

/**
 * The plain page every live Agent Site serves at `/` (`index.html`; see home.ts): what an agent reads, so it is almost
 * all content. The site's name, how to ask, each example question with its answer and sources, every answer page and
 * every page's Markdown twin as a link, and the discovery files. No script and no styles.
 */
export function buildPlainPage(input: Omit<AgentSitePageInput, "kit" | "claimable" | "visitorScriptTag" | "agentHost">): string {
  const name = escapeHtml(input.name);
  const host = escapeHtml(new URL(input.siteUrl).hostname.replace(/^www\./, ""));
  const link = (href: string, text: string) => `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
  const examples = input.examples
    .filter((e) => e.answer.outcome === "answered" && e.answer.citations.length)
    .map((e) => {
      const text = e.answer.text ?? e.answer.citations.map((c) => c.quote).join(" ");
      const sources = e.answer.citations.map((c) => link(httpUrl(c.canonicalUrl) ?? c.route, shortTitle(c.title)));
      return `<h3>${escapeHtml(e.question)}</h3>\n<p>${escapeHtml(text)}</p>\n<p>Sources: ${sources.join(", ")}</p>`;
    });
  const answers = (input.links ?? [])
    .map((l) => ({ title: l.title, href: l.href.replace(/[\u0000- \u007f]/g, "") }))
    .filter((l) => l.title.trim() && l.href && (/^https?:\/\//i.test(l.href) || !l.href.includes(":")))
    .map((l) => link(l.href, l.title));
  const pages = input.pages.map(
    (p) => `<li>${link(markdownUrl(p.markdownPath), shortTitle(p.title))} (${httpUrl(p.canonicalUrl) ? link(p.canonicalUrl, p.route) : escapeHtml(p.route)})</li>`,
  );
  const ask = encodeURIComponent(`What does ${input.name} do?`);
  return [
    "<!doctype html>",
    '<html lang="en">',
    '<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Ask about ${name}</title>`,
    `<meta name="description" content="Questions about ${name}, answered from ${host}'s own pages, with sources.">`,
    `<link rel="canonical" href="${escapeHtml(input.siteUrl)}">`,
    "</head>\n<body>",
    `<h1>Ask about ${name}</h1>`,
    `<p><a href="/ask?q=${ask}">Ask a question</a>. Send a GET request to /ask on this site with your own question in the URL-encoded q parameter, or connect an MCP client to /mcp. Answers quote ${host}'s own pages, with sources.</p>`,
    examples.length ? `<h2>Questions</h2>\n${examples.join("\n")}` : "",
    answers.length ? `<h2>Answers</h2>\n<p>${answers.join("<br>\n")}</p>` : "",
    pages.length ? `<h2>Pages</h2>\n<p>Each page of ${host} as Markdown.</p>\n<ul>\n${pages.join("\n")}\n</ul>` : "",
    input.discovery.length ? `<h2>For agents</h2>\n<ul>\n${input.discovery.map((p) => `<li>${link(`/${p}`, `/${p}`)}</li>`).join("\n")}\n</ul>` : "",
    "</body>\n</html>\n",
  ]
    .filter(Boolean)
    .join("\n");
}
