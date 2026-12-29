import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  answerQuestion,
  compileAgentSite,
  crawlPublicSite,
  createAgentSiteHandler,
  createClickHouseEventStore,
  createJsonlEventStore,
  resolveConfig,
  sha256,
} from "../dist/index.js";
import { createNextAgentSiteProxy } from "../dist/adapters/next.js";
import { createNodeServer } from "../dist/adapters/node.js";
import { createWorkerAgentSiteProxy } from "../dist/adapters/worker.js";

test("compiles repo sources, detects stale curated overrides, and serves all protocols", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-agent-site-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await mkdir(path.join(dir, "agent-site"), { recursive: true });

    const pricingV1 = "# Pricing\n\nStarter is free up to 10,000 dynamic requests per month.\n";
    await writeFile(path.join(dir, "docs", "pricing.md"), pricingV1, "utf8");
    await writeFile(
      path.join(dir, "docs", "index.md"),
      "# Acme\n\nAcme builds developer infrastructure for agents.\n",
      "utf8",
    );

    const pricingHash = sha256(pricingV1);
    await writeFile(
      path.join(dir, "agent-site", "pricing.md"),
      `---\nroute: /docs/pricing\ntitle: Pricing (Curated)\nbased_on_hashes:\n  docs/pricing.md: ${pricingHash}\n---\n# Pricing\n\nFree up to 10,000 requests/mo, then BYOK.\n`,
      "utf8",
    );

    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
      actions: [
        {
          name: "book_demo",
          description: "Request a demo",
          inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
        },
      ],
    });
    assert.equal(config.agentHost, "letter.acme.com");

    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: true });
    assert.equal(bundle.drift.ok, true);
    assert.equal(bundle.manifest.discovery.length, 8);
    assert.ok(bundle.manifest.discovery.includes("sitemap.xml"));

    const store = createJsonlEventStore();
    const handler = createAgentSiteHandler({
      bundle,
      eventStore: store,
      actionHandlers: {
        book_demo: async (args) => ({ scheduled: true, email: args.email }),
      },
    });

    // 1. Discovery file
    const llmsRes = await handler(new Request("https://letter.acme.com/llms.txt"));
    assert.equal(llmsRes.status, 200);
    assert.equal(llmsRes.headers.get("x-letter-served"), "1");
    assert.match(await llmsRes.text(), /letter\.acme\.com\/ask/);

    // 2. Markdown twin + canonical link
    const mdRes = await handler(new Request("https://letter.acme.com/docs/pricing.md"));
    assert.equal(mdRes.status, 200);
    assert.equal(mdRes.headers.get("x-letter-representation"), "markdown");
    assert.equal(mdRes.headers.get("link"), '<https://acme.com/docs/pricing>; rel="canonical"');
    assert.match(await mdRes.text(), /BYOK/);

    // 3. Content negotiation
    const negRes = await handler(
      new Request("https://letter.acme.com/docs/pricing", { headers: { accept: "text/markdown" } }),
    );
    assert.equal(negRes.status, 200);
    assert.equal(negRes.headers.get("x-letter-representation"), "markdown");

    // 4. Grounded /ask (POST NLWeb + not_in_sources refusal)
    const askRes = await handler(
      new Request("https://letter.acme.com/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: { text: "How much does pricing cost?" } }),
      }),
    );
    const askJson = await askRes.json();
    assert.equal(askJson._meta.outcome, "answered");
    assert.equal(askJson._meta.answer_from, "curated");

    const missRes = await handler(new Request("https://letter.acme.com/ask?q=quantum+teleportation"));
    assert.match(await missRes.text(), /Not covered in published site sources/);

    // 5. MCP tools/list & custom action
    const mcpList = await handler(
      new Request("https://letter.acme.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    const listJson = await mcpList.json();
    assert.deepEqual(
      listJson.result.tools.map((t) => t.name),
      ["ask", "send_feedback", "book_demo"],
    );

    const mcpCall = await handler(
      new Request("https://letter.acme.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "book_demo", arguments: { email: "dev@acme.com" } },
        }),
      }),
    );
    const callJson = await mcpCall.json();
    assert.match(callJson.result.content[0].text, /dev@acme\.com/);

    // 6. Anti-drift: edit source file -> override must be flagged stale
    await writeFile(path.join(dir, "docs", "pricing.md"), "# Pricing\n\nNow $29/mo flat.\n", "utf8");
    const afterEdit = await compileAgentSite({ config, rootDir: dir, writeToDisk: false });
    assert.equal(afterEdit.drift.ok, false);
    assert.equal(afterEdit.drift.staleOverrides.length, 1);
    assert.equal(afterEdit.drift.staleOverrides[0].sourceRef, "docs/pricing.md");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Next.js proxy forwards agent paths, bypasses private prefixes, and fails open", async () => {
  const seen = [];
  const proxy = createNextAgentSiteProxy({
    agentOrigin: "https://letter.acme.com",
    fetchImpl: async (url) => {
      seen.push(String(url));
      if (String(url).includes("boom")) throw new Error("network down");
      return new Response("# Hello", { status: 200, headers: { "content-type": "text/markdown" } });
    },
  });

  // Private prefix bypassed
  assert.equal(await proxy(new Request("https://acme.com/api/secret")), null);
  assert.equal(await proxy(new Request("https://acme.com/dashboard/settings")), null);
  // ACME HTTP-01 TLS renewal challenge bypassed even with text/markdown Accept header
  assert.equal(
    await proxy(
      new Request("https://acme.com/.well-known/acme-challenge/token123", {
        headers: { accept: "text/markdown" },
      }),
    ),
    null,
  );
  // Normal HTML request bypassed
  assert.equal(await proxy(new Request("https://acme.com/pricing", { headers: { accept: "text/html" } })), null);

  // Discovery + Markdown negotiated proxied
  const llms = await proxy(new Request("https://acme.com/llms.txt"));
  assert.equal(llms?.status, 200);
  assert.equal(llms?.headers.get("x-letter-served"), "1");

  const neg = await proxy(new Request("https://acme.com/pricing", { headers: { accept: "text/markdown" } }));
  assert.equal(neg?.status, 200);

  // Fails open on upstream failure
  assert.equal(await proxy(new Request("https://acme.com/boom.md")), null);
  assert.equal(seen.length, 3);
});

