import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  GITHUB_WORKFLOW_REL_PATH,
  detectDefaultBranch,
  detectPackageManager,
  hasGithubActionWorkflow,
  renderGithubActionWorkflow,
  writeGithubActionWorkflow,
} from "../dist/index.js";
import { runCli } from "../lib/cli.mjs";

test("detectDefaultBranch reads origin/HEAD, local refs, packed-refs, unborn HEAD, and worktrees", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-ci-branch-"));
  try {
    // No .git -> main
    assert.equal(await detectDefaultBranch(dir), "main");

    // Unborn repo on master
    await mkdir(path.join(dir, ".git"), { recursive: true });
    await writeFile(path.join(dir, ".git", "HEAD"), "ref: refs/heads/master\n", "utf8");
    assert.equal(await detectDefaultBranch(dir), "master");

    // Feature branch in HEAD without main/master refs -> falls back to main
    await writeFile(path.join(dir, ".git", "HEAD"), "ref: refs/heads/feat/ci-gen\n", "utf8");
    assert.equal(await detectDefaultBranch(dir), "main");

    // Local refs/heads/master only -> master
    await mkdir(path.join(dir, ".git", "refs", "heads"), { recursive: true });
    await writeFile(path.join(dir, ".git", "refs", "heads", "master"), "0".repeat(40) + "\n", "utf8");
    assert.equal(await detectDefaultBranch(dir), "master");

    // Both main and master -> prefers main
    await writeFile(path.join(dir, ".git", "refs", "heads", "main"), "0".repeat(40) + "\n", "utf8");
    assert.equal(await detectDefaultBranch(dir), "main");

    // origin/HEAD overrides local refs
    await mkdir(path.join(dir, ".git", "refs", "remotes", "origin"), { recursive: true });
    await writeFile(
      path.join(dir, ".git", "refs", "remotes", "origin", "HEAD"),
      "ref: refs/remotes/origin/production\n",
      "utf8",
    );
    assert.equal(await detectDefaultBranch(dir), "production");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // packed-refs with master only
  const packedDir = await mkdtemp(path.join(os.tmpdir(), "letter-ci-packed-"));
  try {
    await mkdir(path.join(packedDir, ".git"), { recursive: true });
    await writeFile(
      path.join(packedDir, ".git", "packed-refs"),
      `# pack-refs with: peeled\n${"a".repeat(40)} refs/remotes/origin/master\n`,
      "utf8",
    );
    assert.equal(await detectDefaultBranch(packedDir), "master");
  } finally {
    await rm(packedDir, { recursive: true, force: true });
  }

  // Worktree .git file with commondir
  const wtBase = await mkdtemp(path.join(os.tmpdir(), "letter-ci-wt-"));
  try {
    const common = path.join(wtBase, "repo.git");
    const wtGit = path.join(common, "worktrees", "wt1");
    const wtRoot = path.join(wtBase, "wt1");
    await mkdir(path.join(common, "refs", "remotes", "origin"), { recursive: true });
    await mkdir(wtGit, { recursive: true });
    await mkdir(wtRoot, { recursive: true });
    await writeFile(path.join(common, "refs", "remotes", "origin", "HEAD"), "ref: refs/remotes/origin/master\n", "utf8");
    await writeFile(path.join(wtGit, "commondir"), "../..\n", "utf8");
    await writeFile(path.join(wtRoot, ".git"), `gitdir: ${wtGit}\n`, "utf8");
    assert.equal(await detectDefaultBranch(wtRoot), "master");
  } finally {
    await rm(wtBase, { recursive: true, force: true });
  }
});

