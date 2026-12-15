import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildPageBundle,
  buildPlainPage,
  compileAgentSite,
  createAgentSiteHandler,
  DEFAULT_BRAND_KIT,
  DESIGNED_PAGE,
  homePage,
  PLAIN_PAGE,
  resolveConfig,
} from "../dist/index.js";

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

test("homePage: the designed page only for a browser on the preview; ?view=bot and agents get the plain page", () => {
  const at = (url, accept, preview) => homePage({ preview, accept, url });
  assert.equal(at("https://p.example/", BROWSER, true), DESIGNED_PAGE);
  assert.equal(at("https://p.example/?view=cyborg", BROWSER, true), DESIGNED_PAGE);
  assert.equal(at("https://p.example/?view=bot", BROWSER, true), PLAIN_PAGE);
  assert.equal(at("https://p.example/", "*/*", true), PLAIN_PAGE);
  assert.equal(at("https://p.example/", null, true), PLAIN_PAGE);
  assert.equal(at("https://p.example/", "text/html;q=0", true), PLAIN_PAGE);
  // A live site: the plain page for everyone, a browser included.
  assert.equal(at("https://agents.example/", BROWSER, false), PLAIN_PAGE);
  assert.equal(at("https://agents.example/", "*/*", false), PLAIN_PAGE);
  assert.equal(at("https://agents.example/?view=bot", BROWSER, false), PLAIN_PAGE);
});

test("plain page: all content, no script or styles, every example, answer, page and discovery file linked", () => {
  const html = buildPlainPage({
    name: "Acme <Co>",
    siteUrl: "https://www.acme.com",
    pages: [{ route: "/about", title: "About | Acme", markdownPath: "pages/about.md", canonicalUrl: "https://acme.com/about", words: 10 }],
    examples: [
      {
        question: "Who founded Acme?",
        answer: { outcome: "answered", citations: [{ route: "/about", title: "About | Acme", canonicalUrl: "https://acme.com/about", quote: "Two engineers in 2020." }] },
      },
      { question: "Do you ship to Mars?", answer: { outcome: "not_in_sources", citations: [] } },
    ],
    discovery: ["llms.txt", ".well-known/mcp.json"],
    links: [{ title: "How much?", href: "/how-much" }, { title: "Bad", href: "javascript:alert(1)" }],
  });
  assert.doesNotMatch(html, /<script|<style|style=/);
  assert.match(html, /<h1>Ask about Acme &lt;Co&gt;<\/h1>/);
  assert.match(html, /<a href="\/ask\?q=What%20does%20Acme%20%3CCo%3E%20do%3F">Ask a question<\/a>/);
  assert.match(html, /<h3>Who founded Acme\?<\/h3>\n<p>Two engineers in 2020\.<\/p>\n<p>Sources: <a href="https:\/\/acme\.com\/about">About<\/a><\/p>/);
  assert.doesNotMatch(html, /Mars/);
  assert.match(html, /<a href="\/how-much">How much\?<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<a href="\/about\.md">About<\/a> \(<a href="https:\/\/acme\.com\/about">\/about<\/a>\)/);
  assert.match(html, /<a href="\/\.well-known\/mcp\.json">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.acme\.com">/);
});

test("buildPageBundle leaves the plain page to a host that writes its own", async () => {
  const { files } = await buildPageBundle({
    name: "Acme",
    siteUrl: "https://acme.com",
    agentHost: "acme.agents.example",
    kit: structuredClone(DEFAULT_BRAND_KIT),
    docs: [],
    examples: [],
    discovery: [],
    claimable: false,
    taken: new Set(["index.html"]),
  });
  assert.equal(files[PLAIN_PAGE], undefined);
  assert.match(files[DESIGNED_PAGE], /<script/);
});

test("handler: a self-hosted site serves the plain page to everyone; the preview (letter dev) the designed one to a browser", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-home-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nAcme makes widgets.\n", "utf8");
    await writeFile(path.join(dir, "docs", "about.md"), "# About\n\nAcme was founded in 2020.\n", "utf8");
    const bundle = await compileAgentSite({
      config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["docs"] }),
      rootDir: dir,
      writeToDisk: false,
    });
    assert.doesNotMatch(bundle.files[PLAIN_PAGE], /<script/);
    assert.match(bundle.files[DESIGNED_PAGE], /<script/);
    const get = async (handle, url, accept) => {
      const res = await handle(new Request(url, { headers: accept ? { accept } : {} }));
      return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
    };

    const live = createAgentSiteHandler({ bundle });
    for (const accept of [BROWSER, "*/*", null]) {
      const res = await get(live, "https://agents.acme.com/", accept);
      assert.equal(res.body, bundle.files[PLAIN_PAGE], `live / for ${accept}`);
    }
    // A page's route on a live site is its Markdown, for a browser too.
    const about = await get(live, "https://agents.acme.com/docs/about", BROWSER);
    assert.match(about.type, /text\/markdown/);

    const preview = createAgentSiteHandler({ bundle, preview: true });
    assert.equal((await get(preview, "http://127.0.0.1:4321/", BROWSER)).body, bundle.files[DESIGNED_PAGE]);
    assert.equal((await get(preview, "http://127.0.0.1:4321/docs/about", BROWSER)).body, bundle.files[DESIGNED_PAGE]);
    assert.equal((await get(preview, "http://127.0.0.1:4321/?view=bot", BROWSER)).body, bundle.files[PLAIN_PAGE]);
    assert.equal((await get(preview, "http://127.0.0.1:4321/", "*/*")).body, bundle.files[PLAIN_PAGE]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
