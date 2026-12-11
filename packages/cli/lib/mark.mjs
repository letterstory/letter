// The Letter mark (public/letterstory-mark.svg in letterstory/letterstory) laid out as one row: its
// four shapes in reading order, each in its own 177-unit square of the mark's 354 viewBox. The paths
// are the SVG's, verbatim, moved into their square.
//
// Drawn with half blocks: a character is two square pixels, top and bottom, so a shape `size` pixels
// wide is `size` columns by `size / 2` rows.

const UNIT = 177;
const SAMPLES = 4;

export const SHAPES = [
  { color: "#9CD1F5", ...circle(88.5, 88.5, 88.5) },
  {
    color: "#EE724A",
    ...path(
      "M321.818 0C339.592 0 354 14.4083 354 32.1818V102.19C354 130.443 320.199 144.983 299.687 125.555L287.269 113.792C274.808 101.989 255.277 102.042 242.88 113.913L231.44 124.869C210.974 144.467 177 129.961 177 101.625V32.1818C177 14.4083 191.408 0 209.182 0L321.818 0Z",
      -UNIT,
      0,
    ),
  },
  {
    color: "#F6EBA7",
    ...path(
      "M177 265.5C177 247.996 171.81 230.886 162.085 216.332C152.361 201.778 138.539 190.435 122.368 183.737C106.196 177.038 88.4019 175.286 71.2346 178.701C54.0672 182.115 38.2981 190.544 25.9211 202.921C13.5442 215.298 5.11536 231.067 1.70056 248.235C-1.71423 265.402 0.038367 283.196 6.73672 299.367C13.4351 315.539 24.7783 329.361 39.3321 339.085C53.8858 348.81 70.9964 354 88.5001 354L88.5001 265.5H177Z",
      0,
      -UNIT,
    ),
  },
  { color: "#C8F8EE", ...roundedSquare(32.1818) },
];

function circle(cx, cy, r) {
  return { center: [cx, cy], inside: (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r };
}

function roundedSquare(r) {
  const c = UNIT / 2;
  return {
    center: [c, c],
    inside(x, y) {
      if (x < 0 || y < 0 || x > UNIT || y > UNIT) return false;
      const dx = Math.max(r - x, x - (UNIT - r), 0);
      const dy = Math.max(r - y, y - (UNIT - r), 0);
      return dx * dx + dy * dy <= r * r;
    },
  };
}

// An absolute M/L/H/V/C/Z path, flattened to a polygon and moved by (dx, dy). Even-odd fill.
function path(d, dx, dy) {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g);
  const points = [];
  let x = 0;
  let y = 0;
  let command = "";
  for (let i = 0; i < tokens.length; ) {
    if (/^[A-Za-z]$/.test(tokens[i])) command = tokens[i++];
    else if (command === "" || command === "Z") throw new Error(`Bad path at token ${i}`);
    if (!"MLHVCZ".includes(command)) throw new Error(`Unsupported path command: ${command}`);
    if (command === "Z") continue;
    const n = () => Number(tokens[i++]);
    if (command === "M" || command === "L") [x, y] = [n(), n()];
    else if (command === "H") x = n();
    else if (command === "V") y = n();
    else if (command === "C") {
      const [x1, y1, x2, y2, x3, y3] = [n(), n(), n(), n(), n(), n()];
      for (let t = 1 / 16; t < 1; t += 1 / 16) {
        const u = 1 - t;
        points.push([
          u ** 3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
          u ** 3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3,
        ]);
      }
      [x, y] = [x3, y3];
    }
    points.push([x, y]);
  }
  const polygon = points.map(([px, py]) => [px + dx, py + dy]);
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  return {
    center: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2],
    inside(px, py) {
      let hit = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
      }
      return hit;
    },
  };
}

// Which shape covers each pixel (-1 for none), each shape grown to `scales[i]` around its own centre.
export function pixels(size, gap, scales) {
  const width = SHAPES.length * size + (SHAPES.length - 1) * gap;
  const grid = Array.from({ length: size }, () => new Array(width).fill(-1));
  SHAPES.forEach(({ center: [cx, cy], inside }, i) => {
    const scale = scales[i];
    if (!(scale > 0)) return;
    const left = i * (size + gap);
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        let hits = 0;
        for (let j = 0; j < SAMPLES; j++) {
          for (let k = 0; k < SAMPLES; k++) {
            const x = ((px + (k + 0.5) / SAMPLES) / size) * UNIT;
            const y = ((py + (j + 0.5) / SAMPLES) / size) * UNIT;
            if (inside(cx + (x - cx) / scale, cy + (y - cy) / scale)) hits++;
          }
        }
        if (hits * 2 >= SAMPLES * SAMPLES) grid[py][left + px] = i;
      }
    }
  });
  return grid;
}

