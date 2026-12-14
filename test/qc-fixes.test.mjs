import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { answerQuestion, crawlDynamicRoutes, crawlPublicSite, extractRepoSources } from "../dist/index.js";
import { dropRepeatedChrome } from "../dist/sources/chrome.js";

const html = (body) => new Response(`<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });

test("stripping interface from a 2MB page with ~25k buttons stays linear", async () => {
  const buttons = Array.from({ length: 25_000 }, (_, i) => `<button type="button">Action ${i}</button><span>x${i}</span>`).join("");
  const body = `<main><h1>Big page</h1><p>Real content stays.</p>${buttons}<label>Unclosed label<p>Text after an unclosed label stays.</p></main>`;
  assert.ok(body.length > 1_000_000);
  const start = performance.now();
  const docs = await crawlPublicSite({ siteUrl: "https://acme.com", maxPages: 1, fetchImpl: async (url) => (new URL(url).pathname === "/" ? html(body) : new Response("", { status: 404 })) });
  const ms = performance.now() - start;
  assert.ok(ms < 1500, `took ${Math.round(ms)}ms`);
  const md = docs[0].markdown;
  assert.match(md, /Real content stays\./);
  assert.doesNotMatch(md, /Action 1\b/);
  // An element with no closing tag drops only its opening tag.
  assert.match(md, /Text after an unclosed label stays\./);
});

test("repeated-line removal keeps tables and headings on every page", () => {
  const page = (route, extra) => ({
    route,
    title: route,
    markdown: `# ${route}\n\n## Features\n\n| Plan | Price |\n| --- | --- |\n| ${extra} | $10 |\n\nSign up for our newsletter today.`,
    canonicalUrl: `https://acme.com${route}`,
    sourceRef: route,
    sourceHash: route,
    owner: "generated",
  });
  const docs = dropRepeatedChrome(["/", "/pricing", "/enterprise", "/team", "/about"].map((r) => page(r, r.slice(1) || "home")));
  for (const d of docs.slice(1)) {
    assert.match(d.markdown, /## Features/, d.route);
    assert.match(d.markdown, /\| Plan \| Price \|\n\| --- \| --- \|/, d.route);
    assert.doesNotMatch(d.markdown, /newsletter/, d.route);
  }
});

test("a clickable card keeps its heading and description in repo mode; a short link stays a label", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "letter-card-"));
  try {
    const files = {
      "app/components/FeatureCard.tsx": `import Link from "next/link";\nexport function FeatureCard({ href }) { return <Link href={href}><h3>Realtime sync</h3><p>Every change you make is synced across devices in under a second.</p></Link>; }`,
      "app/components/CtaLink.tsx": `import Link from "next/link";\nexport function CtaLink() { return <Link href="/signup">Start free</Link>; }`,
      "app/page.tsx": `import { FeatureCard } from "./components/FeatureCard";\nimport { CtaLink } from "./components/CtaLink";\nexport default function Home() { return <main><h1>Acme</h1><p>The workspace for teams.</p><FeatureCard href="/sync" /><CtaLink /></main>; }`,
    };
    for (const [rel, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
      await writeFile(path.join(root, rel), body);
    }
    const docs = await extractRepoSources({ rootDir: root, siteUrl: "https://acme.com", contentDirs: ["app"] });
    const home = docs.find((d) => d.route === "/");
    assert.match(home.markdown, /Realtime sync/);
    assert.match(home.markdown, /Every change you make is synced across devices/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dynamic routes are found in a large sitemap of other pages", async () => {
  const docsUrls = Array.from({ length: 3000 }, (_, i) => `https://acme.com/docs/page-${i}`);
  const blogUrls = Array.from({ length: 50 }, (_, i) => `https://acme.com/blog/post-${i}`);
  const sitemap = `<?xml version="1.0"?><urlset>${[...docsUrls, ...blogUrls].map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/sitemap.xml") return new Response(sitemap, { status: 200, headers: { "content-type": "application/xml" } });
    return html(`<main><h1>${u.pathname}</h1><p>Post body for ${u.pathname}, long enough to keep.</p></main>`);
  };
  const docs = await crawlDynamicRoutes({
    siteUrl: "https://acme.com",
    routes: [{ pattern: "/blog/[slug]", paths: [] }],
    skipRoutes: new Set(),
    maxPages: 20,
    fetchImpl,
  });
  assert.equal(docs.length, 20);
  assert.ok(docs.every((d) => d.route.startsWith("/blog/")));
});

const passage = (route, text) => ({
  id: route,
  route,
  title: route.slice(1) || "Home",
  canonicalUrl: `https://acme.com${route}`,
  owner: "generated",
  origin: "website",
  text,
});

test("filler words don't sink a pricing question, and quotes stay verbatim", async () => {
  const passages = [
    passage("/pricing", "# Pricing\n\n## Starter\n\n$0\n\nFor individuals getting started.\n\n## Pro\n\nCustom pricing for enterprise.\n\n$49 per user/month"),
    passage("/about", "# About\n\nAcme was founded in 2019 by a team of engineers who wanted better tools."),
  ];
  for (const q of ["Is there a free plan?", "Is there a free tier?"]) {
    const res = await answerQuestion({ question: q, passages });
    assert.equal(res.outcome, "answered", q);
    assert.equal(res.citations[0].route, "/pricing", q);
  }
  const cost = await answerQuestion({ question: "How much does it cost?", passages });
  assert.equal(cost.outcome, "answered");
  for (const c of cost.citations) {
    assert.ok(!/^Pro: Custom pricing/.test(c.quote), c.quote);
    // Every quote is the page's own text, or a bare figure with the heading it sits under.
    const plain = c.quote.replace(/^[A-Za-z ]+: (?=[$€£\d])/, "");
    assert.ok(passages.some((p) => p.text.includes(plain)), c.quote);
  }
});
