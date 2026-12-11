import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "../lib/commands.mjs";
import { main, VERSION } from "../lib/main.mjs";

function run(argv, env = {}) {
  const io = {
    env,
    stdout: {
      isTTY: false,
      out: "",
      write(s) {
        this.out += s;
      },
    },
  };
  io.stderr = {
    out: "",
    write(s) {
      this.out += s;
    },
  };
  return main(argv, io).then((code) => ({ code, stdout: io.stdout.out, stderr: io.stderr.out }));
}

test("letter with no command shows the mark and every command", async () => {
  for (const argv of [[], ["--help"], ["-h"], ["help"], ["help", "help"], ["help", "--help"]]) {
    const { code, stdout, stderr } = await run(argv);
    assert.equal(code, 0);
    assert.equal(stderr, "");
    assert.match(stdout, /█/);
    assert.ok(!stdout.includes("\x1b"), "no escapes off a terminal");
    for (const name of Object.keys(COMMANDS)) assert.match(stdout, new RegExp(`^    ${name} `, "m"));
    assert.match(stdout, new RegExp(`letter ${VERSION.replaceAll(".", "\\.")}`));
  }
});

test("--version prints the package version", async () => {
  for (const flag of ["--version", "-v"])
    assert.deepEqual(await run([flag]), { code: 0, stdout: `${VERSION}\n`, stderr: "" });
});

test("the commands are exactly the ones lib/cli.mjs runs", async () => {
  const source = await readFile(new URL("../lib/cli.mjs", import.meta.url), "utf8");
  const cases = [...source.matchAll(/case "([a-z-]+)":/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(COMMANDS).toSorted(), cases.toSorted());
});

test("a command runs in lib/cli.mjs, in the given folder", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "letter-main-"));
  const log = console.log;
  console.log = () => {};
  try {
    const io = { cwd, env: {}, stdout: { write() {} }, stderr: { write() {} } };
    assert.equal(await main(["init", "--url", "https://acme.com", "--name", "Acme"], io), 0);
    assert.match(await readFile(path.join(cwd, "letter.config.mjs"), "utf8"), /name: "Acme"/);
  } finally {
    console.log = log;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a command's help is its usage and summary", async () => {
  for (const [name, { usage, summary }] of Object.entries(COMMANDS)) {
    const expected = { code: 0, stdout: `Usage: ${usage}\n\n${summary}\n`, stderr: "" };
    assert.deepEqual(await run([name, "--help"]), expected);
    assert.deepEqual(await run(["help", name]), expected);
  }
});

test("an unknown command fails and points at --help", async () => {
  for (const [argv, shown] of [
    [["nope"], '"nope"'],
    [["help", "nope"], '"nope"'],
    [["--nope"], '"--nope"'],
    [["toString"], '"toString"'],
    [["__proto__"], '"__proto__"'],
    [[""], '""'],
    [["\x1b[2Jx".repeat(20)], JSON.stringify("\x1b[2Jx".repeat(20).slice(0, 40))],
  ]) {
    const { code, stdout, stderr } = await run(argv);
    assert.equal(code, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, `Unknown command: ${shown}\nRun letter --help.\n`);
    assert.ok(!stderr.includes("\x1b"), "escapes are not echoed");
  }
});

test("the bin runs and sets its exit code", () => {
  const bin = fileURLToPath(new URL("../bin/letter.mjs", import.meta.url));
  const ok = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, `${VERSION}\n`);
  const unknown = spawnSync(process.execPath, [bin, "nope"], { encoding: "utf8" });
  assert.equal(unknown.status, 1);
});

test(
  "the bin exits 0 when its reader goes away, and 1 on other write errors",
  { skip: process.platform === "win32" },
  () => {
    const bin = fileURLToPath(new URL("../bin/letter.mjs", import.meta.url));
    const piped = spawnSync(
      "bash",
      ["-c", `"${process.execPath}" "${bin}" | head -c 1 >/dev/null; echo \${PIPESTATUS[0]}`],
      {
        encoding: "utf8",
      },
    );
    assert.equal(piped.stderr, "");
    assert.equal(piped.stdout, "0\n");
    if (process.platform === "linux") {
      const devFull = spawnSync("bash", ["-c", `"${process.execPath}" "${bin}" --version > /dev/full`], {
        encoding: "utf8",
      });
      assert.equal(devFull.status, 1);
      assert.match(devFull.stderr, /^ENOSPC[^\n]*\n$/);
    }
  },
);
