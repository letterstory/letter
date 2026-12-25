import assert from "node:assert/strict";
import test from "node:test";
import { isChromeElement } from "../dist/sources/chrome.js";
import { crawlPublicSite, crawlRank, looksClientRendered } from "../dist/sources/crawl.js";

test("a capped crawl reads the homepage's key pages before sitemap posts", async () => {
  // The sitemap lists 40 dated posts first; the homepage links /pricing. With 5 pages, /pricing still makes it.
  const posts = Array.from({ length: 40 }, (_, i) => `https://acme.com/blog/2025/post-${i}`);
  const sitemap = `<?xml version="1.0"?><urlset>${posts.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
  const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/sitemap.xml") return new Response(sitemap, { status: 200, headers: { "content-type": "application/xml" } });
    if (u.pathname === "/") return new Response(page("Acme", 'Welcome. <a href="/pricing">Pricing</a> <a href="/about">About</a>'), { status: 200, headers: { "content-type": "text/html" } });
    return new Response(page(u.pathname, "Text for this page, long enough to keep."), { status: 200, headers: { "content-type": "text/html" } });
  };
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 5, fetchImpl });
  const routes = docs.map((d) => d.route);
  assert.equal(routes[0], "/");
  assert.ok(routes.includes("/pricing"), routes.join(","));
  assert.ok(routes.includes("/about"), routes.join(","));
  assert.ok(crawlRank("https://acme.com/pricing") < crawlRank("https://acme.com/blog/2025/post-1"));
  assert.ok(crawlRank("https://acme.com/features") < crawlRank("https://acme.com/some-page"));
  assert.ok(crawlRank("https://acme.com/pricing/index.html") < crawlRank("https://acme.com/some-page"));
  assert.ok(crawlRank("https://acme.com/pricing") < crawlRank("https://acme.com/pricing/index.html"));
});

test("a homepage that redirects to its own subdomain is crawled there; other hosts are refused", async () => {
  const page = (title) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>Text for this page, long enough to keep.</p><a href="/pricing">Pricing</a></main></body></html>`;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.hostname === "acme.com") return new Response(null, { status: 301, headers: { location: "https://shop.acme.com/" } });
    if (u.hostname === "evil.com") return new Response(null, { status: 301, headers: { location: "https://other.com/" } });
    if (u.pathname === "/sitemap.xml") return new Response("", { status: 404 });
    return new Response(page(`${u.hostname}${u.pathname}`), { status: 200, headers: { "content-type": "text/html" } });
  };
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 5, fetchImpl });
  assert.deepEqual(docs.map((d) => d.canonicalUrl).sort(), ["https://shop.acme.com/", "https://shop.acme.com/pricing"]);
  await assert.rejects(crawlPublicSite({ siteUrl: "https://evil.com", maxPages: 5, fetchImpl }), /cross-host redirect/);
});

test("a noindex page isn't crawled into the site, but its links are followed", async () => {
  const page = (title, head = "") => `<!doctype html><html><head><title>${title}</title>${head}</head><body><main><h1>${title}</h1><p>Text for this page, long enough to keep.</p><a href="/pricing">Pricing</a><a href="/app">App</a></main></body></html>`;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/sitemap.xml") return new Response("", { status: 404 });
    if (u.pathname === "/") return new Response(page("Home", '<meta name="robots" content="noindex, follow">'), { status: 200, headers: { "content-type": "text/html" } });
    if (u.pathname === "/pricing") return new Response(page("Pricing", '<!-- <meta name="robots" content="noindex"> -->'), { status: 200, headers: { "content-type": "text/html" } });
    if (u.pathname === "/app") return new Response(page("App"), { status: 200, headers: { "content-type": "text/html", "x-robots-tag": "noindex" } });
    return new Response(page(u.pathname), { status: 200, headers: { "content-type": "text/html" } });
  };
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 5, fetchImpl });
  assert.deepEqual(docs.map((d) => d.route), ["/pricing"]);
});

test("mock product surfaces and aria-hidden decoration are chrome", () => {
  assert.equal(isChromeElement("div", ' class="agent-app_chatPane__BXR_C" aria-label="Conversation"'), true);
  assert.equal(isChromeElement("div", ' class="hero-mockup"'), true);
  assert.equal(isChromeElement("div", ' className="browser-frame"'), true);
  assert.equal(isChromeElement("div", ' aria-hidden="true"'), true);
  assert.equal(isChromeElement("div", " aria-hidden={true}"), true);
  // Real content with similar words stays.
  assert.equal(isChromeElement("section", ' class="chat-support-hours"'), false);
  assert.equal(isChromeElement("div", ' class="pricing-table"'), false);
  assert.equal(isChromeElement("div", ' aria-hidden="false"'), false);
});

