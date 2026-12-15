import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import {
  applyBrandOverride,
  buildAgentSitePage,
  buildPageBundle,
  compileAgentSite,
  DEFAULT_BRAND_KIT,
  extractBrandKit,
  finalizeKit,
  jsonForScript,
  parseColor,
  resolveConfig,
  sanitizeSvg,
} from "../dist/index.js";
import { analyzeBrand, closestGoogleFont, resolveVars, siteNameFromHtml } from "../dist/sources/brand.js";
import { previewClaimLink, runCli } from "../lib/cli.mjs";

/** Replays a saved homepage, its stylesheets and the Google Fonts checks (test/fixtures/brand/*.json.gz). */
function fixtureFetch(name) {
  const saved = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/brand/${name}.json.gz`, import.meta.url))).toString("utf8"));
  const fetchImpl = async (url) => {
    const r = saved[url];
    if (!r) return new Response("", { status: 404 });
    const res = new Response(r.body, { status: r.status, headers: r.headers });
    Object.defineProperty(res, "url", { value: r.url });
    return res;
  };
  return { fetchImpl, siteUrl: Object.keys(saved)[0] };
}

test("brand kit: letter.dev resolves the dark theme its script sets, its Google fonts and the night logo", async () => {
  const kit = await extractBrandKit(fixtureFetch("letter.dev"));
  assert.equal(kit.scheme, "dark");
  assert.equal(kit.colors.bg, "#201e1f"); // body { background: var(--paper) } under html[data-theme=dark]
  assert.equal(kit.colors.ink, "#f3f1ec");
  assert.equal(kit.fonts.heading.family, "Ibarra Real Nova");
  assert.equal(kit.fonts.heading.weight, 400);
  assert.match(kit.fonts.heading.src, /^https:\/\/fonts\.googleapis\.com\/css2\?family=Ibarra\+Real\+Nova/);
  assert.equal(kit.fonts.body.family, "DM Sans");
  // The top bar's own logo, not the one in the hidden sticky bar that appears on scroll.
  assert.deepEqual(kit.logo, { src: "https://letter.dev/letter-logo-night.svg" });
  assert.deepEqual(kit.cta, { text: "Get started", href: "https://app.letterstory.com/crossing/agentsite" });
  assert.equal(kit.colors.button.radius, "999px");
});

test("brand kit: linear.app resolves var() font and colour chains", async () => {
  const kit = await extractBrandKit(fixtureFetch("linear.app"));
  assert.equal(kit.scheme, "dark");
  assert.equal(kit.colors.bg, "#08090a");
  assert.equal(kit.colors.ink, "#f7f8f8");
  assert.equal(kit.fonts.body.family, "Inter"); // "Inter Variable" via --font-regular, found on Google Fonts as Inter
  assert.equal(kit.fonts.heading.weight, 590);
  assert.ok(kit.logo && "svg" in kit.logo && kit.logo.svg.startsWith("<svg"));
  assert.deepEqual(kit.cta, { text: "Sign up", href: "https://linear.app/signup" });
  assert.deepEqual(kit.nav.map((n) => n.text), ["Customers", "Pricing", "Now", "Contact", "Docs"]);
  assert.equal(kit.colors.button.radius, "999px");
});

test("brand kit: osohq.com prefers Book a demo over Contact and reads the button from its classes", async () => {
  const kit = await extractBrandKit(fixtureFetch("osohq.com"));
  assert.equal(kit.cta.text, "Book a demo");
  assert.equal(kit.colors.button.bg, "#ffd803");
  assert.equal(kit.fonts.heading.family, "Space Grotesk");
  assert.ok(!kit.nav.some((n) => /announcement/i.test(n.text)));
  assert.ok(kit.logo && "src" in kit.logo && /logo/.test(kit.logo.src));
});

test("brand kit: flox.dev reads a gradient button as its first colour", async () => {
  const kit = await extractBrandKit(fixtureFetch("flox.dev"));
  assert.equal(kit.colors.bg, "#ffffff");
  assert.equal(kit.colors.button.bg, "#aa76ff");
  assert.equal(kit.fonts.heading.family, "Geist");
  assert.equal(kit.cta.text, "Get started for free");
});

test("brand kit: the top bar is the first header or nav, not a <header> further down the page", async () => {
  // supabase.com and cal.com put their logo in a <nav>, and have <header>s inside sections far below it.
  const supabase = await extractBrandKit(fixtureFetch("supabase.com"));
  assert.ok(supabase.logo && "svg" in supabase.logo && supabase.logo.svg.length > 1000);
  assert.deepEqual(supabase.nav.map((n) => n.text), ["Pricing", "Docs", "Blog"]);
  const cal = await extractBrandKit(fixtureFetch("cal.com"));
  assert.ok(cal.logo, "cal.com logo");
  // extend.ai's first <nav> is its closed mobile menu (aria-hidden, inside lg:hidden): the bar is the next one.
  const extend = await extractBrandKit(fixtureFetch("extend.ai"));
  assert.ok(extend.logo && "svg" in extend.logo, "extend.ai logo");
  assert.ok(extend.nav.some((n) => n.text === "Customers"));
});

test("brand kit: a rule scoped to another component doesn't hide the logo", async () => {
  // posthog.com's logo sits in a role=menubar bar, and its CSS has `.vac-trip-search .vac-date-trigger svg
  // { display: none }`, which only applies inside a date picker.
  const kit = await extractBrandKit(fixtureFetch("posthog.com"));
  assert.ok(kit.logo && "svg" in kit.logo, "posthog logo");
  assert.match(kit.logo.svg, /viewBox="0 0 52 28"/); // the desktop mark, not the hidden mobile wordmark
  // Their self-hosted font: the upright regular file for text and the bold one for headings, never the italic.
  assert.equal(kit.fonts.body.family, "RoundHog");
  assert.doesNotMatch(kit.fonts.body.src, /Italic/);
  assert.match(kit.fonts.heading.src, /RoundHog-Bold-/);
  const page = pageWith({ kit: finalizeKit(kit) });
  assert.match(page, /RoundHog-Bold-[^)]*\);font-weight:501 1000/);
});

