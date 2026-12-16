import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const GITHUB_WORKFLOW_REL_PATH = ".github/workflows/letter-agent-site.yml";

export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

const BRANCH_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

export interface GithubActionWorkflowOptions {
  branch?: string;
  packageManager?: PackageManager;
  hasPackageManagerField?: boolean;
}

export interface WriteGithubActionWorkflowOptions {
  branch?: string;
  packageManager?: PackageManager;
  force?: boolean;
}

export interface WriteGithubActionWorkflowResult {
  path: string;
  relativePath: string;
  status: "created" | "updated" | "unchanged" | "exists";
  branch: string;
  packageManager: PackageManager;
}

export function isPackageManager(value: string): value is PackageManager {
  return (PACKAGE_MANAGERS as readonly string[]).includes(value);
}

export function isValidBranchName(branch: string): boolean {
  if (!branch || branch.length > 200) return false;
  if (!BRANCH_RE.test(branch)) return false;
  if (branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock")) return false;
  return true;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function readTextIfExists(p: string): Promise<string | null> {
  try {
    return await readFile(p, "utf8");
  } catch {
    return null;
  }
}

async function resolveGitDirs(rootDir: string): Promise<{ gitDir: string; commonDir: string } | null> {
  const dotGit = path.join(rootDir, ".git");
  let info;
  try {
    info = await stat(dotGit);
  } catch {
    return null;
  }
  if (info.isDirectory()) {
    return { gitDir: dotGit, commonDir: dotGit };
  }
  if (!info.isFile()) return null;
  const raw = await readTextIfExists(dotGit);
  const match = raw?.match(/^gitdir:\s*(.+)$/m);
  if (!match) return null;
  const gitDir = path.resolve(rootDir, match[1].trim());
  const commonRel = await readTextIfExists(path.join(gitDir, "commondir"));
  const commonDir = commonRel ? path.resolve(gitDir, commonRel.trim()) : gitDir;
  return { gitDir, commonDir };
}

/**
 * Detects the repository's default branch (`main`, `master`, or the target of `origin/HEAD`)
 * by reading `.git` metadata directly without spawning subprocesses. Falls back to `"main"`.
 */
export async function detectDefaultBranch(rootDir: string): Promise<string> {
  const dirs = await resolveGitDirs(rootDir);
  if (!dirs) return "main";

  const originHead = await readTextIfExists(path.join(dirs.commonDir, "refs", "remotes", "origin", "HEAD"));
  const originMatch = originHead?.match(/^ref:\s*refs\/remotes\/origin\/(.+)$/m);
  if (originMatch) {
    const candidate = originMatch[1].trim();
    if (isValidBranchName(candidate)) return candidate;
  }

  const packedRefs = (await readTextIfExists(path.join(dirs.commonDir, "packed-refs"))) ?? "";
  const hasPackedRef = (ref: string) =>
    packedRefs.split(/\r?\n/).some((line) => !line.startsWith("#") && line.trim().endsWith(` ${ref}`));

  const [hasMainLocal, hasMainRemote, hasMasterLocal, hasMasterRemote] = await Promise.all([
    fileExists(path.join(dirs.commonDir, "refs", "heads", "main")),
    fileExists(path.join(dirs.commonDir, "refs", "remotes", "origin", "main")),
    fileExists(path.join(dirs.commonDir, "refs", "heads", "master")),
    fileExists(path.join(dirs.commonDir, "refs", "remotes", "origin", "master")),
  ]);

  const hasMain =
    hasMainLocal || hasMainRemote || hasPackedRef("refs/heads/main") || hasPackedRef("refs/remotes/origin/main");
  const hasMaster =
    hasMasterLocal || hasMasterRemote || hasPackedRef("refs/heads/master") || hasPackedRef("refs/remotes/origin/master");

  if (hasMaster && !hasMain) return "master";
  if (hasMain) return "main";

  const head = await readTextIfExists(path.join(dirs.gitDir, "HEAD"));
  const headMatch = head?.match(/^ref:\s*refs\/heads\/(main|master)\s*$/m);
  if (headMatch) return headMatch[1];

  return "main";
}

async function readPackageManagerField(rootDir: string): Promise<PackageManager | null> {
  const raw = await readTextIfExists(path.join(rootDir, "package.json"));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { packageManager?: unknown };
    if (typeof parsed?.packageManager !== "string") return null;
    const match = parsed.packageManager.trim().match(/^(npm|pnpm|yarn|bun)(?:@|$)/i);
    if (!match) return null;
    const pm = match[1].toLowerCase();
    return isPackageManager(pm) ? pm : null;
  } catch {
    return null;
  }
}

/**
 * Detects the repository's package manager (`npm`, `pnpm`, `yarn`, or `bun`) from lockfiles
 * and `package.json#packageManager`. Falls back to `"npm"`.
 */
export async function detectPackageManager(rootDir: string): Promise<PackageManager> {
  const lockfiles: ReadonlyArray<[string, PackageManager]> = [
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
    ["package-lock.json", "npm"],
    ["npm-shrinkwrap.json", "npm"],
  ];
  for (const [file, pm] of lockfiles) {
    if (await fileExists(path.join(rootDir, file))) return pm;
  }
  const declared = await readPackageManagerField(rootDir);
  return declared ?? "npm";
}

/**
 * Renders the `.github/workflows/letter-agent-site.yml` workflow YAML.
 */
export function renderGithubActionWorkflow(options: GithubActionWorkflowOptions = {}): string {
  const branch = (options.branch ?? "main").trim();
  if (!isValidBranchName(branch)) {
    throw new Error(`Invalid branch name: ${options.branch}`);
  }
  const packageManager: PackageManager = options.packageManager ?? "npm";
  const hasPackageManagerField = Boolean(options.hasPackageManagerField);

  const setupSteps: string[] = [
    `      - name: Checkout\n        uses: actions/checkout@v4`,
  ];

  if (packageManager === "pnpm") {
    setupSteps.push(
      hasPackageManagerField
        ? `      - name: Setup pnpm\n        uses: pnpm/action-setup@v4`
        : `      - name: Setup pnpm\n        uses: pnpm/action-setup@v4\n        with:\n          version: 9`,
    );
  } else if (packageManager === "bun") {
    setupSteps.push(`      - name: Setup Bun\n        uses: oven-sh/setup-bun@v2`);
  }

  setupSteps.push(
    `      - name: Setup Node.js\n        uses: actions/setup-node@v4\n        with:\n          node-version: "22"`,
  );

  let runLine: string;
  const envLines = [`          LETTER_API_KEY: \${{ secrets.LETTER_API_KEY }}`];

  if (packageManager === "pnpm") {
    runLine = "pnpm dlx @letterstory/letter build && pnpm dlx @letterstory/letter deploy";
  } else if (packageManager === "bun") {
    runLine = "bunx @letterstory/letter build && bunx @letterstory/letter deploy";
  } else {
    // Both npm and yarn (v1 Classic lacks `yarn dlx`) run cleanly via npx with Node.js.
    envLines.push(`          npm_config_yes: "true"`);
    runLine = "npx @letterstory/letter build && npx @letterstory/letter deploy";
  }

  setupSteps.push(
    [
      `      - name: Build and deploy Agent Site`,
      `        env:`,
      ...envLines,
      `        run: |`,
      `          if [ -z "$LETTER_API_KEY" ]; then`,
      `            echo "::error::LETTER_API_KEY secret is not set. Add it in repository Settings -> Secrets and variables -> Actions."`,
      `            exit 1`,
      `          fi`,
      `          ${runLine}`,
    ].join("\n"),
  );

  return [
    `name: Update Letter Agent Site`,
    ``,
    `on:`,
    `  push:`,
    `    branches:`,
    `      - ${JSON.stringify(branch)}`,
    `  workflow_dispatch:`,
    ``,
    `concurrency:`,
    `  group: letter-agent-site-\${{ github.ref }}`,
    `  cancel-in-progress: true`,
    ``,
    `permissions:`,
    `  contents: read`,
    ``,
    `jobs:`,
    `  deploy:`,
    `    name: Build & Deploy Agent Site`,
    `    runs-on: ubuntu-latest`,
    `    steps:`,
    setupSteps.join("\n\n"),
    ``,
  ].join("\n");
}

export async function hasGithubActionWorkflow(rootDir: string): Promise<boolean> {
  return fileExists(path.join(rootDir, GITHUB_WORKFLOW_REL_PATH));
}

/**
 * Idempotently writes `.github/workflows/letter-agent-site.yml` to `rootDir`.
 * Leaves an existing modified workflow untouched unless `force` is true.
 */
export async function writeGithubActionWorkflow(
  rootDir: string,
  options: WriteGithubActionWorkflowOptions = {},
): Promise<WriteGithubActionWorkflowResult> {
  const branch = options.branch ? options.branch.trim() : await detectDefaultBranch(rootDir);
  if (!isValidBranchName(branch)) {
    throw new Error(`Invalid branch name: ${options.branch}`);
  }
  const packageManager = options.packageManager ?? (await detectPackageManager(rootDir));
  const declaredPm = await readPackageManagerField(rootDir);
  const content = renderGithubActionWorkflow({
    branch,
    packageManager,
    hasPackageManagerField: declaredPm === packageManager,
  });

  const outPath = path.join(rootDir, GITHUB_WORKFLOW_REL_PATH);
  const existing = await readTextIfExists(outPath);

  if (existing !== null) {
    if (existing === content) {
      return {
        path: outPath,
        relativePath: GITHUB_WORKFLOW_REL_PATH,
        status: "unchanged",
        branch,
        packageManager,
      };
    }
    if (!options.force) {
      return {
        path: outPath,
        relativePath: GITHUB_WORKFLOW_REL_PATH,
        status: "exists",
        branch,
        packageManager,
      };
    }
    await writeFile(outPath, content, "utf8");
    return {
      path: outPath,
      relativePath: GITHUB_WORKFLOW_REL_PATH,
      status: "updated",
      branch,
      packageManager,
    };
  }

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, content, "utf8");
  return {
    path: outPath,
    relativePath: GITHUB_WORKFLOW_REL_PATH,
    status: "created",
    branch,
    packageManager,
  };
}
