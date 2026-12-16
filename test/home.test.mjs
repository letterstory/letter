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
  viewOf,
  VIEW_LINKS,
  PLAIN_PAGE,
  resolveConfig,
} from "../dist/index.js";

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

test("homePage: bot by default on a live address, human on the preview link, ?view= picks either anywhere", () => {
  const at = (url, preview) => homePage({ preview, url });
  // Live: bot for every request; the user agent and Accept never pick.
  assert.equal(at("https://agents.example/", false), PLAIN_PAGE);
  assert.equal(at("https://agents.example/?view=human", false), DESIGNED_PAGE);
  assert.equal(at("https://agents.example/?view=bot", false), PLAIN_PAGE);
  assert.equal(at("https://agents.example/?view=cyborg", false), PLAIN_PAGE);
  // The preview link: human by default.
  assert.equal(at("https://p.example/", true), DESIGNED_PAGE);
  assert.equal(at("https://p.example/?view=bot", true), PLAIN_PAGE);
  assert.equal(at("https://p.example/?view=human", true), DESIGNED_PAGE);
  assert.equal(at("https://p.example/?view=cyborg", true), DESIGNED_PAGE);
  assert.equal(viewOf({ preview: false, url: "https://agents.example/" }), "bot");
  assert.equal(viewOf({ preview: true, url: "https://p.example/" }), "human");
});

test("plain page: all content, no script, one dark monospace style, every example, answer, page and discovery file linked", () => {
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
  assert.doesNotMatch(html, /<script|style=/);
  assert.match(html, /<style>body\{background:#181818;color:#fff;font:12px\/1\.6 monospace;margin:0;padding:24px\}a\{color:inherit\}<\/style>/);
  assert.equal(html.match(/<style/g).length, 1);
  assert.match(html, /<h1>Ask about Acme &lt;Co&gt;<\/h1>/);
  assert.match(html, /<a href="\/ask\?q=What%20does%20Acme%20%3CCo%3E%20do%3F">Ask a question<\/a>/);
  assert.match(html, /<h3>Who founded Acme\?<\/h3>\n<p>Two engineers in 2020\.<\/p>\n<p>Sources: <a href="https:\/\/acme\.com\/about">About<\/a><\/p>/);
  assert.doesNotMatch(html, /Mars/);
  assert.match(html, /<a href="\/how-much">How much\?<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<a href="\/about\.md">About<\/a> \(<a href="https:\/\/acme\.com\/about">\/about<\/a>\)/);
  assert.match(html, /<a href="\/\.well-known\/mcp\.json">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.acme\.com">/);
  // One plain link to the human format, right under how to ask.
  assert.match(html, /Ask a question<\/a>\. [^\n]*<\/p>\n<p><a href="\/\?view=human" rel="alternate">View the human-optimized page<\/a><\/p>\n/);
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

test("handler: a self-hosted site defaults to bot, the preview (letter dev) to human, ?view= picks either", async () => {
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
    assert.equal((await get(live, "https://agents.acme.com/?view=human", "*/*")).body, bundle.files[DESIGNED_PAGE]);
    // A page's route on a live site is its Markdown, for a browser too; ?view=human opens it in the human format.
    const about = await get(live, "https://agents.acme.com/docs/about", BROWSER);
    assert.match(about.type, /text\/markdown/);
    assert.equal((await get(live, "https://agents.acme.com/docs/about?view=human", BROWSER)).body, bundle.files[DESIGNED_PAGE]);

    const preview = createAgentSiteHandler({ bundle, preview: true });
    for (const accept of [BROWSER, "*/*", null]) {
      assert.equal((await get(preview, "http://127.0.0.1:4321/", accept)).body, bundle.files[DESIGNED_PAGE], `preview / for ${accept}`);
    }
    assert.equal((await get(preview, "http://127.0.0.1:4321/docs/about", BROWSER)).body, bundle.files[DESIGNED_PAGE]);
    assert.equal((await get(preview, "http://127.0.0.1:4321/?view=bot", BROWSER)).body, bundle.files[PLAIN_PAGE]);

    // Each format links to the other, and each link opens it.
    assert.match(bundle.files[PLAIN_PAGE], /<a href="\/\?view=human" rel="alternate">View the human-optimized page<\/a>/);
    assert.match(bundle.files[DESIGNED_PAGE], /<a href="\/\?view=bot" rel="alternate">View the agent-optimized page<\/a>/);
    assert.equal((await get(live, new URL(VIEW_LINKS.human.href, "https://agents.acme.com/docs/about").href, BROWSER)).body, bundle.files[DESIGNED_PAGE]);
    assert.equal((await get(preview, new URL(VIEW_LINKS.bot.href, "http://127.0.0.1:4321/docs/about").href, BROWSER)).body, bundle.files[PLAIN_PAGE]);
    // Agents never read it: not in a Markdown twin, llms.txt or the passages /ask answers from.
    for (const [file, body] of Object.entries(bundle.files)) {
      if (file === PLAIN_PAGE || file === DESIGNED_PAGE) continue;
      assert.doesNotMatch(body, /view=human|view=bot|View the human-optimized page|View the agent-optimized page/, file);
    }
    const ask = await get(live, "https://agents.acme.com/ask?q=" + encodeURIComponent("When was Acme founded?"), "application/json");
    assert.doesNotMatch(ask.body, /view=|View the/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
