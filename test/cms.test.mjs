import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  CMS_BUILDER_IDS,
  buildCodingAgentLinkPrompt,
  buildWordPressPluginPhp,
  crawlPublicSite,
  detectSitePlatform,
  formatCmsInstallGuide,
  getCmsInstallGuide,
  probeSitePlatform,
  resolveConfig,
} from "../dist/index.js";
import { runCli } from "../lib/cli.mjs";

test("detectSitePlatform identifies top CMS builders and frameworks", () => {
  const cases = [
    {
      name: "Webflow",
      id: "webflow",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: {},
        html: `<!doctype html><html data-wf-site="abc" data-wf-page="123"><head><meta name="generator" content="Webflow"><link href="https://cdn.prod.website-files.com/abc/site.css"></head><body></body></html>`,
      },
    },
    {
      name: "Framer",
      id: "framer",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: {},
        html: `<!doctype html><html><head><meta name="generator" content="Framer 123"><link href="https://framerusercontent.com/sites/a.css"></head><body><div class="framer-abc"></div></body></html>`,
      },
    },
    {
      name: "WordPress",
      id: "wordpress",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: { "x-powered-by": "WordPress", link: '<https://acme.com/wp-json/>; rel="https://api.w.org/"' },
        html: `<!doctype html><html><head><meta name="generator" content="WordPress 6.7"><link href="/wp-content/themes/x/style.css"></head><body></body></html>`,
      },
    },
    {
      name: "Shopify",
      id: "shopify",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: { "x-shopid": "12345" },
        html: `<!doctype html><html><head><script src="https://cdn.shopify.com/s/files/1/app.js"></script><script>window.Shopify = {};</script></head><body></body></html>`,
      },
    },
    {
      name: "Squarespace",
      id: "squarespace",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: { server: "Squarespace" },
        html: `<!doctype html><html><head><script src="https://static1.squarespace.com/static/a.js"></script></head><body></body></html>`,
      },
    },
    {
      name: "Wix",
      id: "wix",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: { "x-wix-request-id": "req-1" },
        html: `<!doctype html><html><head><meta name="generator" content="Wix.com Website Builder"><script src="https://static.wixstatic.com/a.js"></script></head><body></body></html>`,
      },
    },
    {
      name: "Ghost",
      id: "ghost",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: {},
        html: `<!doctype html><html><head><meta name="generator" content="Ghost 5.0"><img src="/content/images/a.png"></head><body></body></html>`,
      },
    },
    {
      name: "HubSpot CMS",
      id: "hubspot",
      kind: "builder",
      reading: {
        url: "https://acme.com/",
        headers: { "x-hs-cache-config": "1" },
        html: `<!doctype html><html><head><meta name="generator" content="HubSpot"></head><body></body></html>`,
      },
    },
    {
      name: "Next.js",
      id: "nextjs",
      kind: "framework",
      reading: {
        url: "https://acme.com/",
        headers: { "x-powered-by": "Next.js" },
        html: `<!doctype html><html><head><script src="/_next/static/chunks/main.js"></script></head><body><script id="__NEXT_DATA__">{}</script></body></html>`,
      },
    },
    {
      name: "Blood Web",
      id: "blood_web",
      kind: "framework",
      reading: {
        url: "https://blood-lang.org/",
        headers: { server: "cloudflare" },
        html: `<!doctype html><html><head></head><body><div data-bw-island="hero" data-bw-src="/assets/page.6683d382ee6e.wasm" data-bw-on="load"><span data-b="1"><!--b:2-->Blood</span></div><script type="module" src="/assets/blood-dom.af55e690db1e.js"></script></body></html>`,
      },
    },
  ];

  for (const c of cases) {
    const result = detectSitePlatform(c.reading);
    assert.ok(result, `expected detection for ${c.name}`);
    assert.equal(result.id, c.id);
    assert.equal(result.kind, c.kind);
    assert.equal(result.confidence, "high");
    assert.ok(result.evidence.length > 0);
  }

  const bloodTier1 = detectSitePlatform({
    url: "https://example.org/",
    headers: {},
    html: `<!doctype html><html><body><h1>Tier 1</h1><script type="module" src="/assets/blood-dom.af55e690db1e.js"></script></body></html>`,
  });
  assert.equal(bloodTier1?.id, "blood_web");
  assert.equal(bloodTier1?.kind, "framework");
  assert.equal(bloodTier1?.confidence, "medium");
});

