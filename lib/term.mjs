// The terminal: what it can show (colour, Unicode, live redraws), Letter's palette and shapes, the opening glyph,
// the shape meter, and the prompts. Output only ever adds lines unless stdout is an interactive terminal.

export const COLORS = Object.freeze({
  peach: "#EE724A",
  brand: "#6BACDF", // navy brand-text on the dark surface: prompts and links
  ok: "#22C373", // app green (rising)
  bad: "#ED4042", // app red (falling)
  warn: "#E89D00",
  grey: "#A1A1A1", // secondary text; meets contrast on the dark surface
  mint: "#9AF2E0", // a cited answer's shape
  icy: "#9CD1F5",
  peri: "#A9C0FF",
  ink: "#F5F5F5",
});

const BASIC = { peach: 91, brand: 94, ok: 32, bad: 31, warn: 33, grey: 90, mint: 96, icy: 96, peri: 94, ink: 97 };

// Codex settings people export in their shell profile (CODEX_HOME is common): set in a person's own terminal too.
const CODEX_PROFILE_VARS = new Set(["CODEX_HOME", "CODEX_API_KEY"]);

/** Coding agents that run commands without a person at the keyboard. */
export function agentName(env = process.env) {
  if (env.CLAUDECODE) return "claude-code";
  const keys = Object.keys(env);
  // Codex sets its own CODEX_* (CODEX_SANDBOX, CODEX_SANDBOX_NETWORK_DISABLED) on the commands it runs.
  if (keys.some((k) => k.startsWith("CODEX_") && !CODEX_PROFILE_VARS.has(k))) return "codex";
  // Cursor's own terminal sets CURSOR_TRACE_ID for people too; any other CURSOR_* means its agent.
  if (keys.some((k) => k.startsWith("CURSOR_") && k !== "CURSOR_TRACE_ID")) return "cursor";
  if (keys.some((k) => k.startsWith("WINDSURF_"))) return "windsurf";
  return null;
}

export function isCi(env = process.env) {
  return Boolean(env.CI) && env.CI !== "0" && env.CI !== "false";
}

/** Whether Unicode shapes are safe to print: everywhere but the Linux console and old Windows consoles. */
export function unicodeSafe(env = process.env, platform = process.platform) {
  if (env.LETTER_ASCII === "1") return false;
  if (platform !== "win32") return env.TERM !== "linux";
  return Boolean(
    env.WT_SESSION ||
      env.TERMINUS_SUBLIME ||
      env.ConEmuTask === "{cmd::Cmder}" ||
      env.TERM_PROGRAM === "vscode" ||
      env.TERM === "xterm-256color" ||
      env.TERM === "alacritty" ||
      env.TERMINAL_EMULATOR === "JetBrains-JediTerm",
  );
}