test("Cloudflare Worker proxy delegates agent paths and falls through to origin Worker", async () => {
  const proxy = createWorkerAgentSiteProxy({
    agentOrigin: "https://letter.blood-lang.example",
    fetchImpl: async (url) =>
      new Response(`proxied:${url}`, { status: 200, headers: { "content-type": "text/markdown" } }),
  });

  const llms = await proxy(new Request("https://blood-lang.example/llms.txt"));
  assert.equal(llms?.status, 200);
  assert.equal(llms?.headers.get("x-letter-served"), "1");
  assert.equal(await llms?.text(), "proxied:https://letter.blood-lang.example/llms.txt");

  assert.equal(await proxy(new Request("https://blood-lang.example/", { headers: { accept: "text/html" } })), null);
  assert.equal(await proxy(new Request("https://blood-lang.example/api/stars")), null);
});

test("ClickHouse / ObsessionDB EventStore posts JSONEachRow with Bearer auth", async () => {
  const calls = [];
  const store = createClickHouseEventStore({
    url: "https://db.obsessiondb.example",
    token: "secret-tok",
    database: "letter",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers, body: String(init?.body) });
      return new Response("", { status: 200 });
    },
  });

  await store.recordRead({
    host: "letter.acme.com",
    path: "/llms.txt",
    status: 200,
    userAgent: "ClaudeBot/1.0",
    representation: "discovery",
    latencyMs: 12,
    timestamp: "2026-12-10T15:00:00Z",
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /INSERT%20INTO%20letter\.agent_site_reads%20FORMAT%20JSONEachRow/);
  assert.equal(calls[0].headers["authorization"], "Bearer secret-tok");
  assert.equal(JSON.parse(calls[0].body.trim()).host, "letter.acme.com");
});