test("detectPackageManager identifies npm, pnpm, yarn, and bun from lockfiles and package.json", async () => {
  const cases = [
    { files: {}, expected: "npm" },
    { files: { "package-lock.json": "{}" }, expected: "npm" },
    { files: { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, expected: "pnpm" },
    { files: { "yarn.lock": "# yarn lockfile v1\n" }, expected: "yarn" },
    { files: { "bun.lock": "" }, expected: "bun" },
    { files: { "bun.lockb": "" }, expected: "bun" },
    { files: { "package.json": JSON.stringify({ packageManager: "pnpm@9.12.0" }) }, expected: "pnpm" },
    { files: { "package.json": JSON.stringify({ packageManager: "yarn@4.5.0" }) }, expected: "yarn" },
    { files: { "package.json": JSON.stringify({ packageManager: "bun@1.1.20" }) }, expected: "bun" },
    { files: { "package.json": "{not valid json" }, expected: "npm" },
  ];

  for (const c of cases) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "letter-ci-pm-"));
    try {
      for (const [name, content] of Object.entries(c.files)) {
        await writeFile(path.join(dir, name), content, "utf8");
      }
      assert.equal(await detectPackageManager(dir), c.expected);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("renderGithubActionWorkflow generates valid workflows per package manager and rejects unsafe branch names", () => {
  const npmYml = renderGithubActionWorkflow({ branch: "main", packageManager: "npm" });
  assert.match(npmYml, /branches:\n\s+- "main"/);
  assert.match(npmYml, /workflow_dispatch:/);
  assert.match(npmYml, /LETTER_API_KEY: \$\{\{ secrets\.LETTER_API_KEY \}\}/);
  assert.match(npmYml, /if \[ -z "\$LETTER_API_KEY" \]; then/);
  assert.match(npmYml, /npm_config_yes: "true"/);
  assert.match(npmYml, /npx @letterstory\/letter build && npx @letterstory\/letter deploy/);

  const pnpmNoField = renderGithubActionWorkflow({ branch: "master", packageManager: "pnpm", hasPackageManagerField: false });
  assert.match(pnpmNoField, /branches:\n\s+- "master"/);
  assert.match(pnpmNoField, /uses: pnpm\/action-setup@v4\n\s+with:\n\s+version: 9/);
  assert.match(pnpmNoField, /pnpm dlx @letterstory\/letter build && pnpm dlx @letterstory\/letter deploy/);

  const pnpmWithField = renderGithubActionWorkflow({ branch: "main", packageManager: "pnpm", hasPackageManagerField: true });
  assert.match(pnpmWithField, /uses: pnpm\/action-setup@v4/);
  assert.doesNotMatch(pnpmWithField, /version: 9/);

  const yarnYml = renderGithubActionWorkflow({ branch: "main", packageManager: "yarn" });
  assert.match(yarnYml, /npx @letterstory\/letter build && npx @letterstory\/letter deploy/);

  const bunYml = renderGithubActionWorkflow({ branch: "main", packageManager: "bun" });
  assert.match(bunYml, /uses: oven-sh\/setup-bun@v2/);
  assert.match(bunYml, /bunx @letterstory\/letter build && bunx @letterstory\/letter deploy/);

  const numericBranchYml = renderGithubActionWorkflow({ branch: "2026.10", packageManager: "npm" });
  assert.match(numericBranchYml, /branches:\n\s+- "2026\.10"/);

  const underscoreBranchYml = renderGithubActionWorkflow({ branch: "_production", packageManager: "npm" });
  assert.match(underscoreBranchYml, /branches:\n\s+- "_production"/);

  assert.throws(() => renderGithubActionWorkflow({ branch: "main\n  tags:" }), /Invalid branch name/);
  assert.throws(() => renderGithubActionWorkflow({ branch: "" }), /Invalid branch name/);
  assert.throws(() => renderGithubActionWorkflow({ branch: "a..b" }), /Invalid branch name/);
});

test("writeGithubActionWorkflow is idempotent, protects user edits, and supports --force", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-ci-write-"));
  try {
    assert.equal(await hasGithubActionWorkflow(dir), false);

    const first = await writeGithubActionWorkflow(dir);
    assert.equal(first.status, "created");
    assert.equal(first.relativePath, GITHUB_WORKFLOW_REL_PATH);
    assert.equal(first.branch, "main");
    assert.equal(first.packageManager, "npm");
    assert.equal(await hasGithubActionWorkflow(dir), true);

    const second = await writeGithubActionWorkflow(dir);
    assert.equal(second.status, "unchanged");

    // Simulate user customizing the workflow
    const custom = "# custom workflow\nname: Custom\n";
    await writeFile(first.path, custom, "utf8");

    const third = await writeGithubActionWorkflow(dir);
    assert.equal(third.status, "exists");
    assert.equal(await readFile(first.path, "utf8"), custom);

    const fourth = await writeGithubActionWorkflow(dir, { force: true });
    assert.equal(fourth.status, "updated");
    assert.match(await readFile(first.path, "utf8"), /LETTER_API_KEY/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI letter init --ci and letter ci generate workflow and validate flags", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-ci-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nDocs.\n", "utf8");
    await writeFile(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    await mkdir(path.join(dir, ".git", "refs", "heads"), { recursive: true });
    await writeFile(path.join(dir, ".git", "refs", "heads", "master"), "0".repeat(40) + "\n", "utf8");

    // Invalid --package-manager with init --ci fails before writing config
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--ci", "--package-manager", "invalid"], dir), 1);
    assert.equal(await hasGithubActionWorkflow(dir), false);

    // init --ci creates both letter.config.mjs and .github/workflows/letter-agent-site.yml
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme", "--ci"], dir), 0);
    const workflow = await readFile(path.join(dir, GITHUB_WORKFLOW_REL_PATH), "utf8");
    assert.match(workflow, /branches:\n\s+- "master"/);
    assert.match(workflow, /pnpm dlx @letterstory\/letter build && pnpm dlx @letterstory\/letter deploy/);

    // letter ci is idempotent on repeat runs
    assert.equal(await runCli(["ci"], dir), 0);
    // letter ci --branch override with --force updates the workflow
    assert.equal(await runCli(["ci", "--branch", "main", "--package-manager", "npm", "--force"], dir), 0);
    const updated = await readFile(path.join(dir, GITHUB_WORKFLOW_REL_PATH), "utf8");
    assert.match(updated, /branches:\n\s+- "main"/);
    assert.match(updated, /npx @letterstory\/letter build && npx @letterstory\/letter deploy/);

    // Invalid --branch fails with exit code 1
    assert.equal(await runCli(["ci", "--branch", "bad branch"], dir), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // Verify --ci boolean flag before positional URL in crawl mode
  const crawlDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-ci-crawl-"));
  try {
    assert.equal(await runCli(["init", "--ci", "--offline", "https://acme.com"], crawlDir), 0);
    const cfg = await readFile(path.join(crawlDir, "letter.config.mjs"), "utf8");
    assert.match(cfg, /source: "crawl"/);
    assert.equal(await hasGithubActionWorkflow(crawlDir), true);
  } finally {
    await rm(crawlDir, { recursive: true, force: true });
  }
});

test("CLI deploy prints CI hint when workflow is missing and omits it once workflow exists", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-deploy-ci-hint-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/agent-sites/deploy") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ url: "https://letter.acme.com" }));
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

    // First deploy without workflow -> prints CI hint
    logs.length = 0;
    assert.equal(await runCli(["deploy", "--url", apiBase, "--no-open"], dir, { openBrowser: false }), 0);
    assert.match(logs.join("\n"), /letter ci.*letter init --ci/);

    // Generate workflow via `letter ci`, then deploy again -> hint is omitted
    assert.equal(await runCli(["ci"], dir), 0);
    logs.length = 0;
    assert.equal(await runCli(["deploy", "--url", apiBase, "--no-open"], dir, { openBrowser: false }), 0);
    assert.doesNotMatch(logs.join("\n"), /letter init --ci/);
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