/** 0 none, 1 sixteen colours, 2 256 colours, 3 truecolor. FORCE_COLOR wins over NO_COLOR, as in Node. */
export function colorLevel(env = process.env, isTTY = false, platform = process.platform) {
  if ("FORCE_COLOR" in env) {
    const v = String(env.FORCE_COLOR).toLowerCase();
    if (v === "0" || v === "false") return 0;
    if (v === "2") return 2;
    if (v === "3") return 3;
    return 1;
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return 0;
  if (!isTTY || env.TERM === "dumb") return 0;
  if (/truecolor|24bit/i.test(env.COLORTERM || "") || env.WT_SESSION) return 3;
  if (/iTerm|WezTerm|vscode|ghostty|Apple_Terminal/i.test(env.TERM_PROGRAM || "")) {
    return env.TERM_PROGRAM === "Apple_Terminal" ? 2 : 3;
  }
  if (/256/.test(env.TERM || "")) return 2;
  if (platform === "win32") return 3; // Windows 10+ conhost and Terminal take truecolor
  return 1;
}

function hexRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgb256([r, g, b]) {
  if (r === g && g === b) return r < 8 ? 16 : r > 248 ? 231 : Math.round(((r - 8) / 247) * 24) + 232;
  const q = (v) => Math.round((v / 255) * 5);
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

/**
 * The terminal one command writes to. `live` means redraws in place (spinners, the meter, the menu): only on an
 * interactive terminal that isn't dumb, never in CI, never with --json or --quiet.
 */
// Whole plain lines go through console.log / console.error, so a caller that captures the console (tests, an
// embedding tool) sees them; partial writes and cursor control go straight to the stream.
function consoleStream(stream, method) {
  return {
    get isTTY() {
      return stream.isTTY;
    },
    write(s) {
      if (s.endsWith("\n") && !s.includes("\x1b[") && !s.includes("\r")) console[method](s.slice(0, -1));
      else stream.write(s);
    },
  };
}

export function createTerm({ stdout = consoleStream(process.stdout, "log"), stderr = consoleStream(process.stderr, "error"), stdin = process.stdin, env = process.env, platform = process.platform, json = false, quiet = false, tty } = {}) {
  const outTTY = tty ?? Boolean(stdout?.isTTY);
  const inTTY = tty ?? Boolean(stdin?.isTTY);
  const level = colorLevel(env, outTTY, platform);
  const unicode = unicodeSafe(env, platform);
  const live = outTTY && env.TERM !== "dumb" && !isCi(env) && !json && !quiet;
  // With --json, stdout carries one JSON object; the human lines go to stderr.
  const humanOut = json ? stderr : stdout;

  const fg = (name, s) => {
    if (!level) return s;
    const hex = COLORS[name];
    if (level === 3) {
      const [r, g, b] = hexRgb(hex);
      return `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
    }
    if (level === 2) return `\x1b[38;5;${rgb256(hexRgb(hex))}m${s}\x1b[39m`;
    return `\x1b[${BASIC[name]}m${s}\x1b[39m`;
  };
  const bg = (name, s) => {
    if (level < 2) return s;
    const hex = COLORS[name];
    if (level === 3) {
      const [r, g, b] = hexRgb(hex);
      return `\x1b[48;2;${r};${g};${b}m${s}\x1b[49m`;
    }
    return `\x1b[48;5;${rgb256(hexRgb(hex))}m${s}\x1b[49m`;
  };
  const bold = (s) => (level ? `\x1b[1m${s}\x1b[22m` : s);

  const sym = unicode
    ? { ok: "✓", bad: "✗", ask: "?", pointer: "❯", dot: "·", mark: "𝓛", cmd: "⌘" }
    : { ok: "+", bad: "x", ask: "?", pointer: ">", dot: "-", mark: "L", cmd: "Cmd+" };

  const t = {
    level,
    unicode,
    live,
    inTTY,
    outTTY,
    json,
    quiet,
    sym,
    fg,
    bg,
    bold,
    peach: (s) => fg("peach", s),
    brand: (s) => fg("brand", s),
    ok: (s) => fg("ok", s),
    bad: (s) => fg("bad", s),
    grey: (s) => fg("grey", s),
    mint: (s) => fg("mint", s),
    /** One human line. Dropped with --quiet. */
    line(s = "") {
      if (quiet) return;
      humanOut.write(`${s}\n`);
    },
    /** A line that survives --quiet: results and the Next line. */
    say(s = "") {
      humanOut.write(`${s}\n`);
    },
    raw(s) {
      humanOut.write(s);
    },
    done(s) {
      t.line(`${t.ok(sym.ok)} ${s}`);
    },
    /** An error: one line, then one `Next:` line. Always on stderr. */
    error(message, next) {
      stderr.write(`${fg("bad", sym.bad)} ${message}\n`);
      if (next) stderr.write(`  ${t.grey("Next:")} ${next}\n`);
    },
    next(s) {
      t.say(`${t.grey("Next:")} ${s}`);
    },
    /** Writes the JSON result (stdout, always, so agents can read it even without --json for exit code 2). */
    printJson(obj) {
      stdout.write(`${JSON.stringify(obj)}\n`);
    },
    // Cursor control; only used when live.
    up(n) {
      if (n > 0) humanOut.write(`\x1b[${n}A`);
    },
    clearLine() {
      humanOut.write("\r\x1b[2K");
    },
    hideCursor() {
      if (live) humanOut.write("\x1b[?25l");
    },
    showCursor() {
      if (live) humanOut.write("\x1b[?25h");
    },
    stdin,
    stdout: humanOut,
  };
  return t;
}

// The Letter glyph: a 4×4 grid of quarter shapes (motion.html), drawn in two lines of half blocks, each cell's top
// and bottom tiles in their own colour. Two tiles of the grid are empty.
const GLYPH_TILES = [
  [0, 0, "peri"], [1, 0, "ink"], [2, 0, "peri"], [3, 0, "icy"],
  [0, 1, "icy"], [1, 1, "icy"], [2, 1, "ink"],
  [1, 2, "ink"], [2, 2, "icy"], [3, 2, "icy"],
  [0, 3, "icy"], [1, 3, "peri"], [2, 3, "ink"], [3, 3, "peri"],
];

/** The glyph's two lines; `shown` limits which tiles are drawn (for the assemble). */
export function glyphLines(t, shown = null) {
  const at = new Map(GLYPH_TILES.map(([c, r, color], i) => [`${c},${r}`, shown && !shown.has(i) ? null : color]));
  const lines = [];
  for (let pair = 0; pair < 2; pair++) {
    let s = "";
    for (let c = 0; c < 4; c++) {
      const top = at.get(`${c},${pair * 2}`) ?? null;
      const bottom = at.get(`${c},${pair * 2 + 1}`) ?? null;
      if (top && bottom) s += t.bg(bottom, t.fg(top, "▀"));
      else if (top) s += t.fg(top, "▀");
      else if (bottom) s += t.fg(bottom, "▄");
      else s += " ";
    }
    lines.push(s);
  }
  return lines;
}

/**
 * The opening: on a live truecolor/256 terminal the glyph assembles once (3 frames, under 200 ms) beside the first
 * line; otherwise the first line alone, with the peach mark.
 */
export async function opening(t, first, second, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const firstLine = `${t.peach(t.sym.mark)} ${first}`;
  if (!t.live || !t.unicode || t.level < 2) {
    t.line(firstLine);
    if (second) t.line(`  ${t.grey(second)}`);
    return;
  }
  const order = [0, 5, 10, 3, 12, 7, 1, 9, 13, 4, 2, 11, 6, 8];
  const frames = [new Set(order.slice(0, 5)), new Set(order.slice(0, 10)), null];
  for (let f = 0; f < frames.length; f++) {
    const [a, b] = glyphLines(t, frames[f]);
    if (f > 0) {
      t.up(2);
    }
    t.clearLine();
    t.raw(`${a}  ${firstLine}\n`);
    t.clearLine();
    t.raw(`${b}  ${second ? t.grey(second) : ""}\n`);
    if (f < frames.length - 1) await sleep(60);
  }
}

// One shape per answer, by question: mint when the site is cited, grey (and hollow, so it differs by more than
// colour) when not. Pending slots are a dim dot.
const SHAPES = ["●", "◆", "■", "◖"];
const HOLLOW = ["○", "◇", "□", "◌"];

export const ENGINE_NAMES = Object.freeze({ chatgpt: "ChatGPT", claude: "Claude", perplexity: "Perplexity" });

export function engineName(id) {
  return ENGINE_NAMES[id] || String(id);
}

/**
 * The shape meter: one row per assistant, one shape per answer as it lands. Live, it redraws in place; otherwise it
 * adds one line per assistant when its answers are all in (and the rest at the end).
 */
export function createMeter(t, { engines, perEngine, questionIds }) {
  const rows = engines.map((e) => ({ engine: e, cells: new Array(perEngine).fill(null), printed: false }));
  const index = new Map(questionIds.map((id, i) => [id, i]));
  const width = Math.max(...engines.map((e) => engineName(e).length), 6) + 2;
  let drawn = 0;

  const cell = (state, i) => {
    if (state === null) return t.grey(t.unicode ? "·" : ".");
    if (!t.unicode) return state ? t.mint("+") : t.grey("-");
    return state ? t.mint(SHAPES[i % SHAPES.length]) : t.grey(HOLLOW[i % HOLLOW.length]);
  };
  const countOf = (row) => row.cells.filter((c) => c !== null).length;
  const citedOf = (row) => row.cells.filter((c) => c === true).length;
  const rowText = (row) => {
    const n = countOf(row);
    const cited = citedOf(row);
    const tail = n === 0 ? "" : ` ${t.grey(t.sym.dot)} ${cited ? t.mint(`${cited} cited`) : t.grey("0 cited")}`;
    return `  ${engineName(row.engine).padEnd(width)}${row.cells.map(cell).join(" ")}  ${n}/${perEngine}${tail}`;
  };
  const plainRow = (row) => {
    const n = countOf(row);
    return `${engineName(row.engine)} ${n}/${perEngine} ${t.sym.dot} cited on ${citedOf(row)}`;
  };

  function draw() {
    if (!t.live) return;
    if (drawn) t.up(drawn);
    for (const row of rows) {
      t.clearLine();
      t.raw(`${rowText(row)}\n`);
    }
    drawn = rows.length;
  }

  return {
    start() {
      if (t.live) {
        t.hideCursor();
        draw();
      }
    },
    /** Takes every answer landed so far; draws what changed. */
    update(answers) {
      let changed = false;
      const slot = new Map(rows.map((r) => [r.engine, 0]));
      for (const a of answers) {
        const row = rows.find((r) => r.engine === a.engine);
        if (!row) continue;
        let i = index.get(a.questionId);
        if (i === undefined || i >= perEngine) i = slot.get(a.engine);
        slot.set(a.engine, (slot.get(a.engine) ?? 0) + 1);
        if (i >= perEngine) continue;
        const v = Boolean(a.cited);
        if (row.cells[i] !== v) {
          row.cells[i] = v;
          changed = true;
        }
      }
      if (t.live) {
        if (changed) draw();
        return;
      }
      for (const row of rows) {
        if (!row.printed && countOf(row) >= perEngine) {
          row.printed = true;
          t.line(plainRow(row));
        }
      }
    },
    /** Ends the meter: live, it stays on screen; plain, the unfinished rows print now. */
    stop() {
      if (t.live) {
        draw();
        t.showCursor();
        return;
      }
      for (const row of rows) {
        if (!row.printed) {
          row.printed = true;
          t.line(plainRow(row));
        }
      }
    },
  };
}

/**
 * One step line for work that takes a while. Live, it is a spinner redrawn in place, cleared by stop(); otherwise
 * each step prints once as a plain line (unless `plain: false`). `text` may be a function, read on every redraw.
 */
export function createSpinner(t, { intervalMs = 100 } = {}) {
  const frames = t.unicode ? ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] : ["-", "\\", "|", "/"];
  let text = null;
  let at = 0;
  let timer = null;
  const draw = () => {
    if (text === null) return;
    t.clearLine();
    t.raw(`${t.brand(frames[at++ % frames.length])} ${typeof text === "function" ? text() : text}`);
  };
  return {
    set(next, { plain = true } = {}) {
      text = next;
      if (!t.live) {
        if (plain) t.line(`  ${t.grey(typeof next === "function" ? next() : next)}`);
        return;
      }
      if (!timer) {
        t.hideCursor();
        timer = setInterval(draw, intervalMs);
        timer.unref?.();
      }
      draw();
    },
    stop() {
      text = null;
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      t.clearLine();
      t.showCursor();
    },
  };
}

export class Interrupted extends Error {
  constructor() {
    super("Interrupted");
    this.name = "Interrupted";
  }
}

/** Reads keys in raw mode until `onKey` returns a value other than undefined. Ctrl-C rejects with Interrupted. */
function readKeys(stdin, onKey) {
  return new Promise((resolve, reject) => {
    const wasRaw = Boolean(stdin.isRaw);
    if (typeof stdin.setRawMode === "function") stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (fn) => {
      stdin.off("data", onData);
      if (typeof stdin.setRawMode === "function") stdin.setRawMode(wasRaw);
      stdin.pause();
      fn();
    };
    const onData = (chunk) => {
      if (chunk === "\u0003") return finish(() => reject(new Interrupted()));
      const v = onKey(chunk);
      if (v !== undefined) finish(() => resolve(v));
    };
    stdin.on("data", onData);
  });
}

/**
 * A choice: arrow keys or 1–n, Enter takes the highlighted one (the first by default). Live terminals only; the
 * caller handles everyone else.
 */
export async function select(t, question, choices) {
  let at = 0;
  const label = (c) => (t.unicode ? c : c.replace("⌘", t.sym.cmd));
  const render = (first) => {
    if (!first) t.up(choices.length + 1);
    t.clearLine();
    t.raw(`${t.brand(t.sym.ask)} ${t.bold(question)} ${t.grey(`(1-${choices.length}, Enter)`)}\n`);
    choices.forEach((c, i) => {
      t.clearLine();
      t.raw(i === at ? `  ${t.brand(t.sym.pointer)} ${t.bold(label(c))}\n` : `    ${label(c)}\n`);
    });
  };
  t.hideCursor();
  render(true);
  try {
    const picked = await readKeys(t.stdin, (key) => {
      if (key === "\r" || key === "\n") return at;
      const n = Number(key);
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) {
        at = n - 1;
        return at;
      }
      if (key === "\u001b[A" || key === "k") at = (at + choices.length - 1) % choices.length;
      else if (key === "\u001b[B" || key === "j" || key === "\t") at = (at + 1) % choices.length;
      else return undefined;
      render(false);
      return undefined;
    });
    // Collapse to one line: the question and the answer.
    t.up(choices.length + 1);
    for (let i = 0; i <= choices.length; i++) {
      t.clearLine();
      t.raw("\n");
    }
    t.up(choices.length + 1);
    t.clearLine();
    t.raw(`${t.brand(t.sym.ask)} ${question} ${t.brand(label(choices[picked]))}\n`);
    return picked;
  } finally {
    t.showCursor();
  }
}

/** readKeys for a prompt that waits on the same line: Ctrl-C ends that line first, so "Stopped" starts its own. */
async function readLineKeys(t, onKey) {
  try {
    return await readKeys(t.stdin, onKey);
  } catch (err) {
    if (err instanceof Interrupted) t.raw("\n");
    throw err;
  }
}

/** (Y/n): Enter or y is yes. */
export async function confirm(t, question, { defaultYes = true } = {}) {
  t.raw(`${t.brand(t.sym.ask)} ${question} ${t.grey(defaultYes ? "(Y/n)" : "(y/N)")} `);
  const yes = await readLineKeys(t, (key) => {
    if (key === "\r" || key === "\n") return defaultYes;
    if (/^y$/i.test(key)) return true;
    if (/^n$/i.test(key)) return false;
    return undefined;
  });
  t.raw(`${yes ? "Yes" : "No"}\n`);
  return yes;
}

// Arrow keys, Home, F1 and the like: escape sequences, which are never typed text.
const ESCAPE_SEQ = /\u001b(?:\[[0-9;?]*[ -\/]*[@-~]|O.|.)?/g;

/** One line of text, Enter to finish. */
export async function ask(t, question, { hint = "" } = {}) {
  t.raw(`${t.brand(t.sym.ask)} ${question} ${hint ? t.grey(hint) : ""}`);
  let value = "";
  return readLineKeys(t, (key) => {
    for (const ch of key.replace(ESCAPE_SEQ, "")) {
      if (ch === "\r" || ch === "\n") {
        t.raw("\n");
        return value.trim();
      }
      if (ch === "\u007f" || ch === "\b") {
        if (value) {
          value = value.slice(0, -1);
          t.raw("\b \b");
        }
      } else if (ch >= " " && ch !== "\u001b") {
        value += ch;
        t.raw(ch);
      }
    }
    return undefined;
  });
}

/** Calls `onEnter` each time Enter is pressed, until the returned stop() is called. Ctrl-C calls onInterrupt. */
export function onEnterKey(stdin, onEnter, onInterrupt) {
  if (!stdin?.isTTY) return () => {};
  const wasRaw = Boolean(stdin.isRaw);
  if (typeof stdin.setRawMode === "function") stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  const onData = (chunk) => {
    if (chunk === "\u0003") onInterrupt?.();
    else if (chunk.includes("\r") || chunk.includes("\n")) onEnter();
  };
  stdin.on("data", onData);
  return () => {
    stdin.off("data", onData);
    if (typeof stdin.setRawMode === "function") stdin.setRawMode(wasRaw);
    stdin.pause();
  };
}
