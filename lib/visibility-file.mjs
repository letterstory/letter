// letter.visibility.json: what people decide about their AI visibility (questions, competitors, experiments).
// Results never go in it; they live in the app and in the gitignored .letter/visibility.json.
// Mirrors visibilityFileSchema in the app (src/lib/visibility/schema.ts); the server validates again.

import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const FILE_NAME = "letter.visibility.json";
export const RESULTS_REL = path.join(".letter", "visibility.json");
export const SCHEMA_URL = "https://letter.dev/schemas/visibility.v1.json";
export const MAX_QUESTIONS = 12;
export const MAX_COMPETITORS = 5;

export const FOCUS_IDS = Object.freeze(["found", "visitors", "edit", "agents"]);
/** The four choices, word for word, in the order every door shows them. */
export const FOCUS_CHOICES = Object.freeze([
  "Get found on Google and AI",
  "See who visits",
  "Edit pages with ⌘L",
  "Make my site agent-ready",
]);
export const FOCUS_QUESTION = "What do you want first?";

const KINDS = ["page", "script", "agent_site"];
const METRICS = ["cited_share", "agent_reads", "script_live", "agent_site_live"];
const TOP_KEYS = ["$schema", "version", "project", "site", "focus", "questions", "competitors", "experiments"];
const ITEM_KEYS = {
  questions: ["id", "text", "page"],
  competitors: ["domain", "name"],
  experiments: ["id", "kind", "title", "question", "metric", "check"],
};

export function focusLabel(focus) {
  const i = FOCUS_IDS.indexOf(focus);
  return i >= 0 ? FOCUS_CHOICES[i] : String(focus);
}

/** A fresh file for a site: the person's choice, and the questions the check found (if any). */
export function newFile({ site, focus, questions = [], competitors = [], experiments = [] }) {
  return { $schema: SCHEMA_URL, version: 1, site, focus, questions, competitors, experiments };
}

function ordered(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  // Keys the person added stay, after ours, in their order.
  for (const k of Object.keys(obj)) if (!keys.includes(k) && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/**
 * The file's text: keys in the contract's order, 2-space indentation, one array item per line (so a changed question
 * is a one-line diff), a trailing newline. Arrays keep the order the person left them in.
 */
export function serializeFile(file) {
  const top = ordered(file, TOP_KEYS);
  const lines = ["{"];
  const entries = Object.entries(top);
  entries.forEach(([key, value], i) => {
    const comma = i < entries.length - 1 ? "," : "";
    if (Array.isArray(value) && ITEM_KEYS[key]) {
      if (value.length === 0) {
        lines.push(`  ${JSON.stringify(key)}: []${comma}`);
        return;
      }
      lines.push(`  ${JSON.stringify(key)}: [`);
      value.forEach((item, j) => {
        const itemComma = j < value.length - 1 ? "," : "";
        lines.push(`    ${inlineObject(item && typeof item === "object" ? ordered(item, ITEM_KEYS[key]) : item)}${itemComma}`);
      });
      lines.push(`  ]${comma}`);
      return;
    }
    lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)}${comma}`);
  });
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

function inlineObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return JSON.stringify(value);
  const parts = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  return parts.length ? `{ ${parts.join(", ")} }` : "{}";
}

export class FileError extends Error {
  constructor(message, line) {
    super(line ? `${FILE_NAME} line ${line}: ${message}` : `${FILE_NAME}: ${message}`);
    this.line = line ?? null;
  }
}

/** The 1-based line a JSON parse error points at. */
function parseErrorLine(text, err) {
  const m = String(err?.message || "").match(/line (\d+)/i);
  if (m) return Number(m[1]);
  const pos = String(err?.message || "").match(/position (\d+)/);
  if (pos) return text.slice(0, Number(pos[1])).split("\n").length;
  return null;
}

/** The line a value sits on, found by its text (good enough for refusals; the file is one item per line). */
function lineOf(text, needle, from = 0) {
  const i = text.indexOf(needle, from);
  return i < 0 ? null : text.slice(0, i).split("\n").length;
}

const slug = (prefix) => new RegExp(`^${prefix}_[a-z0-9][a-z0-9-]{0,63}$`);

/** The brand words a question may not contain: the site's name label ("acme" for acme.com) and its domain. */
export function brandWords(site) {
  try {
    const host = new URL(site).hostname.toLowerCase().replace(/^www\./, "");
    const label = host.split(".")[0];
    return [...new Set([host, label].filter((w) => w.length >= 3))];
  } catch {
    return [];
  }
}

/** Parses and checks the file. Throws FileError with the line when it's wrong. */
export function parseFile(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch (err) {
    throw new FileError("not valid JSON", parseErrorLine(text, err));
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new FileError("must be an object", 1);
  const fail = (message, needle) => {
    throw new FileError(message, needle ? lineOf(text, needle) : null);
  };
  if (file.version !== 1) fail("version must be 1", '"version"');
  if (file.project !== undefined && !/^prj_[a-z0-9]{6,32}$/.test(String(file.project))) fail("project looks wrong", '"project"');
  try {
    const u = new URL(String(file.site));
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
  } catch {
    fail("site must be a URL", '"site"');
  }
  if (!FOCUS_IDS.includes(file.focus)) fail(`focus must be one of ${FOCUS_IDS.join(", ")}`, '"focus"');
  for (const key of ["questions", "competitors", "experiments"]) {
    if (!Array.isArray(file[key])) fail(`${key} must be a list`, `"${key}"`);
  }
  if (file.questions.length > MAX_QUESTIONS) fail(`at most ${MAX_QUESTIONS} questions`, '"questions"');
  if (file.competitors.length > MAX_COMPETITORS) fail(`at most ${MAX_COMPETITORS} competitors`, '"competitors"');
  const brand = brandWords(file.site);
  const seen = new Set();
  for (const q of file.questions) {
    const needle = q && typeof q.id === "string" ? `"${q.id}"` : null;
    if (!q || typeof q !== "object") fail("each question must be an object", '"questions"');
    if (!slug("q").test(String(q.id))) fail("question id must look like q_some-slug", needle);
    if (seen.has(q.id)) fail(`question id ${q.id} is used twice`, needle);
    seen.add(q.id);
    const textValue = typeof q.text === "string" ? q.text.trim() : "";
    if (textValue.length < 3 || textValue.length > 200) fail("question text must be 3 to 200 characters", needle);
    const lower = textValue.toLowerCase();
    const word = brand.find((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.]/g, "\\.")}([^a-z0-9]|$)`).test(lower));
    if (word) fail(`a question can't name the brand ("${word}"): buyers ask without it`, needle);
    if (q.page !== undefined && q.page !== null && typeof q.page !== "string") fail("page must be a path or null", needle);
  }
  for (const c of file.competitors) {
    if (!c || typeof c.domain !== "string" || c.domain.trim().length < 3) fail("each competitor needs a domain", '"competitors"');
    if (typeof c.name !== "string" || !c.name.trim()) fail("each competitor needs a name", `"${c.domain}"`);
  }
  for (const e of file.experiments) {
    const needle = e && typeof e.id === "string" ? `"${e.id}"` : '"experiments"';
    if (!e || !slug("exp").test(String(e.id))) fail("experiment id must look like exp_some-slug", needle);
    if (!KINDS.includes(e.kind)) fail(`kind must be one of ${KINDS.join(", ")}`, needle);
    if (!METRICS.includes(e.metric)) fail(`metric must be one of ${METRICS.join(", ")}`, needle);
  }
  return file;
}

