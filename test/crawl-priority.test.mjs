import assert from "node:assert/strict";
import test from "node:test";
import { isChromeElement } from "../dist/sources/chrome.js";
import { crawlPublicSite, crawlRank } from "../dist/sources/crawl.js";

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