test("a page with almost no text in its HTML is read as rendered, and its rendered links are followed", async () => {
  const shell = `<!doctype html><html><head><title>Wallfacer</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;
  const long = "Wallfacer reviews every pull request before it merges and explains each finding in plain words. ".repeat(6);
  const full = `<!doctype html><html><head><title>Docs</title></head><body><main><h1>Docs</h1><p>${long}</p></main></body></html>`;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/sitemap.xml") return new Response("", { status: 404 });
    if (u.pathname === "/docs") return new Response(full, { status: 200, headers: { "content-type": "text/html" } });
    return new Response(shell, { status: 200, headers: { "content-type": "text/html" } });
  };
  const rendered = [];
  const thin = [];
  const renderPage = async (url, sourceHash) => {
    rendered.push(url);
    assert.match(sourceHash, /^[0-9a-f]{64}$/);
    if (url.endsWith("/pricing")) return null;
    // A render with no more text than the HTML still has its links followed.
    if (url.endsWith("/about")) return { markdown: "[Team](/team)" };
    return {
      title: "Wallfacer: code review",
      markdown: `${long}\n\n[Docs](/docs) [Pricing](https://wallfacer.dev/pricing) [Elsewhere](https://other.com/x)`,
      links: ["https://wallfacer.dev/about"],
    };
  };
  const docs = await crawlPublicSite({ siteUrl: "https://wallfacer.dev", maxPages: 10, fetchImpl, renderPage, onThinPage: (p) => thin.push(p) });
  const byRoute = Object.fromEntries(docs.map((d) => [d.route, d]));
  assert.deepEqual(Object.keys(byRoute).sort(), ["/", "/about", "/docs", "/pricing", "/team"]);
  assert.match(byRoute["/"].markdown, /^# Wallfacer: code review\n\nWallfacer reviews every pull request/);
  assert.equal(byRoute["/"].title, "Wallfacer: code review");
  // Drift is read from the rendered text, not the HTML shell that stays the same.
  assert.notEqual(byRoute["/"].sourceHash, byRoute["/pricing"].sourceHash);
  // A page with enough text in its HTML is never sent to the renderer.
  assert.ok(!rendered.includes("https://wallfacer.dev/docs"), rendered.join(","));
  assert.ok(!rendered.some((u) => u.includes("other.com")));
  // A render that returns nothing keeps the raw read and is reported as unrendered.
  assert.equal(byRoute["/pricing"].markdown.trim(), "# Wallfacer");
  assert.deepEqual(thin.find((p) => p.url.endsWith("/pricing")), { url: "https://wallfacer.dev/pricing", rendered: false });
  assert.deepEqual(thin.find((p) => p.url === "https://wallfacer.dev/"), { url: "https://wallfacer.dev/", rendered: true });
});

test("a render that throws or reads less than the raw HTML keeps the raw read", async () => {
  const page = `<!doctype html><html><head><title>Acme</title></head><body><main><h1>Acme</h1><p>Short raw text here.</p></main></body></html>`;
  const fetchImpl = async (url) =>
    new URL(url).pathname === "/sitemap.xml" ? new Response("", { status: 404 }) : new Response(page, { status: 200, headers: { "content-type": "text/html" } });
  for (const renderPage of [async () => { throw new Error("down"); }, async () => ({ markdown: "Hi" })]) {
    const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 1, fetchImpl, renderPage });
    assert.match(docs[0].markdown, /Short raw text here\./);
  }
});

test("a crawl saves one page per address: /index.html, /x/ and /x/index.html are the same page", async () => {
  const long = "Acme builds scheduling tools for small teams that want fewer meetings and clearer weeks. ".repeat(6);
  const page = (title, links = "") => `<!doctype html><html><head><title>${title}</title></head><body><nav>${links}</nav><main><h1>${title}</h1><p>${long}</p></main></body></html>`;
  const fetched = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    fetched.push(u.pathname);
    if (u.pathname === "/sitemap.xml") return new Response(`<urlset><url><loc>https://acme.com/index.html</loc></url><url><loc>https://acme.com/docs/index.html</loc></url></urlset>`, { status: 200, headers: { "content-type": "application/xml" } });
    if (u.pathname === "/old") return new Response(null, { status: 301, headers: { location: "https://acme.com/docs/" } });
    const links = '<a href="/index.html">Home</a> <a href="/docs/">Docs</a> <a href="/docs/index.html">Docs</a> <a href="/old">Old</a>';
    return new Response(page(u.pathname === "/" || u.pathname === "/index.html" ? "Acme" : "Docs", links), { status: 200, headers: { "content-type": "text/html" } });
  };
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 10, fetchImpl });
  assert.deepEqual(docs.map((d) => d.route).sort(), ["/", "/docs"]);
  assert.ok(!fetched.includes("/index.html") && !fetched.includes("/docs/index.html"), fetched.join(","));
});