// "truecolor", "256" or "none". FORCE_COLOR wins over NO_COLOR, as in Node.
export function colorMode(stream, env) {
  const force = env.FORCE_COLOR;
  if (force === "0" || force === "false") return "none";
  if (force === undefined && (env.NO_COLOR || env.TERM === "dumb" || !stream.isTTY)) return "none";
  if (force === "3" || /^(truecolor|24bit)$/i.test(env.COLORTERM ?? "") || env.WT_SESSION) return "truecolor";
  return "256";
}

function ink(hex, mode) {
  if (mode === "none") return "";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  if (mode === "truecolor") return `\x1b[38;2;${r};${g};${b}m`;
  const level = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  return `\x1b[38;5;${16 + 36 * level(r) + 6 * level(g) + level(b)}m`;
}

// The row as text lines, `indent` columns in.
export function render({ size, gap, scales, mode, indent = 2 }) {
  const grid = pixels(size, gap, scales);
  const lines = [];
  for (let row = 0; row < size; row += 2) {
    let line = " ".repeat(indent);
    let current = -1;
    grid[row].forEach((top, x) => {
      const bottom = grid[row + 1][x];
      const shape = top >= 0 ? top : bottom;
      if (shape < 0) {
        line += " ";
        return;
      }
      if (shape !== current) line += ink(SHAPES[shape].color, mode);
      current = shape;
      line += top >= 0 && bottom >= 0 ? "█" : top >= 0 ? "▀" : "▄";
    });
    lines.push(line.trimEnd() + (current >= 0 && mode !== "none" ? "\x1b[0m" : ""));
  }
  return lines;
}

// The largest size that fits `columns`: 12 pixels a shape (6 rows), else 8, else 4; none below 21.
export function fit(columns, indent = 2) {
  const size = [12, 8, 4].find((s) => indent + 4 * s + 3 * (s / 4) <= columns);
  return size && { size, gap: size / 4 };
}

const FRAME_MS = 33;
const GROW = 8; // frames a shape takes to grow in
const STAGGER = 5; // frames between one shape starting and the next
const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

const easeOut = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

// Prints the mark. On a terminal its shapes grow in one after another; elsewhere it prints once.
export async function drawMark(
  stream,
  env,
  { frameMs = FRAME_MS, input = process.stdin, exit = process.exit } = {},
) {
  const fitted = fit(stream.columns || 80);
  if (!fitted) return;
  const { size, gap } = fitted;
  const rows = size / 2;
  const mode = colorMode(stream, env);
  const ci = Boolean(env.CI) && env.CI !== "false" && env.CI !== "0";
  const animate = stream.isTTY && !ci && env.TERM !== "dumb" && !(stream.rows <= rows + 1);
  stream.write("\n");
  if (!animate) {
    stream.write(render({ size, gap, scales: [1, 1, 1, 1], mode }).join("\n") + "\n");
    return;
  }

  // Keys typed meanwhile would echo into the frames, so stdin is raw (and Ctrl+C read by hand) until it's drawn.
  const raw = Boolean(input?.isTTY && input.setRawMode);
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    for (const [signal, stop] of stops) process.removeListener(signal, stop);
    if (raw) {
      input.removeListener("data", onKey);
      input.setRawMode(false);
      input.pause();
    }
    stream.write("\x1b[?25h");
  };
  const stops = Object.entries(SIGNALS).map(([signal, code]) => [
    signal,
    () => {
      restore();
      stream.write("\n");
      exit(code);
    },
  ]);
  const onKey = (key) => key.includes(3) && process.emit("SIGINT", "SIGINT");
  for (const [signal, stop] of stops) process.once(signal, stop);
  if (raw) {
    input.setRawMode(true);
    input.on("data", onKey);
    input.resume();
  }
  stream.write("\x1b[?25l");
  try {
    const start = Date.now();
    const last = STAGGER * (SHAPES.length - 1) + GROW;
    for (let frame = 0; frame <= last && !restored; frame++) {
      const scales = SHAPES.map((_, i) => easeOut((frame - i * STAGGER) / GROW));
      const lines = render({ size, gap, scales, mode });
      if (frame > 0) stream.write(`\x1b[${rows}A`);
      stream.write(lines.map((line) => `\r\x1b[2K${line}\n`).join(""));
      const wait = start + (frame + 1) * frameMs - Date.now();
      if (frame < last) await new Promise((resolve) => setTimeout(resolve, Math.max(0, wait)));
    }
  } finally {
    restore();
  }
}
