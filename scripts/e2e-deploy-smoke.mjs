#!/usr/bin/env node
/**
 * Pre-publish E2E smoke test for the local built @letterstory/letter CLI.
 *
 * Scaffolds a temporary Next.js fixture app using RFC 2606 `e2e-smoke.example.com`
 * (excluded from CRM leads), runs `init` + `deploy` via `bin/letter.mjs`, and verifies
 * `/`, `/llms.txt`, `/ask`, and `/mcp` on the deployed preview.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_BIN = join(REPO_ROOT, "bin", "letter.mjs");
const SITE_URL = "https://e2e-smoke.example.com";

function assert(cond, msg) {
  if (!cond) throw new Error(`e2e-deploy-smoke failed: ${msg}`);
}

function makeFixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "letter-cli-e2e-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "e2e-smoke-fixture", private: true, dependencies: { next: "15.0.0", react: "19.0.0" } })
  );
  mkdirSync(join(dir, "app"), { recursive: true });
  writeFileSync(
    join(dir, "app", "page.tsx"),
    [
      "export default function Page() {",
      "  return (",
      "    <main>",
      "      <h1>Smoke Acme</h1>",
      "      <p>Smoke Pro costs $49/month and includes unlimited workspaces and 24/7 support.</p>",
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n")
  );
  return dir;
}

function runLocalCli(dir, args) {
  const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config") };
  delete env.LETTER_API_KEY;
  delete env.LETTERSTORY_API_KEY;
  delete env.LETTER_CONFIG_DIR;
  return execFileSync(process.execPath, [CLI_BIN, ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 120_000,
  });
}

async function verifyPreview(previewUrl) {
  const home = await fetch(`${previewUrl}/`);
  assert(home.status === 200, `GET ${previewUrl}/ returned ${home.status}`);

  const llms = await fetch(`${previewUrl}/llms.txt`);
  assert(llms.status === 200, `GET ${previewUrl}/llms.txt returned ${llms.status}`);

  const askRes = await fetch(`${previewUrl}/ask?q=${encodeURIComponent("How much does Smoke Pro cost?")}`, {
    headers: { accept: "application/json" },
  });
  assert(askRes.status === 200, `GET /ask returned ${askRes.status}`);
  const askJson = await askRes.json();
  // The hosted runtime answers with a top-level `outcome`; this package's own runtime nests it in `_meta`.
  assert((askJson.outcome ?? askJson._meta?.outcome) === "answered", `expected /ask outcome=answered, got ${JSON.stringify(askJson)}`);
  assert(askJson.answer?.includes("$49/month"), `expected /ask answer to contain $49/month, got ${askJson.answer}`);

  const mcpPost = async (body) => {
    const res = await fetch(`${previewUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert(res.status === 200, `POST /mcp (${body.method}) returned ${res.status}`);
    return await res.json();
  };

  const init = await mcpPost({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert(init.result && !init.error, `MCP initialize failed: ${JSON.stringify(init)}`);

  const list = await mcpPost({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const tools = list.result?.tools ?? [];
  assert(tools.some((t) => t.name === "ask"), `MCP tools/list missing ask: ${JSON.stringify(tools)}`);

  const call = await mcpPost({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "ask", arguments: { query: "How much does Smoke Pro cost?" } },
  });
  const content = JSON.stringify(call.result ?? {});
  assert(content.includes("$49/month"), `MCP ask tool did not return grounded price: ${content}`);
  console.log(`ok: preview ${previewUrl} serves /, /llms.txt, /ask, and /mcp`);
}

const dir = makeFixtureRepo();
try {
  runLocalCli(dir, ["init", "--url", SITE_URL]);
  assert(existsSync(join(dir, "letter.config.mjs")), "init did not create letter.config.mjs");
  console.log("ok: local CLI init");

  const deployOut = runLocalCli(dir, ["deploy"]);
  const match = deployOut.match(/https:\/\/preview-[a-z0-9-]+\.letteraq\.com/);
  assert(match, `deploy did not print a preview URL:\n${deployOut}`);
  assert(deployOut.includes("#claim="), `deploy did not print a claim link:\n${deployOut}`);
  console.log(`ok: local CLI deploy -> ${match[0]}`);

  await verifyPreview(match[0]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
