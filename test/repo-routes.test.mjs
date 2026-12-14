import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  compileAgentSite,
  crawlDynamicRoutes,
  extractRepoSources,
  resolveConfig,
  routePatternRegex,
  staticParamPaths,
} from "../dist/index.js";

async function writeTree(root, files) {
  for (const [rel, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), body);
  }
}

const page = (text, extra = "") => `${extra}\nexport default function Page() { return <main><h1>${text}</h1><p>${text} body copy.</p></main>; }`;

test("repo mode keys imported components the same when the repo is reached through a symlink (macOS tmpdir)", async () => {
  // macOS os.tmpdir() is /var/folders/..., a symlink to /private/var/folders/...: the same layout, made on purpose.
  const real = await mkdtemp(path.join(os.tmpdir(), "letter-real-"));
  const linkParent = await mkdtemp(path.join(os.tmpdir(), "letter-link-"));
  const linked = path.join(linkParent, "repo");
  await symlink(real, linked, "dir");
  try {
    await writeTree(real, {
      "tsconfig.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      "src/components/Hero.tsx": `export function Hero() { return <section><h1>Build Agent Sites</h1><p>Fast and grounded.</p></section>; }`,
      "src/app/page.tsx": `import { Hero } from "@/components/Hero";\nexport default function Home() { return <main><Hero /></main>; }`,
      "src/app/about/AboutContent.tsx": `export default function AboutContent() { return <article><h1>About Us</h1><p>We build tools for agents.</p></article>; }`,
      "src/app/about/page.tsx": `import AboutContent from "./AboutContent";\nexport default function Page() { return <AboutContent />; }`,
      "src/lib/site.ts": `export const SITE = { name: "Acme Cloud" };`,
      "src/app/team/page.tsx": `import { SITE } from "@/lib/site";\nexport default function Page() { return <main><h1>Team</h1><p>The people behind {SITE.name}.</p></main>; }`,
    });
    const docs = await extractRepoSources({ rootDir: linked, siteUrl: "https://acme.com", contentDirs: ["src/app"] });
    const home = docs.find((d) => d.route === "/");
    assert.deepEqual(Object.keys(home.sourceHashes).sort(), ["src/app/page.tsx", "src/components/Hero.tsx"]);
    const about = docs.find((d) => d.route === "/about");
    assert.deepEqual(Object.keys(about.sourceHashes).sort(), ["src/app/about/AboutContent.tsx", "src/app/about/page.tsx"]);
    // Imported values are keyed inside the repo too, never as a path that climbs out of the symlinked root.
    const team = docs.find((d) => d.route === "/team");
    assert.match(team.markdown, /The people behind Acme Cloud\./);
    for (const doc of docs) for (const key of Object.keys(doc.sourceHashes)) assert.ok(!key.startsWith("../"), key);
    assert.ok(Object.keys(team.sourceHashes).includes("src/lib/site.ts"), Object.keys(team.sourceHashes).join(","));
  } finally {
    await rm(linkParent, { recursive: true, force: true });
    await rm(real, { recursive: true, force: true });
  }
});