export async function readFileAt(dir) {
  const p = path.join(dir, FILE_NAME);
  let text;
  try {
    text = await readFile(p, "utf8");
  } catch {
    return null;
  }
  return { path: p, text, file: parseFile(text) };
}

export async function readResults(dir) {
  try {
    return JSON.parse(await readFile(path.join(dir, RESULTS_REL), "utf8"));
  } catch {
    return null;
  }
}

/** Writes a file all at once: a temp file beside it, then a rename. */
export async function writeAtomic(p, text, mode) {
  await mkdir(path.dirname(p), { recursive: true });
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(tmp, text, mode ? { mode, flag: "wx" } : { flag: "wx" });
  try {
    if (mode) await chmod(tmp, mode);
    await rename(tmp, p);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

const IGNORE_RE = /^\/?\.letter\/?$/m;

/** The .gitignore text with `.letter/` added, or null when it's already there. */
export function gitignoreWithLetter(current) {
  if (IGNORE_RE.test(current)) return null;
  return `${current}${current.endsWith("\n") || current === "" ? "" : "\n"}.letter/\n`;
}

/** The .gitignore text without the `.letter/` line, or null when it isn't there. */
export function gitignoreWithoutLetter(current) {
  if (!IGNORE_RE.test(current)) return null;
  return current.replace(/^\/?\.letter\/?\r?\n?/m, "");
}

/** A line diff (LCS), as `+ ` / `- ` / `  ` lines. Small files only. */
export function lineDiff(before, after) {
  const a = before ? before.replace(/\n$/, "").split("\n") : [];
  const b = after.replace(/\n$/, "").split("\n");
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(`  ${a[i]}`);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push(`- ${a[i++]}`);
    } else {
      out.push(`+ ${b[j++]}`);
    }
  }
  while (i < n) out.push(`- ${a[i++]}`);
  while (j < m) out.push(`+ ${b[j++]}`);
  return out;
}
