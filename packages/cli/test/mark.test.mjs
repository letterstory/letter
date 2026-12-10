import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { colorMode, drawMark, fit, pixels, render } from "../lib/mark.mjs";

const SIZE = 12;
const GAP = 3;
const grid = pixels(SIZE, GAP, [1, 1, 1, 1]);
// Shape i's own SIZE×SIZE square, true where it is drawn.
const square = (i) =>
  grid.map((row) => row.slice(i * (SIZE + GAP), i * (SIZE + GAP) + SIZE).map((p) => p === i));
const at = (i, x, y) => square(i)[y][x];

test("the circle is round and whole", () => {
  const s = square(0);
  assert.ok(at(0, 6, 6));
  assert.ok(!at(0, 0, 0) && !at(0, 11, 0) && !at(0, 0, 11) && !at(0, 11, 11));
  assert.deepEqual(s, s.toReversed(), "symmetric top to bottom");
  assert.deepEqual(
    s,
    s.map((row) => row.toReversed()),
    "symmetric left to right",
  );
});

test("the flag is notched at the bottom and stops short of it", () => {
  assert.ok(at(1, 0, 4) && at(1, 11, 4), "full width near the top");
  assert.ok(!at(1, 6, 9), "notch in the middle");
  assert.ok(at(1, 2, 8) && at(1, 9, 8), "a foot either side");
  assert.ok(
    square(1)[11].every((p) => !p),
    "bottom row empty",
  );
});

test("the three-quarter circle is missing its bottom-right quarter", () => {
  for (let y = 7; y < SIZE; y++) for (let x = 7; x < SIZE; x++) assert.ok(!at(2, x, y));
  assert.ok(at(2, 3, 3) && at(2, 9, 4) && at(2, 4, 9));
});

test("the rounded square is filled but for its corners", () => {
  assert.ok(!at(3, 0, 0) && !at(3, 11, 11));
  assert.ok(at(3, 1, 1) && at(3, 6, 0) && at(3, 0, 6) && at(3, 11, 6));
});

test("nothing is drawn before a shape starts growing", () => {
  assert.ok(pixels(SIZE, GAP, [0, 0, 0, 0]).every((row) => row.every((p) => p === -1)));
  const half = pixels(SIZE, GAP, [0.5, 0, 0, 0]).flat();
  assert.ok(half.includes(0) && !half.includes(1));
});

test("the row fits the terminal, or isn't drawn", () => {
  assert.equal(fit(80).size, 12);
  assert.equal(fit(50).size, 8);
  assert.equal(fit(30).size, 4);
  assert.equal(fit(20), undefined);
  for (const columns of [80, 59, 58, 40, 39, 21]) {
    const { size, gap } = fit(columns);
    const width = Math.max(...render({ size, gap, scales: [1, 1, 1, 1], mode: "none" }).map((l) => l.length));
    assert.ok(width <= columns, `${width} columns at ${columns}`);
  }
});