test("a page served only at /docs/index.html is kept when /docs is a 404", async () => {
  const page = (title, links = "") => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${"Acme plans your week. ".repeat(30)}</p>${links}</main></body></html>`;
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname;
    const body = p === "/" ? page("Acme", '<a href="/docs">Docs</a><a href="/docs/index.html">Docs</a>') : p === "/docs/index.html" ? page("Docs") : null;
    return body ? new Response(body, { status: 200, headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  };
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 5, fetchImpl });
  assert.deepEqual(docs.map((d) => [d.route, d.canonicalUrl]), [["/", "https://acme.com/"], ["/docs", "https://acme.com/docs/index.html"]]);
});

test("only a client-rendered page with little text counts as thin; a short static page does not", async () => {
  const shell = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const noscript = `<!doctype html><html><head><title>Docs</title></head><body><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;
  const short = `<!doctype html><html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Free for five people.</p></main></body></html>`;
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname;
    if (p === "/sitemap.xml") return new Response("", { status: 404 });
    const body = p === "/" ? `${shell.replace("</body>", '<a href="/pricing">P</a><a href="/docs">D</a></body>')}` : p === "/docs" ? noscript : short;
    return new Response(body, { status: 200, headers: { "content-type": "text/html" } });
  };
  const thin = [];
  const rendered = [];
  await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 5, fetchImpl, renderPage: async (u) => (rendered.push(u), null), onThinPage: (p) => thin.push(p.url) });
  assert.deepEqual(thin.sort(), ["https://acme.com/", "https://acme.com/docs"]);
  assert.ok(!rendered.includes("https://acme.com/pricing"), "a short static page is never sent to the renderer");
  assert.equal(looksClientRendered(short), false);
});

test("a page with a heading whose content loads in the browser is still read as rendered; one with no more text is not reported", async () => {
  const page = (title, links = "") => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${links}<div id="list"></div></main><script src="/app.js"></script></body></html>`;
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname;
    if (p === "/sitemap.xml") return new Response("", { status: 404 });
    return new Response(p === "/" ? page("Acme", '<a href="/merch">M</a><a href="/contact">C</a>') : page(p.slice(1)), { status: 200, headers: { "content-type": "text/html" } });
  };
  const thin = [];
  const renderPage = async (url) => (url.endsWith("/merch") ? { title: "Merch", markdown: "# Merch\n\nHoodies, mugs and stickers, shipped worldwide." } : null);
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 5, fetchImpl, renderPage, onThinPage: (p) => thin.push(p) });
  assert.match(docs.find((d) => d.route === "/merch").markdown, /Hoodies, mugs and stickers/);
  assert.deepEqual(thin, [{ url: "https://acme.com/merch", rendered: true }]);
});

test("an app shell is client-rendered whatever its mount element or loading message; short static pages are not", () => {
  const js = '<script type="module" src="/app.js"></script>';
  const page = (body) => `<!doctype html><html><head><title>Acme</title></head><body>${body}</body></html>`;
  for (const shell of [
    `<div id="root"><div class="spinner"></div></div>${js}`,
    `<div id="root">Loading...</div>${js}`,
    `<div id="app"><!--app-html--></div>${js}`,
    `<app-root></app-root>${js}`,
    `<div id="mount"></div>${js}`,
    `<div id="root"></div>`,
    `<noscript><p>Please enable JavaScript.</p></noscript>`,
  ]) assert.equal(looksClientRendered(page(shell)), true, shell);
  for (const still of [
    `<h1>Pricing</h1><p>Free for five people.</p>${js}`,
    `<noscript><iframe src="https://tags.example/ns.html"></iframe></noscript><h1>Hi</h1><script type="text/javascript">1</script><noscript><img src="/x.gif"></noscript>`,
    `<div id="__next"><h1>Contact</h1><p>hi@acme.com</p></div>${js}`,
  ]) assert.equal(looksClientRendered(page(still)), false, still);
});
