import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  compileAgentSite,
  createAgentSiteHandler,
  createClickHouseEventStore,
  createJsonlEventStore,
  resolveConfig,
  sha256,
} from "../dist/index.js";
import { createNextAgentSiteProxy } from "../dist/adapters/next.js";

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
    assert.equal(bundle.manifest.discovery.length, 7);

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
