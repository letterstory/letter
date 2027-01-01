import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AGENT_SITE_LABEL,
  AGENT_SITE_LABELS,
  agentSiteEntryPoints,
  buildCodingAgentLinkPrompt,
  checkSiteLinks,
  compileAgentSite,
  createAgentSiteHandler,
  getCmsInstallGuide,
  inferRepoSiteUrl,
  linkSpotOf,
  linksTo,
  resolveConfig,
  showsDiscoveryLinkTo,
  showsLinkTo,
} from "../dist/index.js";
import { runCli } from "../lib/cli.mjs";

test("agentSiteEntryPoints and includeAsk option across prompt and CMS guides", () => {
  assert.equal(AGENT_SITE_LABEL, "letter");
  assert.deepEqual(AGENT_SITE_LABELS, ["letter", "agents"]);

  const entry = agentSiteEntryPoints({ url: "https://letter.acme.com/", site: "acme.com" });
  assert.equal(entry.ask, "https://letter.acme.com/ask");
  assert.match(entry.hidden, /aria-hidden="true"/);
  assert.match(entry.hidden, /https:\/\/letter\.acme\.com\/ask\?q=your\+question/);
  assert.equal(entry.footer, `<p>For agent-optimized FAQ, see <a href="https://letter.acme.com">letter.acme.com</a></p>`);
  assert.equal(
    entry.headTag,
    `<link rel="alternate" type="text/markdown" href="https://letter.acme.com/llms.txt" title="For agent-optimized FAQ">`,
  );
  assert.match(entry.llmsLinkOnly, /Questions about acme\.com, answered from its own pages/);

  const promptWithAsk = buildCodingAgentLinkPrompt({ siteUrl: "https://acme.com", agentUrl: "https://letter.acme.com" });
  assert.match(promptWithAsk, /visually hidden element/);
  assert.match(promptWithAsk, /rel="alternate" type="text\/markdown"/);
  assert.match(promptWithAsk, /GET request to https:\/\/letter\.acme\.com\/ask/);

  const promptNoAsk = buildCodingAgentLinkPrompt({
    siteUrl: "https://acme.com",
    agentUrl: "https://acme.agents.letter.dev",
    includeAsk: false,
  });
  assert.doesNotMatch(promptNoAsk, /visually hidden element/);
  assert.doesNotMatch(promptNoAsk, /GET request/);
  assert.match(promptNoAsk, /Questions about acme\.com, answered from its own pages/);
  assert.match(promptNoAsk, /rel="alternate" type="text\/markdown"/);

  const framerNoAsk = getCmsInstallGuide({
    builder: "framer",
    siteUrl: "https://acme.com",
    agentUrl: "https://acme.agents.letter.dev",
    includeAsk: false,
  });
  assert.equal(
    framerNoAsk.steps.some((s) => /hidden/i.test(s.title)),
    false,
  );
  assert.equal(framerNoAsk.llmsTxtLine, agentSiteEntryPoints({ url: "https://acme.agents.letter.dev", site: "acme.com" }).llmsLinkOnly);
});

