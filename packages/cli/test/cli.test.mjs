import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../lib/cli.mjs";

test("CLI init -> build -> check -> test -> connect end to end", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(
      path.join(dir, "docs", "pricing.md"),
      "# Pricing\n\nLetter hosting is free up to 10,000 requests per month.\n",
      "utf8",
    );

    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    // Refuses to overwrite existing letter.config.mjs without --force
    assert.equal(await runCli(["init", "--url", "https://other.com", "--name", "Other"], dir), 1);
    assert.equal(await runCli(["build"], dir), 0);
    assert.equal(await runCli(["check", "--offline"], dir), 0);
    assert.equal(await runCli(["deploy", "--target", "docker"], dir), 0);
    const dockerfile = await readFile(path.join(dir, ".letter", "docker", "Dockerfile"), "utf8");
    const serverJs = await readFile(path.join(dir, ".letter", "docker", "server.mjs"), "utf8");
    assert.match(dockerfile, /ENV PORT=4321/);
    assert.match(dockerfile, /\/healthz/);
    assert.match(serverJs, /@letterstory\/agent-site\/node/);
    assert.equal(await runCli(["test", "Is Letter hosting free?"], dir), 0);
    assert.equal(await runCli(["connect", "letter.acme.com"], dir), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI deploy posts agentSiteBundleSchema payload and formats snake_case preview claim URL", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-deploy-"));
  let receivedBody = null;
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/agent-sites/deploy") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        receivedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            url: "https://acme-preview.letteraq.com",
            preview: true,
            slug: "acme-preview",
            claim_token: "tok_abc123",
            claim_url: "https://app.letterstory.com/api/agent-sites/claim",
            expires_at: "2026-12-17T00:00:00Z",
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const apiBase = `http://127.0.0.1:${port}`;

    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nAgent-native docs.\n", "utf8");
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    assert.equal(await runCli(["deploy", "--url", apiBase], dir), 0);

    assert.ok(receivedBody);
    assert.equal(receivedBody.domain, "acme.com");
    assert.equal(receivedBody.manifest.version, 1);
    assert.equal(receivedBody.manifest.site_domain, "acme.com");
    assert.equal(receivedBody.manifest.source_mode, "repo");
    assert.equal(typeof receivedBody.manifest.source_hashes["docs/index.md"], "string");
    assert.deepEqual(receivedBody.manifest.overrides, {});
    assert.equal(receivedBody.manifest.routes[0].path, "/docs");
    assert.equal(receivedBody.manifest.routes[0].file, "pages/docs.md");
    assert.equal(receivedBody.manifest.routes[0].canonical_url, "https://acme.com/docs");
    assert.equal(receivedBody.manifest.routes[0].owner, "generated");
    assert.equal(receivedBody.manifest.mcp_tools[0].name, "ask");
    assert.equal(typeof receivedBody.manifest.mcp_tools[0].input_schema, "object");
    assert.equal(typeof receivedBody.files["llms.txt"], "string");
    assert.equal(receivedBody.files["manifest.json"], undefined);

    const output = logs.join("\n");
    assert.match(output, /Deployed: https:\/\/acme-preview\.letteraq\.com/);
    assert.match(
      output,
      new RegExp(`claim permanently at: http://127\\.0\\.0\\.1:${port}/agent-sites/claim\\?slug=acme-preview&token=tok_abc123`),
    );
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
