import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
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
    assert.equal(await runCli(["check"], dir), 0);
    assert.equal(await runCli(["test", "Is Letter hosting free?"], dir), 0);
    assert.equal(await runCli(["connect", "letter.acme.com"], dir), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