test("review regressions: crawl SSRF redirect, empty crawl error, MCP 202, Next POST/gzip, Node 413, grounded ask", async () => {
  // 1. Crawl blocks redirect to private IP and throws on failed start URL
  await assert.rejects(
    crawlPublicSite({
      siteUrl: "https://acme.com",
      maxPages: 5,
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } }),
    }),
    /Failed to crawl https:\/\/acme\.com: Refusing to follow redirect to non-public URL/,
  );

  await assert.rejects(
    crawlPublicSite({
      siteUrl: "https://acme.com",
      maxPages: 5,
      fetchImpl: async () => new Response("error", { status: 503, statusText: "Service Unavailable" }),
    }),
    /Failed to crawl https:\/\/acme\.com: HTTP 503/,
  );

  // 2. Next.js proxy forwards POST body, Streamable HTTP MCP headers, x-forwarded-host, and strips encoding headers
  let capturedBody = "";
  let capturedHeaders = new Headers();
  const proxy = createNextAgentSiteProxy({
    agentOrigin: "https://letter.acme.com",
    fetchImpl: async (_url, init) => {
      capturedBody = Buffer.from(init?.body ?? new ArrayBuffer(0)).toString("utf8");
      capturedHeaders = new Headers(init?.headers);
      if (capturedBody.includes("bad-request")) {
        return new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}', {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response('{"ok":true}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": "999",
        },
      });
    },
  });
  const proxiedPost = await proxy(
    new Request("https://acme.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "mcp-session-id": "sess-123",
        "mcp-protocol-version": "2025-03-26",
        "last-event-id": "evt-9",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    }),
  );
  assert.equal(proxiedPost?.status, 200);
  assert.match(capturedBody, /"initialize"/);
  assert.equal(capturedHeaders.get("mcp-session-id"), "sess-123");
  assert.equal(capturedHeaders.get("mcp-protocol-version"), "2025-03-26");
  assert.equal(capturedHeaders.get("last-event-id"), "evt-9");
  assert.equal(capturedHeaders.get("x-forwarded-host"), "acme.com");
  assert.equal(proxiedPost?.headers.get("content-encoding"), null);
  assert.equal(proxiedPost?.headers.get("content-length"), null);

  const proxiedBadReq = await proxy(
    new Request("https://acme.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bad: "bad-request" }),
    }),
  );
  assert.equal(proxiedBadReq?.status, 400);

  // 3. Grounded /ask rejects single-keyword unrelated overlap and ungrounded synthesizer numbers
  const passages = [
    {
      route: "/docs/pricing",
      title: "Pricing",
      canonicalUrl: "https://acme.com/docs/pricing",
      text: "Acme free tier includes 10,000 requests per month.",
      owner: "generated",
    },
  ];
  const unrelated = await answerQuestion({
    question: "Does Acme support HIPAA compliance certification?",
    passages,
  });
  assert.equal(unrelated.outcome, "not_in_sources");

  const hallucinated = await answerQuestion({
    question: "What does the Acme free tier include?",
    passages,
    synthesizer: async () => "Acme costs $999 per month and includes 500 seats.",
  });
  assert.equal(hallucinated.outcome, "answered");
  assert.match(hallucinated.answer, /10,000 requests per month/);
  assert.doesNotMatch(hallucinated.answer, /\$999/);

  // 4. MCP notifications/initialized returns 202 empty body & Node server rejects oversized POST with 413
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-node-limit-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "pricing.md"), "# Pricing\n\nFree up to 10,000 requests.\n", "utf8");
    const config = resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo" });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: false });
    const handler = createAgentSiteHandler({ bundle });

    const notifRes = await handler(
      new Request("https://letter.acme.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
    );
    assert.equal(notifRes.status, 202);
    assert.equal(await notifRes.text(), "");

    const server = createNodeServer({ bundle, maxBodyBytes: 32 });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    try {
      const tooBig = await fetch(`http://127.0.0.1:${addr.port}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "x".repeat(128),
      });
      assert.equal(tooBig.status, 413);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("crawl decodes hex/numeric HTML entities and JSX paragraphs starting with # do not hijack page H1", async () => {
  const { crawlPublicSite, extractNextJsxPage } = await import("../dist/index.js");

  // 1. Hex & decimal HTML entities in crawled title and body (no double-decoding, no false H1 from &#35;)
  const docs = await crawlPublicSite({
    siteUrl: "https://example.com",
    maxPages: 1,
    fetchImpl: async () =>
      new Response(
        `<!doctype html><html><head><title>Acme&#x27;s &quot;Docs&quot;</title></head><body><main><p>&#35; not a heading</p><p>There&#x27;s a catch: it&#39;s free &amp; open, literal &amp;quot; stays.</p></main></body></html>`,
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  assert.equal(docs.length, 1);
  assert.equal(docs[0].title, `Acme's "Docs"`);
  assert.match(docs[0].markdown, /^# Acme's "Docs"\n/);
  assert.match(docs[0].markdown, /\\# not a heading/);
  assert.match(docs[0].markdown, /There's a catch: it's free & open, literal &quot; stays\./);
  assert.doesNotMatch(docs[0].markdown, /&#x27;|&#39;/);

  // 2. JSX <p># comment</p> does not become H1 title
  const jsxPage = extractNextJsxPage(`
    export default function Page() {
      return (
        <main>
          <p># add Supabase URL + keys</p>
          <h1>Track AI Visibility</h1>
        </main>
      );
    }
  `);
  assert.match(jsxPage.markdown, /\\# add Supabase URL \+ keys/);
  assert.match(jsxPage.markdown, /^# Track AI Visibility$/m);
});

test("crawl treats a page's .md alternate and /index as the same page", async () => {
  const { crawlPublicSite } = await import("../dist/index.js");
  const html = (body) =>
    new Response(`<!doctype html><html><head><title>Docs</title></head><body><main>${body}</main></body></html>`, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  const fetched = [];
  const docs = await crawlPublicSite({
    siteUrl: "https://example.com",
    maxPages: 10,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname === "/sitemap.xml") return new Response("Not Found", { status: 404 });
      fetched.push(pathname);
      return html(`<p>Page</p><a href="/cli">CLI</a><a href="/cli.md">CLI md</a><a href="/index.md">Home md</a><a href="/index">Home</a>`);
    },
  });
  assert.deepEqual(docs.map((d) => d.route).sort(), ["/", "/cli"]);
  assert.deepEqual(fetched.sort(), ["/", "/cli"]);
});

test("visitorKey embeds Letter visitor script in compiled index.html and validates inputs", async () => {
  const { buildVisitorScriptTag } = await import("../dist/index.js");
  const key = "lv_pub_0123456789abcdef01234567";
  const tag = buildVisitorScriptTag(key);
  assert.match(tag, /https:\/\/lettervisit\.com\/v\.js\?k=lv_pub_0123456789abcdef01234567/);
  assert.match(tag, /setAttribute\("data-key","lv_pub_0123456789abcdef01234567"\)/);
  assert.throws(() => buildVisitorScriptTag("bad<script>"), /Invalid Letter visitor key/);
  assert.throws(
    () => resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", visitorKey: "bad key!" }),
    /invalid visitorKey/,
  );
  assert.throws(
    () => buildVisitorScriptTag("ltr_secret_api_key_1234567890"),
    (err) => /Invalid Letter visitor key/.test(err.message) && !err.message.includes("ltr_secret_api_key_1234567890"),
  );
  assert.throws(
    () => resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", visitorKey: "sk_live_secret_token_1234567890" }),
    (err) => /invalid visitorKey/.test(err.message) && !err.message.includes("sk_live_secret_token_1234567890"),
  );
  assert.match(buildVisitorScriptTag("lp_live_0123456789abcdef"), /k=lp_live_0123456789abcdef/);

  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-visitor-script-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nHello.\n", "utf8");

    const withoutKey = await compileAgentSite({
      config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["docs"] }),
      rootDir: dir,
      writeToDisk: false,
    });
    assert.doesNotMatch(withoutKey.files["preview.html"], /lettervisit\.com\/v\.js/);

    const withKey = await compileAgentSite({
      config: resolveConfig({
        name: "Acme",
        siteUrl: "https://acme.com",
        source: "repo",
        contentDirs: ["docs"],
        visitorKey: key,
      }),
      rootDir: dir,
      writeToDisk: false,
    });
    assert.doesNotMatch(withKey.files["index.html"], /<script/);
    assert.match(withKey.files["preview.html"], /<head>[\s\S]*https:\/\/lettervisit\.com\/v\.js\?k=lv_pub_0123456789abcdef01234567[\s\S]*<\/head>/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("repo mode resolves imported local components and skips noindex and private routes", async () => {
  const { extractRepoSources } = await import("../dist/index.js");
  const tmp = await mkdtemp(path.join(os.tmpdir(), "letter-repo-components-"));
  await mkdir(path.join(tmp, "src", "app", "about"), { recursive: true });
  await mkdir(path.join(tmp, "src", "app", "templates"), { recursive: true });
  await mkdir(path.join(tmp, "src", "app", "admin"), { recursive: true });
  await mkdir(path.join(tmp, "src", "components"), { recursive: true });

  await writeFile(
    path.join(tmp, "src", "components", "Hero.tsx"),
    `export function Hero() { return <section><h1>Build Agent Sites</h1><p>Fast and grounded.</p></section>; }`,
  );
  await writeFile(
    path.join(tmp, "src", "app", "page.tsx"),
    `import { Hero } from "@/components/Hero";\nexport default function Home() { return <main><Hero /></main>; }`,
  );
  await writeFile(
    path.join(tmp, "src", "app", "about", "AboutContent.tsx"),
    `export default function AboutContent() { return <article><h1>About Us</h1><p>We build tools for agents.</p></article>; }`,
  );
  await writeFile(
    path.join(tmp, "src", "app", "about", "page.tsx"),
    `import AboutContent from "./AboutContent";\nconst DESC = "Company overview.";\nexport const metadata = { title: "About", description: DESC };\nexport default function Page() { return <AboutContent />; }`,
  );
  await writeFile(
    path.join(tmp, "src", "app", "templates", "page.tsx"),
    `export const metadata = { title: "Templates", robots: { index: false, follow: false } };\nexport default function Templates() { return <main><h1>Staff Only</h1></main>; }`,
  );
  await writeFile(
    path.join(tmp, "src", "app", "admin", "page.tsx"),
    `export default function Admin() { return <main><h1>Admin Panel</h1></main>; }`,
  );

  const docs = await extractRepoSources({
    rootDir: tmp,
    siteUrl: "https://acme.com",
    contentDirs: ["src/app"],
  });
  const routes = docs.map((d) => d.route).sort();
  assert.deepEqual(routes, ["/", "/about"]);

  const home = docs.find((d) => d.route === "/");
  assert.match(home.markdown, /Build Agent Sites/);
  assert.match(home.markdown, /Fast and grounded\./);
  assert.ok(home.sourceHashes["src/app/page.tsx"]);
  assert.ok(home.sourceHashes["src/components/Hero.tsx"]);

  const about = docs.find((d) => d.route === "/about");
  assert.equal(about.title, "About");
  assert.match(about.markdown, /Company overview\./);
  assert.match(about.markdown, /We build tools for agents\./);
  assert.ok(about.sourceHashes["src/app/about/AboutContent.tsx"]);
});

test("crawl drops hidden and aria-hidden elements with everything inside them", async () => {
  const docs = await crawlPublicSite({
    siteUrl: "https://acme.com",
    maxPages: 1,
    fetchImpl: async () =>
      new Response(
        `<html><head><title>Team</title></head><body><main><p>Our team ships weekly.</p><div aria-hidden="true"><div>Queries 143</div><p>Pause answers</p></div><nav hidden><p>Menu copy</p></nav><p class="hidden-sm">Still shown.</p></main></body></html>`,
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  assert.match(docs[0].markdown, /Our team ships weekly\.[\s\S]*Still shown\./);
  assert.doesNotMatch(docs[0].markdown, /Queries 143|Pause answers|Menu copy/);

  const tricky = await crawlPublicSite({
    siteUrl: "https://acme.com",
    maxPages: 1,
    fetchImpl: async () =>
      new Response(
        `<html><head><title>List</title></head><body><main><script>const t = '<div hidden>';</script><!-- <p hidden> --><span title="a > b hidden">Tooltip kept.</span><ul><li hidden>Gone<li>Second item kept.</ul><p>Last paragraph kept.</p></main></body></html>`,
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  assert.match(tricky[0].markdown, /Tooltip kept\.[\s\S]*Second item kept\.[\s\S]*Last paragraph kept\./);
});

test("ask ignores the brand name every page shares, matches cost to pricing, and quotes a sentence over a title", async () => {
  const page = (route, title, text) => ({ route, title, canonicalUrl: `https://acme.com${route}`, text, owner: "generated" });
  const passages = [
    page("/", "Acme", "# Acme\n\nAcme support desk for teams.\nAcme builds developer infrastructure for agents."),
    page("/about", "About · Acme", "# About · Acme\n\nAcme was founded in 2020."),
    page("/blog", "Blog · Acme", "# Blog · Acme\n\nNews from Acme and our support team."),
    page("/pricing", "Pricing · Acme", "# Pricing · Acme\n\nBook a demo\nPlans start at $100 a month for 10,000 requests."),
  ];
  const hipaa = await answerQuestion({ question: "Does Acme support HIPAA?", passages });
  assert.equal(hipaa.outcome, "not_in_sources");

  const cost = await answerQuestion({ question: "How much does Acme cost?", passages });
  assert.equal(cost.outcome, "answered");
  assert.equal(cost.citations[0].route, "/pricing");
  assert.equal(cost.citations[0].quote, "Plans start at $100 a month for 10,000 requests.");

  const what = await answerQuestion({ question: "What is Acme?", passages });
  assert.equal(what.outcome, "answered");
});

test("crawl follows a homepage redirect between acme.com and www.acme.com and crawls that host", async () => {
  const { crawlPublicSite } = await import("../dist/index.js");
  const html = (body) => new Response(`<html><head><title>Acme</title></head><body>${body}</body></html>`, { headers: { "content-type": "text/html" } });
  const docs = await crawlPublicSite({
    siteUrl: "https://acme.com",
    maxPages: 5,
    fetchImpl: async (url) => {
      if (url === "https://acme.com/") return new Response(null, { status: 301, headers: { location: "https://www.acme.com/" } });
      if (url === "https://www.acme.com/") return html('<main><p>Acme makes anvils for every team.</p><a href="/pricing">Pricing</a></main>');
      if (url === "https://www.acme.com/pricing") return html("<main><p>Anvils cost $10 a month.</p></main>");
      if (url.startsWith("https://evil.com")) throw new Error("must not fetch");
      return new Response("nope", { status: 404 });
    },
  });
  assert.deepEqual(docs.map((d) => d.route).sort(), ["/", "/pricing"]);
  assert.equal(docs.find((d) => d.route === "/pricing").canonicalUrl, "https://www.acme.com/pricing");
});

test("a page at a discovery file's address keeps its own twin, and the discovery file is untouched", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-agent-site-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await mkdir(path.join(dir, "agent-site"), { recursive: true });
    await writeFile(
      path.join(dir, "agent-site", "agents.md"),
      "---\nroute: /agents\ntitle: Agents\n---\n# Agents\n\nAcme agents run on a schedule.\n",
      "utf8",
    );
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nAcme builds infrastructure.\n", "utf8");
    const config = resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["docs"] });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: false });

    const page = bundle.manifest.pages.find((p) => p.route === "/agents");
    assert.equal(page.markdownPath, "pages/agents/index.md");
    assert.match(bundle.files["agents.md"], /^# Acme/);
    assert.match(bundle.files["llms.txt"], /\/agents\/index\.md\)/);
    // Every discovery file the compiler writes is one no twin may take.
    assert.deepEqual(Object.keys(bundle.files).filter((f) => bundle.manifest.discovery.includes(f)).sort(), [...bundle.manifest.discovery].sort());

    const handler = createAgentSiteHandler({ bundle });
    const twin = await handler(new Request("https://letter.acme.com/agents/index.md"));
    assert.equal(twin.status, 200);
    assert.match(await twin.text(), /run on a schedule/);
    const discovery = await handler(new Request("https://letter.acme.com/agents.md"));
    assert.doesNotMatch(await discovery.text(), /run on a schedule/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a repo with no public pages builds from the live site; offline or a placeholder URL stays empty", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-live-fallback-"));
  try {
    await writeFile(path.join(dir, "worker.js"), "export default { fetch() { return new Response('hi'); } };\n", "utf8");
    const page = '<!doctype html><html><head><title>Acme</title></head><body><main><h1>Acme</h1><p>Acme ships widgets to every country.</p></main></body></html>';
    const fetchImpl = async (url) =>
      new URL(url).pathname === "/" ? new Response(page, { status: 200, headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
    const live = await compileAgentSite({
      config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo" }),
      rootDir: dir,
      writeToDisk: false,
      fetchImpl,
    });
    assert.equal(live.manifest.source, "crawl");
    assert.deepEqual(live.manifest.pages.map((p) => p.route), ["/"]);

    const offline = await compileAgentSite({
      config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo" }),
      rootDir: dir,
      writeToDisk: false,
      fetchImpl,
      offline: true,
    });
    assert.equal(offline.manifest.source, "repo");
    assert.equal(offline.manifest.pages.length, 0);

    const placeholder = await compileAgentSite({
      config: resolveConfig({ name: "Acme", siteUrl: "https://example.com", source: "repo" }),
      rootDir: dir,
      writeToDisk: false,
      fetchImpl,
    });
    assert.equal(placeholder.manifest.source, "repo");

    const down = async () => new Response("", { status: 404 });
    await assert.rejects(
      compileAgentSite({
        config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo" }),
        rootDir: dir,
        writeToDisk: false,
        fetchImpl: down,
      }),
      /Failed to crawl/,
    );

    await mkdir(path.join(dir, "agent-site"), { recursive: true });
    await writeFile(path.join(dir, "agent-site", "pricing.md"), "---\nroute: /pricing\n---\n# Pricing\n\nFree.\n", "utf8");
    await assert.rejects(
      compileAgentSite({
        config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo" }),
        rootDir: dir,
        writeToDisk: false,
        fetchImpl: down,
      }),
      /Failed to crawl/,
    );

    const curatedLive = await compileAgentSite({
      config: resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo" }),
      rootDir: dir,
      writeToDisk: false,
      fetchImpl,
    });
    assert.equal(curatedLive.manifest.source, "crawl");
    assert.deepEqual(curatedLive.manifest.pages.map((p) => p.route).sort(), ["/", "/pricing"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("llms.txt is summed up by the homepage's own description, and /mcp serves every tool mcp.json lists", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-agent-site-"));
  try {
    await mkdir(path.join(dir, "content"), { recursive: true });
    await writeFile(path.join(dir, "content", "index.md"), "---\ntitle: Acme\ndescription: Scheduling tools for small teams.\n---\n# Acme\n\nAcme plans your week.\n", "utf8");
    const config = resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["content"] });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: false, offline: true });
    assert.match(bundle.files["llms.txt"], /^# Acme\n\n> Scheduling tools for small teams\.\n/);

    const listed = JSON.parse(bundle.files[".well-known/mcp.json"]).tools;
    const handle = createAgentSiteHandler({ bundle });
    const res = await handle(new Request("https://letter.acme.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }));
    const served = (await res.json()).result.tools.map((t) => t.name);
    assert.deepEqual(served.sort(), [...listed].sort());
    assert.ok(served.includes("send_feedback"));

    // A YAML block value is its text, never its `>` or `|` marker.
    for (const marker of [">", "|", ">-"]) {
      await writeFile(path.join(dir, "content", "index.md"), `---\ntitle: Acme\ndescription: ${marker}\n  Scheduling tools\n  for small teams.\ndate: 2026-01-01\n---\n# Acme\n\nAcme plans your week.\n`, "utf8");
      const block = await compileAgentSite({ config, rootDir: dir, writeToDisk: false, offline: true });
      assert.match(block.files["llms.txt"], /^# Acme\n\n> Scheduling tools for small teams\.\n/, marker);
    }

    // No description: the plain summary.
    await writeFile(path.join(dir, "content", "index.md"), "# Acme\n\nAcme plans your week.\n", "utf8");
    const plain = await compileAgentSite({ config, rootDir: dir, writeToDisk: false, offline: true });
    assert.match(plain.files["llms.txt"], /> Agent-native site for https:\/\/acme\.com\n/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("/ask with no model hands over the matching passages, with short quotes as citations", async () => {
  const page = (route, title, n, text) => ({ id: `${route}#p${n}`, route, title, canonicalUrl: `https://acme.com${route}`, owner: "generated", text });
  const passages = [
    page("/plans", "Plans", 0, "Requests / month | EUR / month | USD / month\n\n250K | €22 | $25\n\n1M | €34 | $39"),
    page("/security", "Security", 0, "Data is encrypted at rest and in transit."),
    page("/about", "About", 0, "Acme was founded by two engineers in 2020."),
  ];
  const question = "What do 1 million requests per month cost?";
  const r = await answerQuestion({ question, passages });
  assert.equal(r.outcome, "answered");
  // The row and the header that says which column is which, under the page they come from.
  assert.match(r.answer, /^From https:\/\/acme\.com\/plans\n\nRequests \/ month \| EUR \/ month \| USD \/ month/);
  assert.match(r.answer, /1M \| €34 \| \$39/);
  assert.doesNotMatch(r.answer, /encrypted|founded/);
  for (const c of r.citations) assert.ok(c.quote.length <= 280 && !c.quote.includes("\n"));

  // A model's own answer is used as written.
  const written = await answerQuestion({ question, passages, synthesizer: async () => "1M requests per month cost $39 USD." });
  assert.equal(written.answer, "1M requests per month cost $39 USD.");
  assert.equal((await answerQuestion({ question: "Do you sell bicycles?", passages })).answer, "Not covered in published site sources.");
});

test("/ask with no model caps its answer and says curated when any passage it returns is", async () => {
  const page = (route, owner, text) => ({ id: `${route}#p0`, route, title: "Webhooks", canonicalUrl: `https://acme.com${route}`, owner, text });
  const long = Array.from({ length: 2000 }, (_, i) => `Webhook retries wait ${i} seconds.`).join("\n");
  const capped = await answerQuestion({ question: "How do webhook retries work?", passages: [page("/a", "generated", long), page("/b", "generated", "Webhook retries stop after a day.")] });
  assert.ok(capped.answer.length < 6500, String(capped.answer.length));
  assert.match(capped.answer, /seconds\. …/); // whole lines only
  const paragraph = `# Webhooks\nWebhook retries stop after a day. ${"More about webhook retries here. ".repeat(400)}`;
  const one = await answerQuestion({ question: "How do webhook retries work?", passages: [page("/a", "generated", paragraph)] });
  assert.ok(one.answer.length < 6500 && one.answer.length > 5000, String(one.answer.length));
  assert.match(one.answer, /Webhook retries stop after a day\./);

  // Four generated passages outrank the curated one, which is past the three citations.
  const passages = [
    ...["/a", "/b", "/c", "/d"].map((route, i) => page(route, "generated", `Webhook retries for region ${i} wait five seconds and then webhook retries repeat.`)),
    { ...page("/e", "curated", "Webhook retries stop after a day."), title: "Limits" },
    ...["/u", "/v", "/w", "/x", "/y", "/z"].map((route) => ({ ...page(route, "generated", "Acme was founded in 2020."), title: "About" })),
  ];
  const r = await answerQuestion({ question: "How do webhook retries work?", passages });
  assert.equal(r.citations.some((c) => c.owner === "curated"), false);
  assert.match(r.answer, /Webhook retries stop after a day/);
  assert.equal(r.answerFrom, "curated");
});
