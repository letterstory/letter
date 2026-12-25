import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { crawlPublicSite, extractRepoSources } from "../dist/index.js";
import { CASES, compileFixture, runEval } from "./ask-eval-harness.mjs";

// Real questions over three saved sites (test/fixtures/ask). Before the chrome and relevance fixes,
// 3 of 10 cited the right page with a quote that answers; the bar keeps it from sliding back.
test("ask eval: real questions over saved sites cite the page that answers, or say not covered", async () => {
  const rows = await runEval();
  const misses = rows.filter((r) => !r.hit).map((r) => `${r.site}: ${r.q} -> ${r.result.citations[0]?.route ?? "not covered"}: ${r.result.citations[0]?.quote ?? ""}`);
  assert.ok(rows.length === CASES.length && rows.length >= 10);
  assert.ok(misses.length <= 1, `hit rate ${rows.length - misses.length}/${rows.length}; misses:\n${misses.join("\n")}`);
});

test("crawl: navigation, buttons, forms, tab strips and link bars stay out of page Markdown", async () => {
  const bundle = await compileFixture("letter.dev", "Letter");
  const home = bundle.files["pages/index.md"];
  const pricing = bundle.files["pages/pricing.md"];
  // A mock app's tab strip and question cards, the hero's two calls to action, the footer's link bar.
  assert.doesNotMatch(home, /Incoming questions|Unanswered \(0\)|31m ago/);
  assert.doesNotMatch(pricing, /^Install via agent Book a demo/m);
  assert.doesNotMatch(pricing, /Start on Basic|Talk to us/);
  // Content stays: plan names under card headers, prices, the FAQ and its answers, code as a code block.
  assert.match(pricing, /^### Basic$/m);
  assert.match(pricing, /^\$100 \/ month$/m);
  assert.match(pricing, /^What is a token\?$/m);
  assert.match(home, /```\nGET https:\/\/letter\.acme\.com\/ask/);
});

test("crawl: a cookie banner, a dialog and a site header are dropped; a card header with its heading stays", async () => {
  const page = `<!doctype html><html><head><title>Acme</title></head><body>
    <header><a href="/">Acme</a><nav><a href="/pricing">Pricing</a><a href="/docs">Docs</a></nav></header>
    <div class="cookie-banner"><p>We use cookies to improve your experience.</p><button>Accept</button></div>
    <main><h1>Acme</h1><p>Acme ships invoices in one click.</p>
      <article><header><h3>Team</h3></header><p>$20 per seat a month.</p><a href="/signup">Start free</a></article>
      <div role="dialog" aria-modal="true"><p>Enter your work email.</p><label>Work email<input></label></div>
      <p><a href="/a">Read the guide</a> <a href="/b">See pricing</a></p>
      <p>Read <a href="/docs">the docs</a> for setup.</p>
    </main><footer><p>© Acme</p></footer></body></html>`;
  const fetchImpl = async (url) =>
    String(url).endsWith("/") ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  const [doc] = await crawlPublicSite({ siteUrl: "https://acme.example", maxPages: 1, fetchImpl });
  assert.doesNotMatch(doc.markdown, /cookies|Accept|work email|Pricing|Docs\b|Start free|Read the guide|©/);
  assert.match(doc.markdown, /### Team\n\n\$20 per seat a month\./);
  assert.match(doc.markdown, /Read the docs for setup\./);
});

test("crawl: a code block keeps its indentation", async () => {
  const page = `<!doctype html><html><head><title>Quickstart</title></head><body><main><h1>Quickstart</h1>
    <p>Call the client:</p>
    <pre><code class="language-python">def handler(event):\n    if event.ok:\n        return 1\n    return 0</code></pre>
    <p>Or build it:</p>
    <pre><code>build:\n\tnpm run build</code></pre>
    </main></body></html>`;
  const fetchImpl = async (url) =>
    String(url).endsWith("/") ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  const [doc] = await crawlPublicSite({ siteUrl: "https://acme.example", maxPages: 1, fetchImpl });
  assert.match(doc.markdown, /```\ndef handler\(event\):\n    if event\.ok:\n        return 1\n    return 0\n```/);
  assert.match(doc.markdown, /```\nbuild:\n\tnpm run build\n```/);
});

test("repo: a code block in a page component keeps its indentation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "letter-pre-"));
  try {
    await mkdir(path.join(root, "src/app/quickstart"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ dependencies: { next: "15.0.0" } }));
    await writeFile(
      path.join(root, "src/app/quickstart/page.tsx"),
      `export default function Page({ host }: { host: string }) {\n  return (<main><h1>Quickstart</h1>\n    <p>Call   the client:</p>\n` +
        `    <pre>{\`def handler(event):\n    if event.ok:\n        return 1\n    return 0\`}</pre>\n    <pre>{"env:\\n"}HOST: {host}{"\\n  PORT: 80"}</pre>\n` +
        `    <pre className="shell"><code>{\`jobs:\n  test:\n    run: npm test\`}</code></pre>\n    <pre><code>a  <b>=</b>  1</code></pre>\n` +
        `    {host && <pre><code>{\`if x:\n    y()\`}</code></pre>}\n    <p>Then deploy it.</p>\n  </main>);\n}\n`,
    );
    const docs = await extractRepoSources({ rootDir: root, siteUrl: "https://acme.example", contentDirs: ["src/app"] });
    const page = docs.find((d) => d.route === "/quickstart");
    assert.ok(page, `routes: ${docs.map((d) => d.route).join(" ")}`);
    assert.match(page.markdown, /```\ndef handler\(event\):\n    if event\.ok:\n        return 1\n    return 0\n```/);
    // <pre><code>, text written straight in it, and a sample inside a condition.
    assert.match(page.markdown, /```\njobs:\n  test:\n    run: npm test\n```/);
    assert.match(page.markdown, /```\na  =  1\n```/);
    assert.match(page.markdown, /```\nif x:\n    y\(\)\n```/);
    // `host` is only known at runtime: its line goes, the ones around it keep their place.
    assert.match(page.markdown, /```\nenv:\n(?:\s*\n)?  PORT: 80\n```/);
    assert.doesNotMatch(page.markdown, /[\u0000-\u0008\u000e-\u001f]|HOST/);
    assert.match(page.markdown, /^Call the client:$/m);
    assert.match(page.markdown, /^Then deploy it\.$/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repo: constants fill the text they belong in, runtime values drop their sentence, a named import renders alone", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "letter-chrome-"));
  try {
    const write = async (rel, body) => {
      await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
      await writeFile(path.join(root, rel), body);
    };
    await write("package.json", JSON.stringify({ dependencies: { next: "15.0.0" } }));
    await write("src/lib/site.ts", `export const SITE = { name: "Acme", plan: { team: "Team" } };\nexport const SUPPORT = "help@acme.example";\n`);
    await write(
      "src/app/_shared/page.tsx",
      `export function Nav() {\n  return (<header><a href="/">Acme</a><nav><a href="/pricing">Pricing</a></nav></header>);\n}\n` +
        `export function Footer() {\n  return (<footer><p>© Acme</p></footer>);\n}\n` +
        `export default function Home() {\n  return (<main><h1>Home page only</h1></main>);\n}\n`,
    );
    await write(
      "src/components/Cta.tsx",
      `export function Cta({ children }: { children: React.ReactNode }) {\n  return (<a className="cta" href="/signup">{children}</a>);\n}\n`,
    );
    await write(
      "src/app/pricing/page.tsx",
      `import { Nav, Footer } from "../_shared/page";\nimport { Cta } from "@/components/Cta";\nimport { SITE, SUPPORT } from "@/lib/site";\n` +
        `const NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex" };\n` +
        `export const metadata = { title: "Pricing" };\n` +
        `export default function Page({ agent, seats }: { agent: string; seats: number }) {\n  return (<>\n    <Nav />\n    <main>\n` +
        `      <h1>{SITE.name} pricing</h1>\n      <p>The {SITE.plan.team} plan is $20 a seat. Write to {SUPPORT} for invoices.</p>\n` +
        `      <p>Paste it into {NAMES[agent]}. It opens a pull request.</p>\n` +
        `      <p>You picked {seats} seats. Billing is monthly.</p>\n` +
        `      <p><Cta>Start free</Cta> <Cta>Book a demo</Cta></p>\n` +
        `      <button type="button">Copy</button>\n    </main>\n    <Footer />\n  </>);\n}\n`,
    );
    const docs = await extractRepoSources({ rootDir: root, siteUrl: "https://acme.example", contentDirs: ["src/app"] });
    const pricing = docs.find((d) => d.route === "/pricing");
    assert.ok(pricing, `routes: ${docs.map((d) => d.route).join(" ")}`);
    assert.match(pricing.markdown, /^# Acme pricing$/m);
    assert.match(pricing.markdown, /The Team plan is \$20 a seat\. Write to help@acme\.example for invoices\./);
    assert.match(pricing.markdown, /Paste it into Claude Code\. It opens a pull request\./);
    // `seats` is only known at runtime: its sentence goes, the next one stays.
    assert.match(pricing.markdown, /^Billing is monthly\.$/m);
    assert.doesNotMatch(pricing.markdown, /You picked|Home page only|Pricing\]|©|Start free|Copy/);
    assert.ok(pricing.sourceHashes["src/lib/site.ts"], "a page that reads a constant changes when its module does");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dropRepeatedChrome keeps a line every page repeats once, on the homepage", async () => {
  const { dropRepeatedChrome } = await import("../dist/sources/chrome.js");
  const doc = (route, body) => ({ route, title: route, markdown: body, canonicalUrl: `https://a.example${route}`, sourceRef: route, sourceHash: "x", owner: "generated" });
  const footer = "Acme builds invoices for small teams, in one click.";
  const docs = dropRepeatedChrome([
    doc("/pricing", `# Pricing\n\n$20 a seat.\n\n${footer}`),
    doc("/", `# Acme\n\nHome.\n\n${footer}`),
    doc("/about", `# About\n\nWe are five people.\n\n${footer}`),
    doc("/docs", `# Docs\n\nInstall it.\n\n${footer}\n\n\`\`\`\n${footer}\n\`\`\``),
  ]);
  const by = Object.fromEntries(docs.map((d) => [d.route, d.markdown]));
  assert.match(by["/"], new RegExp(footer));
  assert.doesNotMatch(by["/pricing"], new RegExp(footer));
  assert.equal(by["/about"], "# About\n\nWe are five people.");
  assert.match(by["/docs"], /```\nAcme builds/); // code is left alone
});
