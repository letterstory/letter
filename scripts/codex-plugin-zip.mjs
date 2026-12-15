#!/usr/bin/env node
// Builds the ZIP uploaded to OpenAI's plugin directory from plugins/codex.
// OpenAI's submission needs extensions["com.openai"].auth on each MCP server entry, but the Codex CLI
// refuses that field ("unknown field `extensions`") and then loads no MCP tools for marketplace installs.
// So the repo keeps the CLI-readable files and only the uploaded copy gets the field.
// Usage: npm run plugin:codex-zip -- [out.zip]   (default: letter-agent-site-codex.zip)
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? "letter-agent-site-codex.zip");
const dir = mkdtempSync(join(tmpdir(), "codex-plugin-"));
try {
	cpSync(join(root, "plugins/codex"), dir, { recursive: true, filter: (p) => !p.endsWith(".DS_Store") });
	for (const file of ["mcp.json", ".mcp.json"]) {
		const path = join(dir, file);
		const doc = JSON.parse(readFileSync(path, "utf8"));
		for (const server of Object.values(doc.mcpServers)) {
			server.extensions = { "com.openai": { auth: { type: "none" } } };
		}
		writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
	}
	rmSync(out, { force: true });
	execFileSync("zip", ["-qr", "-X", out, "."], { cwd: dir });
	console.log(out);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