test("brand kit: :host rules (shadow DOM only) don't override the body's font", async () => {
  // paradedb.com: body.__className_… { font-family: Inter } and later `:host,html { font-family: var(--default-font-family…) }`.
  const kit = await extractBrandKit(fixtureFetch("paradedb.com"));
  assert.equal(kit.fonts.body.family, "Inter");
  assert.equal(kit.fonts.heading.family, "Inter");
});

test("brand kit: a strong hero colour over a plain page becomes the hero band", async () => {
  const parade = await extractBrandKit(fixtureFetch("paradedb.com"));
  assert.equal(parade.colors.bg, "#ffffff");
  assert.deepEqual(parade.colors.hero, { bg: "#4f39f6", ink: "#ffffff" });
  // osohq.com paints its hero with a dark background image under white text: the band takes their brand indigo,
  // and their yellow CTA still wins for the button.
  const oso = await extractBrandKit(fixtureFetch("osohq.com"));
  assert.deepEqual(oso.colors.hero, { bg: "#392396", ink: "#ffffff" });
  assert.equal(oso.colors.button.bg, "#ffd803");
  // Plain heroes get no band.
  for (const name of ["linear.app", "flox.dev", "supabase.com", "letter.dev"]) {
    assert.equal((await extractBrandKit(fixtureFetch(name))).colors.hero, undefined, name);
  }
  const page = pageWith({ kit: finalizeKit(parade) });
  assert.match(page, /\.band\{--bg:#4f39f6;--ink:#ffffff/);
  assert.match(page, /<div class="band"><div class="wrap hero">/);
  assert.deepEqual(applyBrandOverride(parade, { colors: { hero: null } }).colors.hero, undefined);
});

test("brand kit: a font the page can't load falls back to the closest Google Font, not the system font", async () => {
  // runlayer.com self-hosts khTeka without CORS; clueso.io's Nohemi isn't on Google Fonts.
  const run = await extractBrandKit(fixtureFetch("runlayer.com"));
  assert.equal(run.fonts.heading.like, "khTeka");
  assert.equal(run.fonts.heading.family, "Inter");
  assert.match(run.fonts.heading.src, /^https:\/\/fonts\.googleapis\.com\/css2\?family=Inter/);
  const clueso = await extractBrandKit(fixtureFetch("clueso.io"));
  assert.equal(clueso.fonts.heading.like, "Nohemi");
  assert.equal(clueso.fonts.heading.family, "Plus Jakarta Sans");
  const page = pageWith({ kit: finalizeKit(run) });
  assert.match(page, /--head:"khTeka","Inter"/);
  assert.equal(closestGoogleFont("Tiempos Headline"), "Source Serif 4");
  assert.equal(closestGoogleFont("Berkeley Mono"), "JetBrains Mono");
  assert.equal(closestGoogleFont("Acme Display", "serif"), "Source Serif 4");
  assert.equal(closestGoogleFont("Circular Std"), "Plus Jakarta Sans");
  assert.equal(closestGoogleFont("Neue Haas Grotesk"), "Inter");
});

test("site name: og:site_name, else the title's brand, else the logo alt, never the bare domain", async () => {
  const names = {};
  for (const name of ["osohq.com", "paradedb.com", "cal.com", "linear.app", "letter.dev", "runlayer.com", "posthog.com"]) {
    const saved = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/brand/${name}.json.gz`, import.meta.url))).toString("utf8"));
    const home = Object.values(saved).find((r) => r.status === 200);
    names[name] = siteNameFromHtml(home.body, home.url);
  }
  assert.deepEqual(names, {
    "osohq.com": "Oso",
    "paradedb.com": "ParadeDB",
    "cal.com": "Cal.com",
    "linear.app": "Linear",
    "letter.dev": "Letter",
    "runlayer.com": "Runlayer",
    "posthog.com": "PostHog",
  });
  assert.equal(siteNameFromHtml("<title>Home</title>", "https://acme.com"), "Acme");
  assert.equal(siteNameFromHtml('<meta property="og:site_name" content="Acme Cloud">', "https://acme.com"), "Acme Cloud");
});

test("init https://… writes the company's name, not the domain", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-name-"));
  try {
    const html = "<!doctype html><html><head><title>AI Agent Security &amp; Control | Oso for Agents</title></head><body></body></html>";
    const code = await runCli(["init", "https://osohq.com"], dir, {
      nonInteractive: true,
      fetchImpl: async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } }),
    });
    assert.equal(code, 0);
    assert.match(await readFile(path.join(dir, "letter.config.mjs"), "utf8"), /name: "Oso",/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("brand kit: an unreachable site gets the default kit", async () => {
  const kit = await extractBrandKit({ siteUrl: "https://nothing.example", fetchImpl: async () => new Response("down", { status: 503 }) });
  assert.deepEqual(kit, DEFAULT_BRAND_KIT);
});

test("colours: hex, rgb(), hsl(), lab(), lch() and oklch() all parse", () => {
  const hex = (s) => {
    const c = parseColor(s);
    return c && `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  };
  assert.equal(hex("#201e1f"), "#201e1f");
  assert.equal(hex("#fff"), "#ffffff");
  assert.equal(hex("rgb(32 30 31 / .5)"), "#201e1f");
  assert.equal(hex("rgba(32, 30, 31, 1)"), "#201e1f");
  assert.equal(hex("hsl(0 0% 100%)"), "#ffffff");
  assert.equal(hex("hsl(222.2 84% 4.9%)"), "#020817");
  assert.equal(hex("oklch(100% 0 0)"), "#ffffff");
  assert.equal(hex("oklch(0.6 0.2 25)"), hex("oklch(60% .2 25)"));
  assert.equal(hex("lab(0 0 0)"), "#000000");
  assert.equal(hex("lch(100 0 0)"), "#ffffff");
  assert.equal(parseColor("var(--x)"), null);
  assert.equal(parseColor("url(x.png)"), null);
});

test("var() chains resolve through fallbacks", () => {
  const vars = new Map([
    ["--a", "var(--b)"],
    ["--b", "var(--missing, #123456)"],
    ["--font", '"Inter Variable", sans-serif'],
  ]);
  assert.equal(resolveVars("var(--a)", vars), "#123456");
  assert.equal(resolveVars("var(--nope, var(--font))", vars), '"Inter Variable", sans-serif');
});

test("kits never ship dark ink on a dark background, or an invisible button", () => {
  const kit = finalizeKit({
    ...structuredClone(DEFAULT_BRAND_KIT),
    colors: { bg: "#111111", ink: "#222222", button: { bg: "#111111", ink: "#151515", radius: "6px" } },
  });
  assert.equal(kit.scheme, "dark");
  assert.equal(kit.colors.ink, "#f5f5f5");
  assert.equal(kit.colors.button.bg, "#f5f5f5");
  assert.equal(kit.colors.button.ink, "#111111");
});

test("letter.config.mjs brand: overrides win and are validated", () => {
  const kit = applyBrandOverride(structuredClone(DEFAULT_BRAND_KIT), {
    colors: { bg: "#08090a", accent: "red; } body { display:none", button: { radius: "9999px" } },
    fonts: { heading: { family: 'Inter"; } x {', weight: 600 } },
    nav: [{ text: "Docs", href: "https://acme.com/docs" }, { text: "Bad", href: "javascript:alert(1)" }],
    cta: { text: "Start", href: "https://acme.com/start" },
  });
  assert.equal(kit.colors.bg, "#08090a");
  assert.equal(kit.scheme, "dark");
  assert.equal(kit.colors.ink, "#f5f5f5"); // default #111 ink fails on the new dark bg
  assert.equal(kit.colors.accent, DEFAULT_BRAND_KIT.colors.accent);
  assert.equal(kit.colors.button.radius, "9999px");
  assert.equal(kit.fonts.heading.family, "Inter x");
  assert.equal(kit.fonts.heading.src, undefined);
  assert.deepEqual(kit.nav, [{ text: "Docs", href: "https://acme.com/docs" }]);
  assert.deepEqual(kit.cta, { text: "Start", href: "https://acme.com/start" });
  assert.deepEqual(applyBrandOverride(kit, false), DEFAULT_BRAND_KIT);
});

test("logo SVGs are stripped of scripts, handlers, styles, links and foreign content", () => {
  const dirty =
    '<svg width="120" height="30" onload="alert(1)" class="x"><script>alert(2)</script><style>body{display:none}</style>' +
    '<foreignObject><iframe src="https://evil"></iframe></foreignObject><a href="javascript:alert(3)"><path d="M0 0h120v30H0z" onclick="x()"/></a>' +
    '<image href="https://evil/x.png"/><path d="M1 1h10v10H1z" fill="url(#g)"/><linearGradient id="g"><stop offset="0"/></linearGradient></svg>';
  const clean = sanitizeSvg(dirty);
  assert.ok(clean);
  assert.doesNotMatch(clean.svg, /script|onload|onclick|style|foreignObject|iframe|javascript|<a\b|<image|evil|class=/i);
  assert.match(clean.svg, /viewBox="0 0 120 30"/);
  assert.match(clean.svg, /id="g"/); // still referenced by the gradient fill
  assert.equal(clean.square, false);
  // Attribute separators a regex misses ("/" and a closing quote) still can't smuggle a handler or a style.
  for (const vector of ['<path/onclick=alert(1) d="M0 0"/>', '<path d="M0 0"onmouseover=alert(1)>', "<g/style=x>", '<path fill="url(https://evil/x)" d="M0 0"/>']) {
    const out = sanitizeSvg(`<svg viewBox="0 0 10 10">${vector}</svg>`);
    assert.ok(out);
    assert.doesNotMatch(out.svg, /onclick|onmouseover|style|evil/i, vector);
  }
});

test("brand fetches never follow a redirect to a private address", async () => {
  const seen = [];
  const kit = await extractBrandKit({
    siteUrl: "https://acme.example",
    fetchImpl: async (url) => {
      seen.push(url);
      if (url === "https://acme.example") {
        return new Response('<html><head><link rel="stylesheet" href="/s.css"></head><body><header><a href="/signup">Sign up</a></header></body></html>', {
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://acme.example/s.css") return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
      return new Response("", { status: 404 });
    },
  });
  assert.ok(!seen.some((u) => u.includes("169.254")));
  assert.equal(kit.cta.text, "Sign up");
});

test("hostile var() chains are bounded", () => {
  const vars = new Map([["--a", Array(2000).fill("var(--a)").join(" ")]]);
  const out = resolveVars("var(--a)", vars);
  assert.ok(out.length <= 4000);
});

const hostile = '</script><img src=x onerror=alert(1)>"\'&';

function pageWith(overrides = {}) {
  return buildAgentSitePage({
    name: `Acme ${hostile}`,
    siteUrl: "https://acme.com",
    agentHost: "letter.acme.com",
    kit: {
      ...structuredClone(DEFAULT_BRAND_KIT),
      nav: [{ text: `Docs ${hostile}`, href: "https://acme.com/docs" }],
      cta: { text: `Go ${hostile}`, href: "https://acme.com/signup" },
      logo: { src: 'https://acme.com/logo.png" onerror="alert(1)' },
    },
    pages: [{ route: "/about", title: `About ${hostile}`, markdownPath: "pages/about.md", canonicalUrl: "https://acme.com/about", words: 120 }],
    examples: [
      {
        question: `What is ${hostile}?`,
        answer: { outcome: "answered", citations: [{ route: "/about", title: `About ${hostile}`, canonicalUrl: "https://acme.com/about", quote: `Quote ${hostile}` }] },
      },
    ],
    discovery: ["llms.txt", "agents.md"],
    ...overrides,
  });
}

test("page: every site-supplied string is escaped, and embedded JSON can't close its script", () => {
  const html = pageWith();
  assert.doesNotMatch(html, /<img src=x onerror/);
  assert.doesNotMatch(html, /onerror="alert/);
  const dataBlock = html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1];
  assert.doesNotMatch(dataBlock, /<|>/);
  const data = JSON.parse(dataBlock);
  assert.equal(data.examples[0].answer.citations[0].quote, `Quote ${hostile}`);
  assert.equal(data.pages[0].md, "/about.md");
  assert.match(html, /<h1>Ask Acme &lt;\/script&gt;&lt;img src=x onerror=alert\(1\)&gt;&quot;&#39;&amp; anything\.<\/h1>/);
  assert.equal(jsonForScript("</script><!--\u2028"), '"\\u003c/script\\u003e\\u003c!--\\u2028"');
});

test("page: keeps the WebMCP ask tool and the visitor script, and never carries a claim token", () => {
  const html = pageWith({ visitorScriptTag: '<script src="https://lettervisit.com/v.js?k=lv_pub_abcdefgh" async></script>' });
  assert.match(html, /navigator\.modelContext\.registerTool\(\{\s*name: "ask"/);
  assert.match(html, /body: JSON\.stringify\(\{ query: \{ text: query \} \}\)/);
  assert.match(html, /lettervisit\.com\/v\.js\?k=lv_pub_abcdefgh/);
  // The banner is hidden until the page reads #claim= from the URL; nothing token-like is in the source.
  assert.match(html, /<div class="claim" id="claim"[^>]*hidden>/);
  assert.doesNotMatch(html, /lsc_[A-Za-z0-9_-]{8,}/);
  assert.match(html, /location\.hash/);
});

test("page: a page's route opens its panel, fed by the .md twin", async () => {
  const page = await runPage(pageWith(), { pathname: "/about", respond: agentReplies });
  assert.equal(page.el("dlg").modal, true);
  assert.equal(page.el("dB").textContent, "# About\n\nAcme makes widgets.");
  assert.deepEqual(page.fetches.map((f) => [f.url, f.init.headers.accept]), [["/about.md", "text/markdown"]]);
});

test("compile writes brand.json and themes index.html, with brand: from the config winning", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-brand-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "pricing.md"), "# Pricing\n\nAcme costs $10 a month for every team, billed monthly.\n");
    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
      brand: { colors: { bg: "#08090a", accent: "#ff0066" }, cta: { text: "Sign up", href: "https://acme.com/signup" } },
    });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: true, offline: true });
    const brand = JSON.parse(await readFile(path.join(dir, ".letter", "dist", "brand.json"), "utf8"));
    assert.equal(brand.colors.bg, "#08090a");
    assert.equal(brand.scheme, "dark");
    assert.deepEqual(bundle.brand, brand);
    const html = bundle.files["preview.html"];
    assert.match(html, /--bg:#08090a;--ink:#f5f5f5;--acc:#ff0066/);
    assert.match(html, /<a class="btn" href="https:\/\/acme\.com\/signup">Sign up<\/a>/);
    assert.match(html, /How much does Acme cost\?/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("letter deploy links the preview with its claim token and expiry in the hash", () => {
  const link = previewClaimLink(
    { url: "https://preview-ab12cd.letteraq.com", claim_token: "lsc_abcdefghijklmnopqrstuvwx", expires_at: "2026-12-17T19:00:00.000Z" },
    "https://app.letterstory.com",
  );
  assert.equal(link, `https://preview-ab12cd.letteraq.com/#claim=lsc_abcdefghijklmnopqrstuvwx&exp=${Date.parse("2026-12-17T19:00:00.000Z") / 1000}`);
  assert.match(previewClaimLink({ url: "https://p.letteraq.com", claim_token: "lsc_abcdefghijklmnopqrstuvwx" }, "http://localhost:3000"), /&app=http%3A%2F%2Flocalhost%3A3000$/);
  assert.equal(previewClaimLink({ url: "https://p.letteraq.com", claim_token: "short" }), null);
  assert.equal(previewClaimLink({ url: "javascript:alert(1)", claim_token: "lsc_abcdefghijklmnopqrstuvwx" }), null);
});

test("brand kit: a next-themes site that defaults to dark is read dark, and one that follows the OS is not", () => {
  const css = ":root{--bg:#fdfdfd;--fg:#191919}.dark{--bg:#000000;--fg:#f0f0f0}.bg-background{background-color:var(--bg)}body{color:var(--fg)}";
  const page = (args) =>
    `<html lang="en"><head><script>((a,b,c,d)=>{try{let x=localStorage.getItem(b)||c}catch(e){}})(${args})</script></head>` +
    `<body class="bg-background"><main>Hi</main></body></html>`;
  const dark = analyzeBrand({ url: "https://acme.com", html: page('"class","theme","dark","dark",["light","dark"],null,false,true'), css });
  assert.equal(dark.kit.colors.bg, "#000000");
  const system = analyzeBrand({ url: "https://acme.com", html: page('"class","theme","system",null,["light","dark"],null,true,true'), css });
  assert.equal(system.kit.colors.bg, "#fdfdfd");
});

test("hero band and font fallback names can't break out of the page's CSS", () => {
  const kit = structuredClone(DEFAULT_BRAND_KIT);
  kit.colors.hero = { bg: "red;}</style><script>alert(1)</script>", ink: "#fff" };
  kit.fonts.heading = { family: "Inter", like: 'x";}</style><script>alert(1)</script>' };
  const page = pageWith({ kit: finalizeKit(kit) });
  assert.ok(!page.includes("<script>alert(1)"));
});

test("brand analysis stays fast on a 4MB page with thousands of scripts and hidden bars", () => {
  const parts = ["<!doctype html><html><head></head><body>"];
  for (let i = 0; i < 20000; i++) parts.push(`<script>var a=${i};</script><nav class="hide" aria-hidden="true">${"x".repeat(200)}</nav>`);
  parts.push(`<header>${"z".repeat(300)}`);
  for (let i = 0; i < 200; i++) parts.push(`<a href="/"><img src="/l${i}.png" class="hidden-logo"></a>`);
  parts.push("</header>");
  while (parts.join("").length < 4_000_000) parts.push("<p>filler filler filler filler filler</p>".repeat(1000));
  parts.push("<h1>Hello</h1></body></html>");
  const t = performance.now();
  analyzeBrand({ url: "https://acme.example/", html: parts.join(""), css: ".hide{display:none}.hidden-logo{display:none}" });
  assert.ok(performance.now() - t < 3000, `took ${Math.round(performance.now() - t)}ms`);
});

test("hero band: a button or accent the same colour as the hero takes the hero's ink", () => {
  const kit = structuredClone(DEFAULT_BRAND_KIT);
  kit.colors = { bg: "#ffffff", ink: "#111111", accent: "#4f46e5", hero: { bg: "#4f46e5", ink: "#ffffff" }, button: { bg: "#4f46e5", ink: "#ffffff", radius: "8px" } };
  const page = pageWith({ kit: finalizeKit(kit) });
  assert.match(page, /\.band\{[^}]*--btn:#ffffff;--btn-ink:#4f46e5;--acc:#ffffff;/);
  // A yellow button on a purple hero keeps its own colour.
  kit.colors.button.bg = "#ffd803";
  kit.colors.button.ink = "#111111";
  assert.doesNotMatch(pageWith({ kit: finalizeKit(kit) }), /\.band\{[^}]*--btn:/);
});

test("site name: no taglines, junk titles or control characters", () => {
  const n = (html, url = "https://acme.com") => siteNameFromHtml(html, url);
  assert.equal(n(`<meta property="og:site_name" content="Joe's Shop">`), "Joe's Shop");
  assert.equal(n("<title>Build faster - The platform for teams</title>"), "Acme");
  assert.equal(n("<title>Reverse ETL | Census</title>", "https://getcensus.com"), "Census");
  for (const t of ["Welcome to nginx!", "Loading…", "Untitled Document", "403 Forbidden"]) assert.equal(n(`<title>${t}</title>`), "Acme", t);
  assert.equal(n('<meta property="og:site_name" content="\u001b]0;pwn\u0007Acme‮">'), "]0;pwnAcme");
});

test("init refuses an existing config before fetching anything", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-name-"));
  try {
    await writeFile(path.join(dir, "letter.config.mjs"), "export default {};\n");
    let fetched = 0;
    const code = await runCli(["init", "https://acme.com"], dir, { nonInteractive: true, fetchImpl: async () => (fetched++, new Response("")) });
    assert.equal(code, 1);
    assert.equal(fetched, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("page: an owned site (claimable: false) has no claim banner", () => {
  const html = pageWith({ claimable: false });
  assert.doesNotMatch(html, /id="claim"/);
  assert.match(html, /if \(!\$\("claim"\)\) return;/);
  assert.match(pageWith(), /<div class="claim" id="claim"/);
});

/** A stub of just the DOM the page's script uses. Elements are made on first lookup by id. */
function stubDom() {
  const els = new Map();
  const handlers = {};
  const node = (id = "") => {
    const n = {
      id, innerHTML: "", textContent: "", value: "", hidden: false, open: false, modal: false, dataset: {}, attrs: {}, href: "", className: "", children: [], parent: null,
      showModal() { n.open = true; n.modal = true; }, show() { n.open = true; n.modal = false; }, close() { if (!n.open) return; n.open = false; n.modal = false; queueMicrotask(() => handlers[`${n.id}:close`]?.()); }, focus() {}, querySelector: () => ({}),
      setAttribute(k, v) { n.attrs[k] = String(v); }, removeAttribute(k) { delete n.attrs[k]; }, getAttribute: (k) => n.attrs[k], style: { setProperty() {} }, getBoundingClientRect: () => ({ bottom: 70 }),
      addEventListener: (t, fn) => (handlers[`${n.id || n.className}:${t}`] = fn),
      after(x) { n.next = x; }, before(x) { x.parent = n.parent; }, append(...xs) { for (const x of xs) { x.parent = n; n.children.push(x); if (x.id) els.set(x.id, x); } },
    };
    return n;
  };
  const el = (id) => { if (!els.has(id)) els.set(id, node(id)); return els.get(id); };
  const tags = { "header .tag": node(), header: node(), main: node(), footer: node() };
  const body = node("body");
  const document = {
    body,
    head: node(),
    getElementById: (id) => (id === "claim" ? null : el(id)),
    querySelector: (sel) => tags[sel],
    createElement: () => node(),
    addEventListener: (t, fn) => (handlers[`document:${t}`] = fn),
  };
  return { el, handlers, document, body, tags };
}

/** Runs the page's script in a VM against a stub DOM, with `fetch` answered by `respond(url, init)`. */
async function runPage(html, { search = "", pathname = "/", respond = () => ({ body: "", type: "text/plain" }) } = {}) {
  const dom = stubDom();
  dom.el("data").textContent = html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1];
  const script = html.match(/<script>\n(\{[\s\S]*?\n\})\n<\/script>/)[1];
  const fetches = [];
  const urls = [];
  const location = { protocol: "https:", origin: "https://letter.acme.com", host: "letter.acme.com", hostname: "letter.acme.com", pathname, search, hash: "#claim=abc", get href() { return "https://letter.acme.com" + this.pathname + this.search + this.hash; } };
  const sandbox = {
    document: dom.document,
    location,
    history: { state: null, pushState: (s, t, u) => urls.push(["push", u]), replaceState: (s, t, u) => urls.push(["replace", u]) },
    window: { addEventListener() {} },
    navigator: {},
    URL,
    URLSearchParams,
    setTimeout,
    setInterval,
    queueMicrotask,
    fetch: async (url, init) => {
      fetches.push({ url, init });
      const r = await respond(url, init);
      return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, headers: { get: () => r.type }, text: async () => r.body };
    },
  };
  const vm = await import("node:vm");
  vm.runInNewContext(script, sandbox);
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  await settle();
  return { ...dom, fetches, urls, settle, location };
}

/** Runs the page's script against a stub DOM and a stubbed fetch, and returns the answer area after `q` is asked. */
async function askOnPage(html, q, reply) {
  let sent = null;
  const page = await runPage(html, { respond: (url, init) => ((sent = JSON.parse(init.body)), { body: JSON.stringify(reply), type: "application/json" }) });
  page.el("q").value = q;
  page.handlers["askForm:submit"]({ preventDefault() {} });
  await page.settle();
  return { out: page.el("out").innerHTML, sent };
}

const llms = "# Acme\n\n- [About](https://letter.acme.com/about.md)\n- [Docs](https://acme.com/docs)\n";
const agentReplies = (url, init) =>
  url === "/llms.txt" ? { body: llms, type: "text/plain; charset=utf-8" }
  : url === "/about.md" ? { body: "# About\n\nAcme makes widgets.", type: "text/markdown; charset=utf-8" }
  : url === "/ask" ? { body: JSON.stringify({ outcome: "answered", answer: "Ten dollars [1].", citations: [{ n: 1, title: "Pricing", url: "https://acme.com/pricing", quote: "$10" }], q: JSON.parse(init.body).question }), type: "application/json" }
  : { body: "nope", type: "text/plain", status: 404 };
const pick = (page, v) => page.handlers["view:change"]({ target: { value: v } });

test("view switch: the HTML an agent reads has none of it, and Human fetches nothing extra", async () => {
  const html = pageWith();
  const outside = html.replace(/<script[\s\S]*?<\/script>/g, "");
  assert.doesNotMatch(outside, /Cyborg|radiogroup|id="bot"|#bot|\.view\{|data-view/);
  const page = await runPage(html, { respond: agentReplies });
  assert.equal(page.body.attrs["data-view"], undefined);
  assert.deepEqual(page.fetches, []);
  assert.deepEqual(page.urls, []);
});

test("view switch: a radio group with Human checked, or the view the URL names", async () => {
  for (const [search, want] of [["", "human"], ["?view=bot", "bot"], ["?view=cyborg", "cyborg"], ["?view=robot", "human"], ["?view=human", "human"]]) {
    const page = await runPage(pageWith(), { search, respond: agentReplies });
    assert.equal(page.body.attrs["data-view"], want === "human" ? undefined : want, search);
  }
  const sw = (await runPage(pageWith(), { search: "?view=cyborg", respond: agentReplies })).tags["header .tag"].next;
  assert.equal(sw.attrs.role, "radiogroup");
  assert.equal(sw.attrs["aria-label"], "View");
  assert.deepEqual([...sw.innerHTML.matchAll(/<label><input type="radio" name="view" value="(\w+)"( checked)?>(\w+)<\/label>/g)].map((m) => [m[1], Boolean(m[2]), m[3]]), [
    ["human", false, "Human"],
    ["cyborg", true, "Cyborg"],
    ["bot", false, "Bot"],
  ]);
});

test("view switch: Bot shows llms.txt, a page's .md twin and the raw /ask reply, each fetched from the site", async () => {
  const page = await runPage(pageWith({ examples: [] }), { search: "?view=bot", respond: agentReplies });
  assert.match(page.el("botReq").innerHTML, /<b>GET \/llms\.txt<\/b>  text\/plain/);
  assert.match(page.el("botBody").innerHTML, /^# Acme/);
  // A page URL in what the agent read opens that page.
  assert.match(page.el("botBody").innerHTML, /<a href="\/about\.md" data-i="0">https:\/\/letter\.acme\.com\/about\.md<\/a>/);
  assert.doesNotMatch(page.el("botBody").innerHTML, /href="https:\/\/acme\.com\/docs"/);
  page.handlers["botBody:click"]({ preventDefault() {}, target: { closest: () => ({ dataset: { i: "0" } }) } });
  await page.settle();
  assert.match(page.el("botReq").innerHTML, /<b>GET \/about\.md<\/b>  text\/markdown/);
  assert.equal(page.el("botBody").innerHTML, "# About\n\nAcme makes widgets.");
  assert.equal(page.el("dB").textContent, "# About\n\nAcme makes widgets.");
  assert.equal(page.el("dlg").modal, false);
  assert.deepEqual(page.urls.at(-1), ["push", "/about?view=bot#claim=abc"]);
  // Escape closes the panel and the Bot view returns home.
  page.handlers["document:keydown"]({ key: "Escape" });
  await page.settle();
  assert.match(page.el("botReq").innerHTML, /GET \/llms\.txt/);
  // Asking: one POST, shown raw (indented) in Bot.
  page.el("q").value = "How much?";
  page.handlers["askForm:submit"]({ preventDefault() {} });
  await page.settle();
  assert.match(page.el("botReq").innerHTML, /<b>POST \/ask<\/b>  application\/json\n\{&quot;question&quot;:&quot;How much\?&quot;/);
  assert.match(page.el("botBody").innerHTML, /^\{\n  &quot;outcome&quot;: &quot;answered&quot;,/);
  assert.match(page.el("out").innerHTML, /Ten dollars <sup>1<\/sup>/);
  assert.equal(page.fetches.filter((f) => f.url === "/ask").length, 1);
  assert.equal(page.fetches.filter((f) => f.url === "/llms.txt").length, 1);
});

test("view switch: an example question asked in Cyborg is a real /ask, never the copy in the page", async () => {
  const page = await runPage(pageWith(), { search: "?view=cyborg", respond: agentReplies });
  page.handlers["chips:click"]({ target: { closest: () => ({ dataset: { i: "0" } }) } });
  await page.settle();
  const ask = page.fetches.find((f) => f.url === "/ask");
  assert.ok(ask);
  assert.match(page.el("botBody").innerHTML, /Ten dollars/);
  assert.match(page.el("out").innerHTML, /Quote &lt;\/script&gt;/);
});

test("view switch: choosing a view keeps the path and hash, and Human drops ?view", async () => {
  const page = await runPage(pageWith(), { pathname: "/about", respond: agentReplies });
  assert.equal(page.el("dlg").modal, true);
  pick(page, "cyborg");
  await page.settle();
  assert.deepEqual(page.urls.at(-1), ["replace", "/about?view=cyborg#claim=abc"]);
  assert.equal(page.body.attrs["data-view"], "cyborg");
  // The panel reopens without a backdrop beside the Bot view, and stays open.
  assert.equal(page.el("dlg").open, true);
  assert.equal(page.el("dlg").modal, false);
  assert.match(page.el("botReq").innerHTML, /GET \/about\.md/);
  page.location.search = "?view=cyborg";
  pick(page, "human");
  await page.settle();
  assert.deepEqual(page.urls.at(-1), ["replace", "/about#claim=abc"]);
  assert.equal(page.el("dlg").modal, true);
  assert.equal(page.fetches.filter((f) => f.url === "/about.md").length, 1);
});

test("page: Ask shows the app's written answer with its numbered sources", async () => {
  const html = pageWith({ examples: [] });
  const { out, sent } = await askOnPage(html, "How much is it?", {
    outcome: "answered",
    answer: "Acme costs $10 a month [1].",
    citations: [{ n: 1, source_id: "s1", title: "Pricing", url: "https://acme.com/pricing", quote: "$10 a month" }],
    transact_id: "t1",
  });
  assert.equal(sent.question, "How much is it?");
  assert.equal(sent.query.text, "How much is it?");
  assert.match(out, /Acme costs \$10 a month <sup>1<\/sup>\./);
  assert.match(out, /href="https:\/\/acme\.com\/pricing"/);
  assert.match(out, /<span>\/pricing<\/span>/);
});

test("page: a self-hosted NLWeb answer still shows its quotes", async () => {
  const html = pageWith({ examples: [] });
  const { out } = await askOnPage(html, "What is Acme?", {
    _meta: { outcome: "answered" },
    answer: "ignored",
    results: [{ name: "About", url: "https://acme.com/about", description: "Acme makes widgets.", grounding: { evidence: "Acme makes widgets." } }],
  });
  assert.match(out, /Acme makes widgets\.<sup>1<\/sup>/);
  assert.doesNotMatch(out, /ignored/);
});

test("page: an example with written text shows it, without sources when it has none", async () => {
  const html = pageWith({ examples: [{ question: "Do you ship?", answer: { outcome: "answered", text: "Yes, worldwide.", citations: [] } }] });
  const data = JSON.parse(html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data.examples[0].answer.text, "Yes, worldwide.");
  const { out } = await askOnPage(html, "Do you ship?", null);
  assert.match(out, /Yes, worldwide\./);
  assert.doesNotMatch(out, /Sources/);
});

test("page: a written answer's marks follow its citations' numbers, gaps and all", async () => {
  const { out } = await askOnPage(pageWith({ examples: [] }), "Price?", {
    outcome: "answered",
    answer: "Ten dollars [5], billed monthly [2], see [3].",
    citations: [
      { n: 5, title: "Pricing", url: "https://acme.com/pricing", quote: "$10" },
      { n: 2, title: "Billing", url: "https://acme.com/billing", quote: "monthly" },
    ],
  });
  assert.match(out, /Ten dollars <sup>5<\/sup>, billed monthly <sup>2<\/sup>, see \[3\]\./);
  assert.match(out, /<b><i>2<\/i>Billing<\/b>[\s\S]*<b><i>5<\/i>Pricing<\/b>/);
});

test("page: answer links are plain links crawlers follow, the rest behind All answers; unsafe hrefs dropped", () => {
  const links = Array.from({ length: 14 }, (_, i) => ({ title: `Q${i} ${hostile}`, href: `__ORIGIN__/q-${i}` }));
  const bad = ["javascript:alert(1)", " javascript:alert(1)", "\tjavascript:alert(1)", "\njavascript:x", "java\tscript:alert(1)", "data:text/html,x"];
  const html = pageWith({ links: [...links, ...bad.map((href) => ({ title: "bad", href })), { title: "ok", href: "https://acme.com/x" }] });
  assert.doesNotMatch(html, /script:|data:text/);
  assert.match(html, /<h2>Answers<\/h2>/);
  assert.match(html, /<a href="__ORIGIN__\/q-0">Q0 &lt;\/script&gt;/);
  assert.match(html, /<summary>All 15 answers<\/summary>[\s\S]*href="__ORIGIN__\/q-13"[\s\S]*href="https:\/\/acme\.com\/x"/);
  assert.doesNotMatch(html, /javascript:alert/);
  assert.doesNotMatch(pageWith(), /<h2>Answers<\/h2>/);
  assert.match(pageWith({ pages: [] }), /<section hidden><div class="wrap">\s*<h2>What agents read/);
});

test("buildPageBundle: twins, passages and the page from pages a host holds, leaving its own files alone", async () => {
  const doc = (route, markdown, extra = {}) => ({
    route,
    title: `${route} | Acme`,
    markdown,
    canonicalUrl: `https://acme.com${route}`,
    sourceRef: `https://acme.com${route}`,
    sourceHash: "h",
    owner: "generated",
    ...extra,
  });
  const { files, passages } = await buildPageBundle({
    name: "Acme",
    siteUrl: "https://acme.com",
    agentHost: "acme.agents.example",
    kit: structuredClone(DEFAULT_BRAND_KIT),
    docs: [
      doc("/", "# Acme\n\nAcme makes widgets for teams.", { markdownPath: "pages/home.md" }),
      doc("/about", "# About\n\nAcme was founded in 2020 by two engineers."),
      doc("/how-much", "# Clash\n\nThis twin would shadow the host's own."),
      doc("/agents", "# Agents\n\nThe discovery file is served at /agents.md first, so this twin moves to /agents/index.md."),
    ],
    examples: [{ question: "Do you ship?", answer: { outcome: "answered", text: "Yes.", citations: [] } }],
    discovery: ["llms.txt", "agents.md"],
    links: [{ title: "How much?", href: "/how-much" }],
    claimable: false,
    taken: new Set(["how-much.md", "index.md"]),
  });
  assert.deepEqual(Object.keys(files).sort(), [
    "index.html",
    "index/passages.json",
    "pages/about.md",
    "pages/agents/index.md",
    "pages/home.md",
    "preview.html",
  ]);
  assert.deepEqual([...new Set(passages.map((p) => p.route))], ["/", "/about", "/agents"]);
  assert.doesNotMatch(files["index.html"], /<script|<style/);
  assert.match(files["index.html"], /<a href="\/how-much">How much\?<\/a>/);
  const html = files["preview.html"];
  assert.doesNotMatch(html, /id="claim"/);
  assert.match(html, /<a href="\/how-much">How much\?<\/a>/);
  const data = JSON.parse(html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(data.pages.map((p) => [p.r, p.md]), [
    ["/", "/home.md"],
    ["/about", "/about.md"],
    ["/agents", "/agents/index.md"],
  ]);
  assert.equal(data.examples[0].answer.text, "Yes.");
});

test("view switch: Bot follows the last thing done, and a failed fetch is tried again", async () => {
  let fail = true;
  const page = await runPage(pageWith({ examples: [] }), {
    search: "?view=cyborg",
    respond: (url, init) => (url === "/ask" && fail ? { body: "busy", type: "text/plain", status: 503 } : agentReplies(url, init)),
  });
  page.handlers["pages:click"]({ target: { closest: () => ({ dataset: { i: "0" } }) } });
  await page.settle();
  assert.match(page.el("botReq").innerHTML, /GET \/about\.md/);
  // Asking with the panel open: Bot shows the answer, not the page.
  page.el("q").value = "How much?";
  page.handlers["askForm:submit"]({ preventDefault() {} });
  await page.settle();
  assert.match(page.el("botReq").innerHTML, /POST \/ask<\/b>  text\/plain  503/);
  assert.match(page.el("out").innerHTML, /Couldn't reach this site/);
  fail = false;
  page.handlers["askForm:submit"]({ preventDefault() {} });
  await page.settle();
  assert.equal(page.fetches.filter((f) => f.url === "/ask").length, 2);
  assert.match(page.el("botReq").innerHTML, /POST \/ask<\/b>  application\/json/);
  assert.match(page.el("out").innerHTML, /Ten dollars/);
});

test("view switch: a deep link in Bot fetches only that page's twin", async () => {
  const page = await runPage(pageWith(), { pathname: "/about", search: "?view=bot", respond: agentReplies });
  assert.deepEqual(page.fetches.map((f) => f.url), ["/about.md"]);
  assert.match(page.el("botReq").innerHTML, /GET \/about\.md/);
});
