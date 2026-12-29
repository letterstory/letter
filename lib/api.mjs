// Letter's visibility API (CONTRACT.md), the CLI's exit codes, and the small state kept in ~/.letter.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAtomic } from "./visibility-file.mjs";

export const EXIT = Object.freeze({ ok: 0, error: 1, needs: 2, limit: 3, unreachable: 4, offline: 5, interrupted: 130 });

let cachedVersion;
export function cliVersion() {
  if (cachedVersion) return cachedVersion;
  try {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    cachedVersion = JSON.parse(readFileSync(pkgPath, "utf8")).version;
  } catch {
    cachedVersion = "0.0.0";
  }
  return cachedVersion;
}

/** A run id for this command, printed on every error; replaced by the server's once a check starts. */
export function localRunId() {
  return `lr_${randomBytes(5).toString("hex")}`;
}

/** An error the CLI prints as one line plus one `Next:` line, and exits with `exit`. */
export class CliError extends Error {
  constructor({ code = "error", message, next = null, exit = EXIT.error, line = null, data = null }) {
    super(message);
    this.code = code;
    this.next = next;
    this.exit = exit;
    this.line = line;
    this.data = data;
  }
}

const NETWORK_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

function isNetworkError(err) {
  if (!err) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  const code = err.code || err.cause?.code;
  if (code && NETWORK_CODES.has(code)) return true;
  return err instanceof TypeError && /fetch failed/i.test(err.message);
}

/**
 * The line that answers "Production URL?". It carries --focus: `init --url` without it is 0.9's Agent Site init,
 * which never asks the four choices.
 */
export function initUrlHint(focus, appDir = null) {
  return `letter init --focus ${focus || "found"} --url https://your-site.com${appDir ? ` --app ${appDir}` : ""}`;
}

/**
 * A server's `letter init --url …` with no --focus (older servers send it as is) gets the focus in play, and the
 * --app folder when one was chosen, so following it writes the file in the same place.
 */
export function withFocus(next, focus, appDir = null) {
  if (typeof next !== "string" || !/^(?:npx\s+\S+\s+|letter\s+)init\b/.test(next.trim())) return next;
  if (!/--url\b|\shttps?:\/\//.test(next)) return next;
  let out = next;
  if (!/--focus\b/.test(out)) out = out.replace(/\binit\b/, `init --focus ${focus || "found"}`);
  if (appDir && !/--app\b/.test(out)) out = `${out.trimEnd()} --app ${appDir}`;
  return out;
}

/** Maps a contract error to its exit code and the line to run next. */
export function errorFromResponse(status, payload, { fallbackNext = "letter status", focus = null, appDir = null } = {}) {
  const e = payload && typeof payload.error === "object" && payload.error ? payload.error : null;
  const code = e?.code || (status === 401 ? "unauthorized" : status === 429 ? "limit" : status === 426 ? "old_client" : status === 404 ? "not_found" : "error");
  const serverNext = withFocus(e?.next || null, focus, appDir);
  const message = (e?.message || (typeof payload?.error === "string" ? payload.error : "") || `Letter answered ${status}`).split("\n")[0];
  switch (code) {
    case "limit":
      return new CliError({ code, message, next: serverNext || "letter login", exit: EXIT.limit });
    case "unreachable":
    case "private_url":
      return new CliError({ code, message, next: serverNext || initUrlHint(focus, appDir), exit: EXIT.unreachable });
    case "needs_production_url":
      return new CliError({ code, message, next: serverNext || initUrlHint(focus, appDir), exit: EXIT.needs });
    case "old_client":
      return new CliError({ code, message: "Update: npx @letterstory/letter@latest", next: "npx @letterstory/letter@latest init", exit: EXIT.error });
    case "unauthorized":
      return new CliError({ code, message: message || "Not signed in", next: serverNext || "letter login", exit: EXIT.error });
    case "invalid_file":
      return new CliError({ code, message, next: serverNext || "fix letter.visibility.json, then letter status", exit: EXIT.error, line: e?.line ?? null });
    case "check_off":
      return new CliError({ code, message, next: serverNext || "letter status", exit: EXIT.ok });
    case "not_found":
      return new CliError({ code, message: "This Letter doesn't have that yet", next: serverNext || "npx @letterstory/letter@latest", exit: EXIT.error });
    default:
      return new CliError({ code, message, next: serverNext || fallbackNext, exit: EXIT.error });
  }
}

/**
 * One JSON call to the app. Sends `x-letter-client` always and the bearer token when signed in. Network failures
 * are exit 5 (offline); contract errors map through errorFromResponse.
 */
export async function apiCall(ctx, method, pathname, { body, headers = {}, timeoutMs = 30_000, auth = true, fallbackNext } = {}) {
  const fetchImpl = ctx.fetchImpl || globalThis.fetch;
  const h = {
    accept: "application/json",
    "x-letter-client": `letter-cli/${cliVersion()}`,
    ...headers,
  };
  if (body !== undefined) h["content-type"] = "application/json";
  if (auth && ctx.token) h.authorization = `Bearer ${ctx.token}`;
  if (ctx.telemetryOff) h["x-letter-telemetry"] = "off";
  let res;
  try {
    res = await fetchImpl(`${ctx.apiUrl}${pathname}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (isNetworkError(err)) {
      throw new CliError({ code: "offline", message: `Can't reach ${new URL(ctx.apiUrl).host}`, next: "check your connection (HTTPS_PROXY is honoured), then run it again", exit: EXIT.offline });
    }
    throw err;
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw errorFromResponse(res.status, payload, { fallbackNext, focus: ctx.focus ?? null, appDir: ctx.appDir ?? null });
  return { status: res.status, data: payload ?? {} };
}

// ~/.letter/state.json (0600): the pending device login, anonymous claim tokens by host, which trust lines were
// shown, and the last run id. Credentials stay in config.json, written by `letter login`.

export async function readState(configDir) {
  try {
    const s = JSON.parse(await readFile(path.join(configDir, "state.json"), "utf8"));
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

export async function writeState(configDir, state) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(configDir, 0o700).catch(() => {});
  await writeAtomic(path.join(configDir, "state.json"), `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

export async function updateState(configDir, fn) {
  const state = await readState(configDir);
  const next = (await fn(state)) ?? state;
  await writeState(configDir, next);
  return next;
}