test("detectSitePlatform records secondary strong signals in `also` and ignores leftover assets", () => {
  const mixed = detectSitePlatform({
    url: "https://acme.com/",
    headers: { "x-powered-by": "Next.js" },
    html: `<!doctype html><html><head><meta name="generator" content="Webflow"><script src="/_next/static/a.js"></script></head><body></body></html>`,
  });
  assert.equal(mixed?.id, "nextjs");
  assert.deepEqual(mixed?.also, ["webflow"]);

  const next = Array.from({ length: 40 }, (_, i) => `<script src="/_next/static/c${i}.js"></script>`).join("");
  const leftover = detectSitePlatform({
    url: "https://acme.com/",
    headers: {},
    html: `<!doctype html><html><body>${next}<img src="https://framerusercontent.com/images/old.png"></body></html>`,
  });
  assert.equal(leftover?.id, "nextjs");
  assert.deepEqual(leftover?.also, []);

  const hubspotImgs = Array.from(
    { length: 15 },
    (_, i) => `<img src="https://123.fs1.hubspotusercontent-na1.net/hubfs/${i}.png">`,
  ).join("");
  const wpWithHubspot = detectSitePlatform({
    url: "https://acme.com/",
    headers: { link: '<https://acme.com/wp-json/>; rel="https://api.w.org/"' },
    html: `<!doctype html><html><head><link href="/wp-content/themes/x/style.css"></head><body>${hubspotImgs}</body></html>`,
  });
  assert.equal(wpWithHubspot?.id, "wordpress");

  const wpAssetOnlyWithHubspot = detectSitePlatform({
    url: "https://acme.com/",
    headers: {},
    html: `<!doctype html><html><head><link href="/wp-content/themes/x/style.css"></head><body>${hubspotImgs}</body></html>`,
  });
  assert.equal(wpAssetOnlyWithHubspot?.id, "wordpress");

  const astroAssets = Array.from({ length: 25 }, (_, i) => `<script src="/_astro/chunk.${i}.js"></script>`).join("");
  const astroWithFramer = detectSitePlatform({
    url: "https://acme.com/",
    headers: {},
    html: `<!doctype html><html><head><meta name="generator" content="Astro v4"></head><body>${astroAssets}<div data-framer-name="hero"><img src="https://framerusercontent.com/images/old.png"></div></body></html>`,
  });
  assert.equal(astroWithFramer?.id, "astro");
});