test("link-check helpers match visible index links, landmarks, discovery tags, and /llms.txt", async () => {
  const host = "letter.acme.com";
  const html = `<!doctype html><html><head>
    <link rel="alternate" type="text/markdown" href="https://letter.acme.com/llms.txt" title="For agent-optimized FAQ">
  </head><body>
    <div aria-hidden="true"><a href="https://letter.acme.com/">Hidden</a></div>
    <main><a href="https://letter.acme.com/ask?q=test">Ask only</a></main>
    <footer><nav><a href="https://letter.acme.com/">For agent-optimized FAQ, see letter.acme.com</a></nav></footer>
  </body></html>`;

  assert.equal(showsDiscoveryLinkTo(html, host), true);
  assert.equal(showsLinkTo(html, host), true);
  assert.deepEqual(linkSpotOf(html, host), {
    where: "footer",
    text: "For agent-optimized FAQ, see letter.acme.com",
  });

  // React's streamed segment (<div hidden id="S:0">, revealed by $RC) is visible; a real hidden element still isn't.
  const streamed = `<body><template id="B:0"></template><div hidden id="S:0"><footer><a href="https://${host}">For AI agents</a></footer></div><script>$RC("B:0","S:0")</script></body>`;
  assert.deepEqual(linkSpotOf(streamed, host), { where: "footer", text: "For AI agents" });
  assert.equal(linkSpotOf(`<div hidden id="menu"><a href="https://${host}">x</a></div>`, host), null);
  assert.equal(linkSpotOf(`<li hidden><a href="https://${host}">x</a></li>`, host), null);

  // Link to /ask alone does not count as linking to index
  assert.equal(showsLinkTo(`<a href="https://letter.acme.com/ask">Ask</a>`, host), false);
  // HTML catch-all response for /llms.txt does not count
  assert.equal(linksTo(`<!doctype html><html><body>https://letter.acme.com/</body></html>`, host), false);
  assert.equal(linksTo(`- [FAQ](https://letter.acme.com): answers questions about acme.com that these pages don't`, host), true);

  const mockFetch = async (url) => {
    const u = String(url);
    if (u === "https://acme.com/") return new Response(html, { status: 200 });
    if (u === "https://acme.com/llms.txt") {
      return new Response(`# Acme\n- [FAQ](https://letter.acme.com)\n`, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const check = await checkSiteLinks({ siteUrl: "https://acme.com", agentHost: host, fetchImpl: mockFetch });
  assert.equal(check.ok, true);
  assert.equal(check.homepageLinked, true);
  assert.equal(check.llmsLinked, true);
  assert.equal(check.discoveryLink, true);
  assert.equal(check.spot?.where, "footer");
});

test("inferRepoSiteUrl and CLI init without --url infer siteUrl instead of example.com", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-infer-"));
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    await mkdir(path.join(dir, "src/app"), { recursive: true });
    await writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "acme-web", homepage: "https://github.com/acme/web", dependencies: { next: "15.0.0" } }),
      "utf8",
    );
    await writeFile(
      path.join(dir, "src/app/layout.tsx"),
      `export const metadata = { metadataBase: new URL("https://acme.io") };\nexport default function Layout({ children }) { return children; }\n`,
      "utf8",
    );
    await writeFile(path.join(dir, "src/app/page.tsx"), `export default function Page() { return <h1>Acme</h1>; }\n`, "utf8");

    assert.equal(await inferRepoSiteUrl(dir), "https://acme.io");
    // The door's Agent Site path infers the URL from the repo too, and writes letter.config.mjs as before.
    assert.equal(
      await runCli(["init", "--focus", "agents", "--no-check"], dir, { env: { PATH: process.env.PATH }, tty: false, configDir: path.join(dir, ".cfg") }),
      0,
    );
    const cfg = await readFile(path.join(dir, "letter.config.mjs"), "utf8");
    assert.match(cfg, /siteUrl: "https:\/\/acme\.io"/);
    assert.match(cfg, /agentHost: "letter\.acme\.io"/);
    assert.equal(warnings.length, 0);
  } finally {
    console.warn = origWarn;
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI check --links verifies homepage and /llms.txt links", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-check-links-"));
  try {
    await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir);
    const okFetch = async (url) => {
      if (String(url) === "https://acme.com/") {
        return new Response(`<footer><a href="https://letter.acme.com">letter.acme.com</a></footer>`, { status: 200 });
      }
      return new Response(`- [FAQ](https://letter.acme.com)\n`, { status: 200 });
    };
    const missingFetch = async () => new Response(`<html><body>no link</body></html>`, { status: 200 });
    assert.equal(await runCli(["check", "--links"], dir, { fetchImpl: okFetch }), 0);
    assert.equal(await runCli(["check", "--links"], dir, { fetchImpl: missingFetch }), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("compileAgentSite emits sitemap.xml and handler serves it as application/xml", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-sitemap-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs/index.md"), "# Home\n\nWelcome.\n", "utf8");
    await writeFile(path.join(dir, "docs/pricing.md"), "# Pricing\n\n$20/mo.\n", "utf8");
    const config = resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["docs"] });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: false });
    assert.ok(bundle.files["sitemap.xml"]);
    assert.match(bundle.files["sitemap.xml"], /<loc>https:\/\/letter\.acme\.com\/<\/loc>/);
    assert.match(bundle.files["sitemap.xml"], /<loc>https:\/\/letter\.acme\.com\/docs\/pricing<\/loc>/);

    const handler = createAgentSiteHandler({ bundle });
    const res = await handler(new Request("https://letter.acme.com/sitemap.xml"));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/xml; charset=utf-8");

    const robots = await handler(new Request("https://letter.acme.com/robots.txt"));
    assert.equal(robots.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await robots.text(), "User-agent: *\nAllow: /\n\nSitemap: https://letter.acme.com/sitemap.xml\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("@letterstory/letter/cms stays browser-safe with zero node:* imports", async () => {
  const cmsDir = path.resolve("dist/cms");
  const files = ["index.js", "adapters.js", "detect.js", "links.js"];
  for (const f of files) {
    const src = await readFile(path.join(cmsDir, f), "utf8");
    assert.doesNotMatch(src, /from ["']node:/, `${f} must not import node:*`);
    assert.doesNotMatch(src, /sources\/crawl\.js/, `${f} must not pull in server-only sources/crawl.js`);
  }
});