test("repo mode finds app router pages under route groups, nested groups and parallel slots, and records dynamic routes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "letter-routes-"));
  try {
    await writeTree(root, {
      "app/layout.tsx": `const NOINDEX = process.env.X === "1";\nexport const metadata = { title: "Acme", robots: NOINDEX ? { index: false } : { index: true } };\nexport default function L({ children }) { return children; }`,
      "app/(marketing)/(home)/page.tsx": page("Home"),
      "app/(marketing)/start/page.tsx": page("Start here"),
      "app/(marketing)/pricing/page.js": page("Pricing"),
      "app/concepts/page.tsx": page("Concepts"),
      "app/concepts/press/page.tsx": page("Press concept"),
      "app/frames/@gallery/page.tsx": page("Frames gallery"),
      "app/frames/(..)photo/page.tsx": page("Intercepted photo"),
      "app/_private/page.tsx": page("Private folder"),
      "app/(auth)/login/page.tsx": page("Log in"),
      "app/staff/layout.tsx": `export const metadata = { robots: { index: false, follow: false } };\nexport default function L({ children }) { return children; }`,
      "app/staff/tools/page.tsx": page("Staff tools"),
      "app/blog/[slug]/page.tsx": page("Post", `export function generateStaticParams() { return [{ slug: "hello" }, { slug: "launch-week" }]; }`),
      "app/docs/[[...slug]]/page.tsx": page("Docs"),
      "app/score/[domain]/page.tsx": page("Score", `export const metadata = { robots: { index: false } };`),
      "app/api/[id]/page.tsx": page("Api"),
    });
    const dynamicRoutes = [];
    const docs = await extractRepoSources({ rootDir: root, siteUrl: "https://acme.com", contentDirs: ["app"], dynamicRoutes });
    assert.deepEqual(docs.map((d) => d.route).sort(), ["/", "/concepts", "/concepts/press", "/frames", "/pricing", "/start"]);
    assert.deepEqual(dynamicRoutes, [
      { pattern: "/blog/[slug]", sourceRef: "app/blog/[slug]/page.tsx", paths: ["/blog/hello", "/blog/launch-week"] },
      { pattern: "/docs/[[...slug]]", sourceRef: "app/docs/[[...slug]]/page.tsx", paths: [] },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("staticParamPaths reads literal params and gives up on computed ones", () => {
  assert.deepEqual(staticParamPaths(`export async function generateStaticParams() { return [{ slug: ["a", "b"] }, { slug: [] }]; }`, "/docs/[[...slug]]"), ["/docs/a/b", "/docs"]);
  assert.deepEqual(staticParamPaths(`export async function getStaticPaths() { return { paths: [{ params: { id: "1" } }], fallback: false }; }`, "/p/[id]"), ["/p/1"]);
  assert.deepEqual(staticParamPaths(`export function generateStaticParams() { return posts.map((p) => ({ slug: p.slug })); }`, "/blog/[slug]"), []);
  assert.deepEqual(staticParamPaths(`export function generateStaticParams() { return [{ slug: post.slug }]; }`, "/blog/[slug]"), []);
});

test("routePatternRegex matches one segment, catch-all and optional catch-all", () => {
  assert.ok(routePatternRegex("/blog/[slug]").test("/blog/hello"));
  assert.ok(!routePatternRegex("/blog/[slug]").test("/blog/a/b"));
  assert.ok(routePatternRegex("/docs/[...slug]").test("/docs/a/b"));
  assert.ok(!routePatternRegex("/docs/[...slug]").test("/docs"));
  assert.ok(routePatternRegex("/docs/[[...slug]]").test("/docs"));
  assert.ok(routePatternRegex("/docs/[[...slug]]").test("/docs/a/b/"));
});

function liveSite(pages) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname === "/sitemap.xml") {
      const locs = Object.keys(pages).map((p) => `<url><loc>https://acme.com${p}</loc></url>`).join("");
      return new Response(`<?xml version="1.0"?><urlset>${locs}<url><loc>https://acme.com/other</loc></url></urlset>`, { headers: { "content-type": "application/xml" } });
    }
    const body = pages[u.pathname];
    if (!body) return new Response("missing", { status: 404, headers: { "content-type": "text/html" } });
    return new Response(body, { headers: { "content-type": "text/html" } });
  };
  return { fetchImpl, calls };
}

test("crawlDynamicRoutes reads listed paths and matching sitemap URLs, and skips noindex and known routes", async () => {
  const html = (t, head = "") => `<html><head><title>${t}</title>${head}</head><body><main><h1>${t}</h1><p>${t} text.</p></main></body></html>`;
  const { fetchImpl, calls } = liveSite({
    "/blog/hello": html("Hello"),
    "/blog/draft": html("Draft", `<meta name="robots" content="noindex">`),
    "/docs": html("Docs home"),
    "/docs/install/cli": html("Install CLI"),
    "/docs/known": html("Known"),
  });
  const docs = await crawlDynamicRoutes({
    siteUrl: "https://acme.com",
    routes: [
      { pattern: "/blog/[slug]", paths: ["/blog/hello"] },
      { pattern: "/docs/[[...slug]]", paths: [] },
    ],
    skipRoutes: new Set(["/docs/known"]),
    maxPages: 10,
    fetchImpl,
  });
  assert.deepEqual(docs.map((d) => d.route).sort(), ["/blog/hello", "/docs", "/docs/install/cli"]);
  assert.match(docs.find((d) => d.route === "/docs/install/cli").markdown, /Install CLI text\./);
  assert.ok(!calls.some((c) => c.endsWith("/other") || c.endsWith("/docs/known")));
});

test("a repo-mode build reads its dynamic routes from the live site", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "letter-routes-build-"));
  try {
    await writeTree(root, {
      "app/page.tsx": page("Home"),
      "app/blog/[slug]/page.tsx": page("Post"),
    });
    const { fetchImpl } = liveSite({
      "/blog/launch": `<html><head><title>Launch</title></head><body><main><h1>Launch</h1><p>We launched today.</p></main></body></html>`,
    });
    const config = resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["app"] });
    const bundle = await compileAgentSite({ config, rootDir: root, writeToDisk: false, fetchImpl });
    assert.deepEqual(bundle.manifest.pages.map((p) => p.route).sort(), ["/", "/blog/launch"]);
    const offline = await compileAgentSite({ config, rootDir: root, writeToDisk: false, fetchImpl, offline: true });
    assert.deepEqual(offline.manifest.pages.map((p) => p.route).sort(), ["/"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