test("colour follows FORCE_COLOR, NO_COLOR, TERM and COLORTERM", () => {
  const tty = { isTTY: true };
  const pipe = { isTTY: false };
  assert.equal(colorMode(tty, { NO_COLOR: "1", COLORTERM: "truecolor" }), "none");
  assert.equal(colorMode(tty, { NO_COLOR: "" }), "256");
  assert.equal(colorMode(tty, { TERM: "dumb" }), "none");
  assert.equal(colorMode(tty, { FORCE_COLOR: "0" }), "none");
  assert.equal(colorMode(tty, { FORCE_COLOR: "false" }), "none");
  assert.equal(colorMode(pipe, {}), "none");
  assert.equal(colorMode(pipe, { FORCE_COLOR: "1" }), "256");
  assert.equal(colorMode(pipe, { FORCE_COLOR: "" }), "256");
  assert.equal(colorMode(tty, { FORCE_COLOR: "1", NO_COLOR: "1" }), "256");
  assert.equal(colorMode(pipe, { FORCE_COLOR: "3" }), "truecolor");
  assert.equal(colorMode(tty, { COLORTERM: "truecolor" }), "truecolor");
  assert.equal(colorMode(tty, { COLORTERM: "24bit" }), "truecolor");
  assert.equal(colorMode(tty, { WT_SESSION: "1" }), "truecolor");
  assert.equal(colorMode(tty, {}), "256");
  const first = (mode) => render({ size: 4, gap: 1, scales: [1, 1, 1, 1], mode })[0];
  assert.match(first("truecolor"), /^ {2}\x1b\[38;2;156;209;245m/);
  assert.match(first("256"), /^ {2}\x1b\[38;5;153m/);
  assert.ok(
    first("truecolor").endsWith("\x1b[0m") && !first("truecolor").includes(" \x1b[0m"),
    "no trailing spaces",
  );
  assert.ok(!first("none").includes("\x1b") && first("none") === first("none").trimEnd());
});

function fakeTerminal({ columns = 80, rows } = {}) {
  return {
    isTTY: true,
    columns,
    rows,
    out: "",
    write(s) {
      this.out += s;
    },
  };
}

function fakeKeyboard() {
  const input = new EventEmitter();
  return Object.assign(input, {
    isTTY: true,
    raw: [],
    setRawMode: (on) => input.raw.push(on),
    resume() {},
    pause() {},
  });
}

// The frames drawn, each the text between two cursor-ups.
const framesOf = (out, rows) => out.split(`\x1b[${rows}A`);

test("on a terminal the shapes grow in one at a time and the cursor comes back", async () => {
  const stream = fakeTerminal();
  const listeners = process.listenerCount("SIGINT");
  await drawMark(stream, { COLORTERM: "truecolor" }, { frameMs: 0, input: null });
  assert.ok(stream.out.startsWith("\n\x1b[?25l"));
  assert.ok(stream.out.endsWith("\x1b[?25h"));
  const frames = framesOf(stream.out, 6);
  assert.ok(frames.length > 10, "many frames");
  for (const frame of frames)
    assert.equal(frame.split("\r\x1b[2K").length - 1, 6, "each frame redraws all 6 rows");
  for (const frame of frames) assert.equal((frame.match(/\n/g) ?? []).length, frame === frames[0] ? 7 : 6);
  const colours = ["156;209;245", "238;114;74", "246;235;167", "200;248;238"];
  const order = colours.map((c) => frames.findIndex((f) => f.includes(c)));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    "shapes appear in order",
  );
  assert.ok(order[0] < order[3], "not all at once");
  const final = render({ size: 12, gap: 3, scales: [1, 1, 1, 1], mode: "truecolor" });
  assert.ok(frames.at(-1).startsWith(final.map((l) => `\r\x1b[2K${l}\n`).join("")), "ends on the whole mark");
  assert.equal(process.listenerCount("SIGINT"), listeners);
});

test("Ctrl+C or a signal mid-animation restores the terminal and exits", async () => {
  for (const [send, code] of [
    [(input) => input.emit("data", Buffer.from([3])), 130],
    [() => process.emit("SIGTERM", "SIGTERM"), 143],
    [() => process.emit("SIGHUP", "SIGHUP"), 129],
  ]) {
    const stream = fakeTerminal();
    const input = fakeKeyboard();
    const exits = [];
    const drawing = drawMark(stream, {}, { frameMs: 5, input, exit: (c) => exits.push(c) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    send(input);
    await drawing;
    assert.deepEqual(exits, [code]);
    assert.deepEqual(input.raw, [true, false], "stdin raw only while drawing");
    assert.equal(stream.out.split("\x1b[?25h").length, 2, "cursor shown once");
    assert.ok(framesOf(stream.out, 6).length < 20, "stopped early");
    assert.equal(input.listenerCount("data"), 0);
  }
});

test("off a terminal, in CI, or on a short terminal it prints once", async () => {
  const cases = [
    [
      {
        isTTY: false,
        out: "",
        write(s) {
          this.out += s;
        },
      },
      {},
    ],
    [fakeTerminal(), { CI: "true" }],
    [fakeTerminal(), { TERM: "dumb" }],
    [fakeTerminal({ rows: 7 }), {}],
  ];
  for (const [stream, env] of cases) {
    await drawMark(stream, env, { frameMs: 0, input: null });
    assert.ok(!stream.out.includes("\x1b[?25l"), JSON.stringify(env));
    assert.equal(stream.out.split("\n").length, 8);
  }
  const animated = fakeTerminal({ rows: 8 });
  await drawMark(animated, { CI: "false" }, { frameMs: 0, input: null });
  assert.ok(animated.out.includes("\x1b[?25l"), "CI=false still animates");
});

test("a terminal narrower than the smallest row gets no mark, and 0 columns counts as unknown", async () => {
  const narrow = fakeTerminal({ columns: 20 });
  await drawMark(narrow, {}, { frameMs: 0, input: null });
  assert.equal(narrow.out, "");
  const unknown = fakeTerminal({ columns: 0 });
  await drawMark(unknown, {}, { frameMs: 0, input: null });
  assert.ok(unknown.out.includes("\x1b[6A"), "full size");
});