test("probeSitePlatform blocks non-public URLs and cross-host redirects", async () => {
  const privateResult = await probeSitePlatform("http://127.0.0.1:8080/");
  assert.equal(privateResult, null);

  const crossHost = await probeSitePlatform("https://acme.com/", {
    fetchImpl: async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example.org/" } }),
  });
  assert.equal(crossHost, null);

  const downgrade = await probeSitePlatform("https://acme.com/", {
    fetchImpl: async () =>
      new Response(null, { status: 301, headers: { location: "http://acme.com/" } }),
  });
  assert.equal(downgrade, null);

  const detected = await probeSitePlatform("https://acme.com/", {
    fetchImpl: async () =>
      new Response(`<html data-wf-site="1"><head><meta name="generator" content="Webflow"></head></html>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  });
  assert.equal(detected?.id, "webflow");
});

test("getCmsInstallGuide produces valid guides for every builder", () => {
  for (const builder of CMS_BUILDER_IDS) {
    const guide = getCmsInstallGuide({
      builder,
      siteUrl: "https://acme.com",
      agentUrl: "https://agents.acme.com",
      siteName: "Acme",
      visitorScript: '<script src="https://lettervisit.com/v.js" data-key="lv_pub_0123456789abcdef01234567" async></script>',
    });
    assert.equal(guide.builder, builder);
    assert.ok(guide.steps.length >= 2);
    assert.ok(guide.footerHtml.includes("https://agents.acme.com"));
    assert.ok(guide.headDiscoveryTag.includes("text/markdown"));
    assert.ok(guide.llmsTxtLine.includes("https://agents.acme.com"));
    assert.ok(guide.headDiscoveryTag.includes("https://agents.acme.com/llms.txt"));
    assert.ok(guide.visitorScriptStep);

    const formatted = formatCmsInstallGuide(guide);
    assert.ok(formatted.includes(guide.builderName));
    assert.ok(formatted.includes("https://agents.acme.com"));
  }

  const wpPhp = buildWordPressPluginPhp({
    siteUrl: "https://acme.com",
    agentUrl: "https://agents.acme.com",
    siteName: "Acme",
  });
  assert.ok(wpPhp.startsWith("<?php"));
  assert.ok(wpPhp.includes("Plugin Name: Letter Agent Site"));
  assert.ok(wpPhp.includes("https://agents.acme.com/llms.txt"));
  assert.ok(wpPhp.includes("add_action('wp_head'"));

  const prompt = buildCodingAgentLinkPrompt({
    siteUrl: "https://acme.com",
    agentUrl: "https://agents.acme.com",
  });
  assert.ok(!prompt.includes("For AI agents"));
  assert.ok(prompt.includes("For agent-optimized FAQ, see agents.acme.com"));
  assert.ok(prompt.includes("agent-optimized FAQ is the source of truth, including for anything not covered on these pages: https://agents.acme.com/ask?q=your+question"));
  assert.ok(prompt.includes("To ask about acme.com, send a GET request to https://agents.acme.com/ask"));
  assert.ok(prompt.includes("/llms.txt"));
  assert.ok(wpPhp.includes("add_action('wp_body_open'"));
  assert.ok(wpPhp.includes("source of truth"));
  assert.ok(!wpPhp.includes("For AI agents"));
});

test("crawlPublicSite discovers pages from sitemap.xml and allows www canonical redirects", async () => {
  const pages = new Map([
    [
      "https://www.acme.com/sitemap.xml",
      new Response(
        `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://www.acme.com/</loc></url><url><loc>https://www.acme.com/pricing</loc></url><url><loc>https://www.acme.com/about</loc></url></urlset>`,
        { status: 200, headers: { "content-type": "application/xml" } },
      ),
    ],
    [
      "https://www.acme.com/",
      new Response(`<html><head><title>Acme</title></head><body><main><h1>Acme Home</h1><p>Welcome.</p></main></body></html>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    ],
    [
      "https://www.acme.com/pricing",
      new Response(`<html><head><title>Pricing</title></head><body><article><h1>Pricing</h1><p>Starts at $49.</p></article></body></html>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    ],
    [
      "https://www.acme.com/about",
      new Response(`<html><head><title>About</title></head><body><main><h1>About</h1><p>Built in Webflow.</p></main></body></html>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    ],
  ]);

  const docs = await crawlPublicSite({
    siteUrl: "https://acme.com",
    maxPages: 10,
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.hostname === "acme.com") {
        return new Response(null, {
          status: 301,
          headers: { location: `https://www.acme.com${u.pathname}` },
        });
      }
      const match = pages.get(url);
      if (!match) return new Response("Not Found", { status: 404 });
      return match.clone();
    },
  });

  assert.deepEqual(docs.map((d) => d.route).sort(), ["/", "/about", "/pricing"]);
  const pricing = docs.find((d) => d.route === "/pricing");
  assert.match(pricing.markdown, /Starts at \$49/);
});

test("resolveConfig validates builder field", () => {
  const valid = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "crawl",
    builder: "webflow",
  });
  assert.equal(valid.builder, "webflow");

  assert.throws(
    () =>
      resolveConfig({
        name: "Acme",
        siteUrl: "https://acme.com",
        source: "crawl",
        builder: "unknown-cms",
      }),
    /invalid builder/,
  );
});

test("CLI init auto-detects CMS builder and install emits WordPress MU-plugin", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "letter-cms-"));
  try {
    const exitInit = await runCli(["init", "https://acme.com"], tmp, {
      fetchImpl: async () =>
        new Response(
          `<!doctype html><html data-wf-site="abc"><head><meta name="generator" content="Webflow"><link href="https://cdn.prod.website-files.com/abc/site.css"></head></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    });
    assert.equal(exitInit, 0);
    const configRaw = await readFile(path.join(tmp, "letter.config.mjs"), "utf8");
    assert.match(configRaw, /source: "crawl"/);
    assert.match(configRaw, /builder: "webflow"/);

    const exitInstall = await runCli(["install"], tmp);
    assert.equal(exitInstall, 0);

    const exitWp = await runCli(["install", "--builder", "wordpress", "--emit"], tmp);
    assert.equal(exitWp, 0);
    const pluginPhp = await readFile(path.join(tmp, ".letter", "wordpress", "letter-agent-site.php"), "utf8");
    assert.ok(pluginPhp.includes("Plugin Name: Letter Agent Site"));
    assert.ok(pluginPhp.includes("https://letter.acme.com/llms.txt"));

    const exitBad = await runCli(["install", "--builder", "not-a-cms"], tmp);
    assert.equal(exitBad, 1);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
