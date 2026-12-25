/**
 * Brand kit: the colours, fonts, button, logo and nav a site's own homepage uses, read from its HTML and CSS.
 * No browser and no service: one homepage fetch, its stylesheets, and a Google Fonts lookup per family.
 * Anything not found falls back to DEFAULT_BRAND_KIT, and a kit is never returned with unreadable contrast.
 */
import { isSafePublicUrl } from "./crawl.js";

export interface BrandFont {
  /** Display name, e.g. "Inter". */
  family: string;
  weight?: number;
  /** A Google Fonts stylesheet URL or a font file URL (woff2/woff), when the page can load it. */
  src?: string;
  /** The site's own family when the page can't load it: `family` is then the closest Google Font, used after it. */
  like?: string;
}

export interface BrandLink {
  text: string;
  href: string;
}

export type BrandLogo = ({ svg: string } | { src: string }) & { square?: boolean };

export interface BrandKit {
  scheme: "light" | "dark";
  colors: {
    bg: string;
    ink: string;
    accent?: string;
    /** The hero band's colours, when the first section paints a strong colour over a plain page. */
    hero?: { bg: string; ink: string };
    button: { bg: string; ink: string; radius: string };
  };
  fonts: { heading: BrandFont; body: BrandFont };
  logo: BrandLogo | null;
  icon: string | null;
  nav: BrandLink[];
  cta: BrandLink | null;
  /** Which parts came from the site rather than the default kit. */
  found: Array<"colors" | "fonts" | "logo" | "nav" | "cta" | "button">;
}

/** Any field of a kit, as `brand:` in letter.config.mjs. Set fields win over what the build found. */
export interface BrandKitOverride {
  scheme?: "light" | "dark";
  colors?: {
    bg?: string;
    ink?: string;
    accent?: string;
    /** `null` turns the hero band off. */
    hero?: { bg?: string; ink?: string } | null;
    button?: { bg?: string; ink?: string; radius?: string };
  };
  fonts?: { heading?: Partial<BrandFont>; body?: Partial<BrandFont> };
  logo?: { svg: string } | { src: string } | null;
  icon?: string | null;
  nav?: BrandLink[];
  cta?: BrandLink | null;
}

/** The family name for "the visitor's system font"; the page writes it unquoted. */
export const SYSTEM_FONT = "system-ui";

export const DEFAULT_BRAND_KIT: BrandKit = {
  scheme: "light",
  colors: { bg: "#ffffff", ink: "#111111", accent: "#ff4a1c", button: { bg: "#111111", ink: "#ffffff", radius: "10px" } },
  fonts: {
    heading: {
      family: "Sofia Sans Condensed",
      weight: 800,
      src: "https://fonts.googleapis.com/css2?family=Sofia+Sans+Condensed:wght@800&display=swap",
    },
    body: { family: "Instrument Sans", src: "https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600&display=swap" },
  },
  logo: null,
  icon: null,
  nav: [],
  cta: null,
  found: [],
};

// ---------------------------------------------------------------------------------------------------------------
// Colour

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const NAMED_COLORS: Record<string, string> = {
  white: "#ffffff",
  black: "#000000",
  red: "#ff0000",
  blue: "#0000ff",
  green: "#008000",
  orange: "#ffa500",
  purple: "#800080",
  gray: "#808080",
  grey: "#808080",
  whitesmoke: "#f5f5f5",
  ghostwhite: "#f8f8ff",
  snow: "#fffafa",
  ivory: "#fffff0",
  linen: "#faf0e6",
  navy: "#000080",
  yellow: "#ffff00",
  teal: "#008080",
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const toByte = (v: number) => Math.round(clamp01(v) * 255);

function parseNum(raw: string, percentScale = 1): number {
  const s = raw.trim();
  if (s === "none") return 0;
  if (s.endsWith("%")) return (parseFloat(s) / 100) * percentScale;
  return parseFloat(s);
}

function parseAngle(raw: string): number {
  const s = raw.trim();
  const v = parseFloat(s);
  if (s.endsWith("rad")) return (v * 180) / Math.PI;
  if (s.endsWith("turn")) return v * 360;
  if (s.endsWith("grad")) return v * 0.9;
  return s === "none" ? 0 : v;
}

function linToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    linToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function labToRgb(L: number, a: number, b: number): [number, number, number] {
  // CIE Lab (D50) -> XYZ D50 -> XYZ D65 (Bradford) -> linear sRGB.
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const e = 216 / 24389;
  const k = 24389 / 27;
  const xr = fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k;
  const yr = L > k * e ? fy ** 3 : L / k;
  const zr = fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k;
  const X = xr * 0.3457 / 0.3585;
  const Y = yr;
  const Z = zr * (1 - 0.3457 - 0.3585) / 0.3585;
  const x65 = 0.9554734527042182 * X - 0.023098536874261423 * Y + 0.0632593086610217 * Z;
  const y65 = -0.028369706963208136 * X + 1.0099954580058226 * Y + 0.021041398966943008 * Z;
  const z65 = 0.012314001688319899 * X - 0.020507696433477912 * Y + 1.3303659366080753 * Z;
  return [
    linToSrgb(3.2409699419045226 * x65 - 1.537383177570094 * y65 - 0.4986107602930034 * z65),
    linToSrgb(-0.9692436362808796 * x65 + 1.8759675015077202 * y65 + 0.04155505740717559 * z65),
    linToSrgb(0.05563007969699366 * x65 - 0.20397695888897652 * y65 + 1.0569715142428786 * z65),
  ];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

/** Parses one CSS colour: hex, rgb(), hsl(), lab(), lch(), oklab(), oklch(), a few names. Null when it isn't one. */
export function parseColor(raw: string): Rgba | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (NAMED_COLORS[s]) return parseColor(NAMED_COLORS[s]);
  const hex = s.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = s.match(/^(rgba?|hsla?|lab|lch|oklab|oklch)\(\s*([^()]*)\)$/);
  if (!fn) return null;
  const [main, alphaRaw] = fn[2].includes("/") ? fn[2].split("/") : [fn[2], undefined];
  const parts = main.includes(",") ? main.split(",").map((p) => p.trim()) : main.trim().split(/\s+/);
  let alpha = alphaRaw !== undefined ? parseNum(alphaRaw, 1) : 1;
  if (parts.length === 4 && alphaRaw === undefined) alpha = parseNum(parts[3], 1);
  if (parts.length < 3 || parts.slice(0, 3).some((p) => !/^-?[\d.]+(%|deg|rad|turn|grad)?$|^none$/.test(p))) return null;
  if (!Number.isFinite(alpha)) alpha = 1;
  let rgb: [number, number, number];
  switch (fn[1]) {
    case "rgb":
    case "rgba":
      rgb = [parseNum(parts[0], 255) / 255, parseNum(parts[1], 255) / 255, parseNum(parts[2], 255) / 255];
      break;
    case "hsl":
    case "hsla":
      rgb = hslToRgb(parseAngle(parts[0]), parseNum(parts[1], 1) / (parts[1].endsWith("%") ? 1 : 100), parseNum(parts[2], 1) / (parts[2].endsWith("%") ? 1 : 100));
      break;
    case "lab":
      rgb = labToRgb(parseNum(parts[0], 100), parseNum(parts[1], 125), parseNum(parts[2], 125));
      break;
    case "lch": {
      const L = parseNum(parts[0], 100);
      const C = parseNum(parts[1], 150);
      const H = (parseAngle(parts[2]) * Math.PI) / 180;
      rgb = labToRgb(L, C * Math.cos(H), C * Math.sin(H));
      break;
    }
    case "oklab":
      rgb = oklabToRgb(parseNum(parts[0], 1), parseNum(parts[1], 0.4), parseNum(parts[2], 0.4));
      break;
    default: {
      const L = parseNum(parts[0], 1);
      const C = parseNum(parts[1], 0.4);
      const H = (parseAngle(parts[2]) * Math.PI) / 180;
      rgb = oklabToRgb(L, C * Math.cos(H), C * Math.sin(H));
    }
  }
  if (rgb.some((v) => !Number.isFinite(v))) return null;
  return { r: toByte(rgb[0]), g: toByte(rgb[1]), b: toByte(rgb[2]), a: clamp01(alpha) };
}

export function toHex(c: Rgba): string {
  return `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function luminance(c: Rgba): number {
  const f = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function saturation(c: Rgba): number {
  const mx = Math.max(c.r, c.g, c.b);
  const mn = Math.min(c.r, c.g, c.b);
  return mx ? (mx - mn) / mx : 0;
}

/** White or near-black, whichever reads better on `c`. */
function bestInk(c: Rgba): Rgba {
  const white = parseColor("#ffffff")!;
  const black = parseColor("#111111")!;
  return contrast(white, c) >= contrast(black, c) ? white : black;
}

/** Composites a translucent colour over an opaque one. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top.a;
  return { r: Math.round(top.r * a + under.r * (1 - a)), g: Math.round(top.g * a + under.g * (1 - a)), b: Math.round(top.b * a + under.b * (1 - a)), a: 1 };
}

/** Every colour literal in a value (after variables are resolved). */
function colorsIn(value: string): Rgba[] {
  const out: Rgba[] = [];
  for (const m of value.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|lab|lch|oklab|oklch)\([^()]*\)|\b(?:white|black)\b/g)) {
    const c = parseColor(m[0]);
    if (c) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// CSS

export interface CssRule {
  selector: string;
  decls: Array<[string, string, boolean]>;
  order: number;
}

export interface FontFace {
  family: string;
  src: string | null;
  weight: string;
  style: string;
}

interface ParsedCss {
  rules: CssRule[];
  faces: FontFace[];
  imports: string[];
}

/** Media queries that don't apply to a 1280px-wide, light, on-screen page. */
const SKIP_MEDIA = /print|prefers-color-scheme:\s*dark|max-width|prefers-contrast|forced-colors|hover:\s*none|prefers-reduced-transparency/i;

function matchBrace(text: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "\\") i++;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

function splitTopLevel(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let buf = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      buf += ch;
      if (ch === "\\" && i + 1 < text.length) buf += text[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      buf += ch + text[++i];
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === sep && depth === 0) {
      out.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out;
}

function parseDecls(body: string): Array<[string, string, boolean]> {
  // Nested rules (CSS nesting) are dropped; only this rule's own declarations count.
  let flat = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "{") {
      const end = matchBrace(body, i);
      const lastSemi = Math.max(flat.lastIndexOf(";"), 0);
      flat = flat.slice(0, lastSemi);
      i = end;
      continue;
    }
    flat += body[i];
  }
  const out: Array<[string, string, boolean]> = [];
  for (const part of splitTopLevel(flat, ";")) {
    const idx = part.indexOf(":");
    if (idx < 1) continue;
    const prop = part.slice(0, idx).trim();
    let value = part.slice(idx + 1).trim();
    const important = /!\s*important\s*$/i.test(value);
    if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
    if (!prop || !value) continue;
    out.push([prop.startsWith("--") ? prop : prop.toLowerCase(), value, important]);
  }
  return out;
}

let ruleCounter = 0;

export function parseCss(input: string): ParsedCss {
  const text = input.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: ParsedCss = { rules: [], faces: [], imports: [] };
  const walk = (t: string) => {
    let i = 0;
    while (i < t.length) {
      let j = i;
      let quote = "";
      while (j < t.length) {
        const ch = t[j];
        if (quote) {
          if (ch === "\\") j++;
          else if (ch === quote) quote = "";
        } else if (ch === "\\") j++;
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === "{" || ch === ";" || ch === "}") break;
        j++;
      }
      const prelude = t.slice(i, j).trim();
      if (j >= t.length) break;
      if (t[j] === ";" || t[j] === "}") {
        const imp = prelude.match(/^@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?\s*([^;]*)$/i);
        if (imp && !SKIP_MEDIA.test(imp[2] || "")) out.imports.push(imp[1]);
        i = j + 1;
        continue;
      }
      const end = matchBrace(t, j);
      const body = t.slice(j + 1, end);
      const at = prelude.match(/^@([\w-]+)/)?.[1]?.toLowerCase();
      if (at === "media") {
        if (!SKIP_MEDIA.test(prelude)) walk(body);
      } else if (at === "supports" || at === "layer" || at === "container" || at === "document" || at === "scope") {
        walk(body);
      } else if (at === "font-face") {
        const decls = parseDecls(body);
        const get = (p: string) => decls.filter(([k]) => k === p).map(([, v]) => v).pop();
        const family = get("font-family")?.replace(/^["']|["']$/g, "").trim();
        if (family) {
          const srcs = [...(get("src") ?? "").matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)(?:\s*format\(\s*["']?([\w-]+)["']?\s*\))?/g)];
          const pick = srcs.find((m) => /woff2/.test(m[2] ?? m[1])) ?? srcs.find((m) => /woff/.test(m[2] ?? m[1])) ?? srcs[0];
          out.faces.push({ family, src: pick ? pick[1] : null, weight: get("font-weight") ?? "400", style: (get("font-style") ?? "normal").toLowerCase() });
        }
      } else if (!at) {
        if (prelude) out.rules.push({ selector: prelude, decls: parseDecls(body), order: ruleCounter++ });
      }
      i = end + 1;
    }
  };
  walk(text);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// HTML elements and selector matching

export interface El {
  tag: string;
  id: string;
  classes: Set<string>;
  attrs: Map<string, string>;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function parseAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of raw.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs.set(m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return attrs;
}

export function elementFromTag(tag: string, rawAttrs: string): El {
  const attrs = parseAttrs(rawAttrs);
  return {
    tag: tag.toLowerCase(),
    id: attrs.get("id") ?? "",
    classes: new Set((attrs.get("class") ?? "").split(/\s+/).filter(Boolean)),
    attrs,
  };
}

function unescapeCss(s: string): string {
  return s.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, (_, e: string) =>
    /^[0-9a-fA-F]/.test(e) && e.trim().length > 0 && /^[0-9a-fA-F]+\s?$/.test(e) ? String.fromCodePoint(parseInt(e.trim(), 16)) : e,
  );
}

const STATE_PSEUDO = /^(hover|focus|focus-visible|focus-within|active|visited|disabled|checked|placeholder-shown|target|empty|invalid|valid|first-child|last-child|nth-child|nth-of-type|first-of-type|last-of-type|only-child|has|before|after|placeholder|selection|marker|backdrop|file-selector-button|-webkit-[\w-]+|-moz-[\w-]+|first-letter|first-line|autofill|open|popover-open|modal|fullscreen|defined|indeterminate|read-only|required|optional)$/;

interface Compound {
  tag: string | null;
  ids: string[];
  classes: string[];
  attrs: Array<{ name: string; op: string; value: string }>;
  root: boolean;
  nots: string[];
  wheres: string[];
  state: boolean;
  spec: [number, number, number];
}

function parseCompound(sel: string): Compound | null {
  const c: Compound = { tag: null, ids: [], classes: [], attrs: [], root: false, nots: [], wheres: [], state: false, spec: [0, 0, 0] };
  let i = 0;
  const ident = () => {
    let out = "";
    while (i < sel.length) {
      if (sel[i] === "\\") {
        out += sel.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (/[\w -￿-]/.test(sel[i])) out += sel[i++];
      else break;
    }
    return unescapeCss(out);
  };
  if (sel[0] === "*") i = 1;
  else if (/[a-zA-Z]/.test(sel[0] ?? "")) {
    c.tag = ident().toLowerCase();
    c.spec[2]++;
  }
  while (i < sel.length) {
    const ch = sel[i];
    if (ch === ".") {
      i++;
      c.classes.push(ident());
      c.spec[1]++;
    } else if (ch === "#") {
      i++;
      c.ids.push(ident());
      c.spec[0]++;
    } else if (ch === "[") {
      const end = sel.indexOf("]", i);
      if (end < 0) return null;
      const inner = sel.slice(i + 1, end);
      const m = inner.match(/^\s*([\w:-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*(?:[is])?)?\s*$/);
      if (!m) return null;
      c.attrs.push({ name: m[1].toLowerCase(), op: m[2] ?? "", value: m[3] ?? m[4] ?? m[5] ?? "" });
      c.spec[1]++;
      i = end + 1;
    } else if (ch === ":") {
      i++;
      if (sel[i] === ":") i++;
      const name = ident().toLowerCase();
      let arg = "";
      if (sel[i] === "(") {
        let depth = 0;
        const start = i;
        for (; i < sel.length; i++) {
          if (sel[i] === "(") depth++;
          else if (sel[i] === ")" && --depth === 0) break;
        }
        arg = sel.slice(start + 1, i);
        i++;
      }
      if (name === "root") {
        c.root = true;
        c.spec[1]++;
      } else if (name === "where") c.wheres.push(arg);
      else if (name === "is" || name === "matches") {
        c.wheres.push(arg);
        c.spec[1]++;
      } else if (name === "not") {
        c.nots.push(arg);
        c.spec[1]++;
      } else if (name === "host" || name === "host-context" || name === "slotted") {
        // Shadow-DOM only: never matches an element of the page itself. (`:host,html {…}` from Tailwind's preflight
        // would otherwise outrank the body's own font class.)
        return null;
      } else if (name === "link" || name === "any-link") {
        c.spec[1]++;
      } else if (STATE_PSEUDO.test(name) || name) {
        c.state = true;
      }
    } else return null;
  }
  return c;
}

function attrMatches(el: El, a: { name: string; op: string; value: string }): boolean {
  const v = el.attrs.get(a.name);
  if (v === undefined) return false;
  switch (a.op) {
    case "":
      return true;
    case "=":
      return v === a.value;
    case "~=":
      return v.split(/\s+/).includes(a.value);
    case "|=":
      return v === a.value || v.startsWith(`${a.value}-`);
    case "^=":
      return v.startsWith(a.value);
    case "$=":
      return v.endsWith(a.value);
    case "*=":
      return v.includes(a.value);
    default:
      return false;
  }
}

function compoundMatches(c: Compound, el: El): boolean {
  if (c.state) return false;
  if (c.tag && c.tag !== el.tag) return false;
  if (c.root && el.tag !== "html") return false;
  if (c.ids.some((id) => id !== el.id)) return false;
  if (c.classes.some((cl) => !el.classes.has(cl))) return false;
  if (c.attrs.some((a) => !attrMatches(el, a))) return false;
  for (const w of c.wheres) if (!splitTopLevel(w, ",").some((s) => simpleMatches(s.trim(), el))) return false;
  for (const n of c.nots) if (splitTopLevel(n, ",").some((s) => simpleMatches(s.trim(), el))) return false;
  return true;
}

function simpleMatches(sel: string, el: El): boolean {
  const c = parseCompound(sel);
  return Boolean(c && compoundMatches(c, el));
}

function splitComplex(sel: string): string[] {
  // Compounds of a complex selector, combinators dropped.
  const parts: string[] = [];
  let buf = "";
  let depth = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === "\\") {
      buf += sel.slice(i, i + 2);
      i++;
      continue;
    }
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (buf) parts.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf) parts.push(buf);
  return parts;
}

/**
 * Specificity of `sel` when it matches `el`, or null. Ancestor compounds must match something in `ancestors`
 * when they name a theme state (a class or attribute on html/body); others are assumed to match.
 */
function matchSelector(sel: string, el: El, ancestors: El[], strictAncestors: boolean): [number, number, number] | null {
  const parts = splitComplex(sel.trim());
  if (parts.length === 0) return null;
  const last = parseCompound(parts[parts.length - 1]);
  if (!last || !compoundMatches(last, el)) return null;
  const spec: [number, number, number] = [...last.spec];
  for (const p of parts.slice(0, -1)) {
    const c = parseCompound(p);
    if (!c || c.state) return null;
    const matched = ancestors.some((a) => compoundMatches(c, a));
    if (!matched) {
      const themeish = c.root || c.tag === "html" || c.tag === "body" || c.attrs.length > 0 || c.classes.some((cl) => /dark|light|theme/i.test(cl));
      if (strictAncestors || themeish) return null;
    }
    spec[0] += c.spec[0];
    spec[1] += c.spec[1];
    spec[2] += c.spec[2];
  }
  return spec;
}

interface Styled {
  props: Map<string, string>;
  vars: Map<string, string>;
}

const INHERITED = new Set(["color", "font-family", "font-weight", "font"]);

/** The declarations that apply to `el`, cascaded, with its own custom properties merged over the parent's. */
function computeStyle(el: El, rules: CssRule[], ancestors: El[], parent: Styled | null, strictAncestors: boolean): Styled {
  const matched: Array<{ spec: [number, number, number]; order: number; decls: CssRule["decls"] }> = [];
  for (const rule of rules) {
    let best: [number, number, number] | null = null;
    for (const s of splitTopLevel(rule.selector, ",")) {
      const spec = matchSelector(s, el, ancestors, strictAncestors);
      if (spec && (!best || cmpSpec(spec, best) > 0)) best = spec;
    }
    if (best) matched.push({ spec: best, order: rule.order, decls: rule.decls });
  }
  matched.sort((a, b) => cmpSpec(a.spec, b.spec) || a.order - b.order);
  const props = new Map<string, string>();
  const vars = new Map(parent?.vars ?? []);
  const important = new Set<string>();
  for (const m of matched) {
    for (const [k, v, imp] of m.decls) {
      if (important.has(k) && !imp) continue;
      if (imp) important.add(k);
      if (k.startsWith("--")) vars.set(k, v);
      else props.set(k, v);
    }
  }
  const style = el.attrs.get("style");
  if (style) for (const [k, v] of parseDecls(style)) (k.startsWith("--") ? vars : props).set(k, v);
  for (const [k, v] of props) {
    if (/^(?:inherit|unset)$/i.test(v.trim())) {
      if (parent?.props.has(k)) props.set(k, parent.props.get(k)!);
      else props.delete(k);
    }
  }
  if (parent) for (const k of INHERITED) if (!props.has(k) && parent.props.has(k)) props.set(k, parent.props.get(k)!);
  return { props, vars };
}

function cmpSpec(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Replaces `var(--x, fallback)` with its value, recursively. */
export function resolveVars(value: string, vars: Map<string, string>, depth = 0): string {
  // Bounded: a hostile chain (var(--a) repeated, self-references) stops instead of growing without limit.
  if (depth > 12 || value.length > 4000 || !value.includes("var(")) return value.slice(0, 4000);
  let out = "";
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at < 0) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, at);
    let d = 0;
    let j = at + 3;
    for (; j < value.length; j++) {
      if (value[j] === "(") d++;
      else if (value[j] === ")" && --d === 0) break;
    }
    const inner = value.slice(at + 4, j);
    const comma = splitTopLevel(inner, ",");
    const name = comma[0].trim();
    const fallback = comma.length > 1 ? comma.slice(1).join(",").trim() : "";
    const v = vars.get(name);
    out += resolveVars(v !== undefined && v.trim() !== "" ? v : fallback, vars, depth + 1);
    i = j + 1;
    if (out.length > 4000) break;
  }
  return resolveVars(out, vars, depth + 1);
}

function resolvedColor(value: string | undefined, vars: Map<string, string>, gradients = false): Rgba | null {
  if (!value) return null;
  const v = resolveVars(value, vars).trim();
  if (/^(?:inherit|initial|unset|currentcolor|revert)$/i.test(v)) return null;
  const direct = parseColor(v);
  if (direct) return direct;
  // `background: #fff url(...) no-repeat` and similar shorthands; skip gradients and images.
  if (/gradient\(/i.test(v) && gradients) return colorsIn(v)[0] ?? null;
  if (/gradient\(|url\(/i.test(v)) return null;
  return colorsIn(v)[0] ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Fonts

const GENERIC_FAMILIES = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|-apple-system|blinkmacsystemfont|segoe ui|segoe ui emoji|segoe ui symbol|apple color emoji|noto color emoji|helvetica neue|helvetica|arial|emoji|math|inherit|initial|unset|revert|var\(.*|sf pro(?: display| text)?|roboto|noto sans|ubuntu|cantarell|oxygen|fira sans|droid sans|liberation sans|lucida grande|tahoma|verdana|georgia|times new roman|times|courier new|menlo|monaco|consolas)$/i;

/** First brand family in a font-family stack, as [name used in CSS, display name]. */
export function brandFamily(stack: string | undefined): [string, string] | null {
  if (!stack) return null;
  for (const raw of splitTopLevel(stack, ",")) {
    const name = raw.trim().replace(/^["']|["']$/g, "").trim();
    if (!name || /fallback/i.test(name) || GENERIC_FAMILIES.test(name) || name.includes("(")) continue;
    const next = name.match(/^__(.+?)_[0-9a-f]{5,8}$/i);
    const display = (next ? next[1].replace(/_/g, " ") : name).trim();
    return [name, display];
  }
  return null;
}

/** Hosts whose fonts are licensed per domain: never loaded from another site's page. */
const LICENSED_FONT_HOSTS = /(^|\.)(typekit\.net|typekit\.com|fonts\.adobe\.com|fonts\.net|fonts\.com|typography\.com|myfonts\.net)$/i;

function weightOf(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const t = v.trim().toLowerCase();
  if (t === "bold" || t === "bolder") return 700;
  if (t === "normal") return 400;
  const n = parseInt(t, 10);
  return Number.isFinite(n) && n >= 100 && n <= 1000 ? n : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// HTML regions, logo, nav, CTA

function balancedElement(html: string, start: number, tag: string): string | null {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = start;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m[1]) {
      depth--;
      if (depth === 0) return html.slice(start, m.index + m[0].length);
    } else if (!m[0].endsWith("/>")) depth++;
  }
  return null;
}

/**
 * The page's top bar: the first <header>, <nav> or ARIA banner/navigation/menubar in the body. The first one, not
 * the first <header>: a page whose bar is a <nav> often has <header>s far down inside articles and cards.
 */
function headerRegion(html: string, visible: Visible = () => true): { text: string; at: number } {
  const bodyAt = Math.max(0, html.search(/<body\b/i));
  const body = html.slice(bodyAt);
  const re = /<(header|nav)\b[^>]*>|<([a-z][\w-]*)\b[^>]*\brole=["'](?:banner|navigation|menubar)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null && m.index < 400_000) {
    const tag = (m[1] ?? m[2]).toLowerCase();
    // A closed mobile menu or a bar that only shows on scroll isn't the bar a visitor sees.
    const open = elementFromTag(tag, m[0].replace(/^<[\w-]+|>$/g, ""));
    if (open.attrs.get("aria-hidden") === "true" || open.attrs.has("inert") || !visible(open, bodyAt + m.index)) continue;
    const el = balancedElement(body, m.index, tag);
    if (!el || el.length <= 200) continue;
    // A bar that isn't a <header> often leaves the logo just before it and the CTA just after: take a little context.
    if (tag === "header") return { text: el, at: bodyAt + m.index };
    const from = Math.max(0, m.index - 4000);
    return { text: body.slice(from, m.index + el.length + 4000), at: bodyAt + from };
  }
  return { text: body.slice(0, 60_000), at: bodyAt };
}

const VOID_TAGS = new Set("area base br col embed hr img input link meta source track wbr".split(" "));

interface TagNode {
  tag: string;
  raw: string;
  parent: number;
  el?: El;
}

interface TagIndex {
  nodes: TagNode[];
  /** Positions where the innermost open element changes, ascending, and that element after each (-1: none). */
  at: number[];
  top: number[];
}

let tagIndexCache: { html: string; index: TagIndex } | null = null;

/**
 * One pass over the page's tags: which element is innermost after each tag, with parent links. Raw-text elements
 * are skipped and a closing tag pops back to its opener, which is how browsers recover from the usual unclosed
 * <p> and <li>. Built once per page; every query after it is a binary search.
 */
function tagIndex(html: string): TagIndex {
  if (tagIndexCache?.html === html) return tagIndexCache.index;
  const nodes: TagNode[] = [];
  const at: number[] = [];
  const top: number[] = [];
  let cur = -1;
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<!--[\s\S]*?-->/g;
  const rawEnd: Record<string, RegExp> = {};
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      let n = cur;
      while (n >= 0 && nodes[n].tag !== tag) n = nodes[n].parent;
      if (n >= 0) {
        cur = nodes[n].parent;
        at.push(m.index);
        top.push(cur);
      }
      continue;
    }
    if (tag === "script" || tag === "style" || tag === "template" || tag === "noscript" || tag === "textarea") {
      const endRe = (rawEnd[tag] ??= new RegExp(`</${tag}`, "gi"));
      endRe.lastIndex = re.lastIndex;
      const end = endRe.exec(html);
      if (!end) break;
      re.lastIndex = end.index;
      continue;
    }
    if (VOID_TAGS.has(tag) || /\/\s*$/.test(m[3])) continue;
    nodes.push({ tag, raw: m[3], parent: cur });
    cur = nodes.length - 1;
    at.push(m.index);
    top.push(cur);
  }
  const index = { nodes, at, top };
  tagIndexCache = { html, index };
  return index;
}

/** The elements open at `pos` in `html`, outermost first: a tag stack, no DOM. */
export function ancestorsAt(html: string, pos: number): El[] {
  const { nodes, at, top } = tagIndex(html);
  // The last change strictly before `pos`.
  let lo = 0;
  let hi = at.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (at[mid] < pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const out: El[] = [];
  for (let n = found >= 0 ? top[found] : -1; n >= 0 && out.length < 400; n = nodes[n].parent) {
    out.push((nodes[n].el ??= elementFromTag(nodes[n].tag, nodes[n].raw)));
  }
  return out.reverse();
}

function textOf(fragment: string): string {
  return decodeEntities(
    fragment
      .replace(/<(script|style|svg|template|noscript)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

// A logo is also served as its own SVG file, where names are case-sensitive: `<clippath>` or `gradientunits` is ignored
// and the logo draws wrong. Both allowlists are looked up in lower case and give back the name as SVG spells it.
const byLowerCase = (names: string) => new Map(names.split(" ").map((name) => [name.toLowerCase(), name] as const));

const SVG_TAGS = byLowerCase(
  "svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask symbol use text tspan pattern filter " +
    "feGaussianBlur feOffset feBlend feColorMatrix feFlood feComposite feMerge feMergeNode",
);

/** An inline SVG made safe to embed: no scripts, handlers, styles, foreign content or external refs; sized by height. */
export function sanitizeSvg(svg: string): { svg: string; square: boolean } | null {
  if (svg.length > 80_000) return null;
  const stripped = svg
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<(script|style|foreignObject|iframe|object|embed|animate\w*|set|title|desc|metadata)\b[\s\S]*?<\/\1\s*>/gi, "");
  // Rebuilt tag by tag: only drawing elements, only presentational attributes, every value re-quoted and escaped.
  // Text between tags (a <text> wordmark) is kept as escaped text; anything that isn't an allowed tag is dropped.
  const ids = new Set<string>();
  for (const m of stripped.matchAll(/url\(\s*#([\w-]+)\s*\)|href\s*=\s*["']#([\w-]+)["']/gi)) ids.add(m[1] ?? m[2]);
  let out = "";
  let rootAttrs: Map<string, string> | null = null;
  let depth = 0;
  const tagRe = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|(<)/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(stripped)) !== null) {
    if (m[4] !== undefined || m[5] !== undefined) {
      if (depth > 0) out += escapeText(m[4] ?? "");
      continue;
    }
    const closing = m[1] === "/";
    const name = SVG_TAGS.get(m[2].toLowerCase());
    if (!name) continue;
    if (closing) {
      out += `</${name}>`;
      depth = Math.max(0, depth - 1);
      continue;
    }
    const selfClosing = /\/\s*$/.test(m[3]);
    const attrs = parseAttrs(m[3].replace(/\/\s*$/, ""));
    if (name === "svg" && !rootAttrs) rootAttrs = attrs;
    const kept: string[] = [];
    for (const [k, v] of attrs) {
      const value = safeSvgAttr(k, v, ids);
      if (value !== null) kept.push(` ${SVG_ATTRS.get(k)}="${escapeAttr(value)}"`);
    }
    out += `<${name}${kept.join("")}${selfClosing ? "/>" : ">"}`;
    if (!selfClosing) depth++;
  }
  if (!rootAttrs || !/^<svg\b/.test(out)) return null;
  if (/<use\b/.test(out) && !/<(symbol|defs)\b/.test(out)) return null;
  let viewBox = rootAttrs.get("viewbox");
  const w = parseFloat(rootAttrs.get("width") ?? "");
  const h = parseFloat(rootAttrs.get("height") ?? "");
  if (!viewBox && w > 0 && h > 0) viewBox = `0 0 ${w} ${h}`;
  if (!viewBox) return null;
  const vb = viewBox.trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n)) || !(vb[2] > 0) || !(vb[3] > 0)) return null;
  const hasFill = /\sfill="(?!none")[^"]+"/i.test(out);
  const root = [...rootAttrs]
    .map(([k, v]) => [k, safeSvgAttr(k, v, ids)] as const)
    .filter(([k, v]) => v !== null && ["fill", "stroke", "stroke-width", "fill-rule", "clip-rule", "preserveaspectratio"].includes(k))
    .map(([k, v]) => ` ${SVG_ATTRS.get(k)}="${escapeAttr(v!)}"`)
    .join("");
  const fillAttr = hasFill ? "" : ' fill="currentColor"';
  out = out.replace(/^<svg\b[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(" ")}"${root}${fillAttr} role="img" aria-hidden="true">`);
  return { svg: out, square: vb[2] / vb[3] <= 1.4 };
}

const SVG_ATTRS = byLowerCase(
  "d fill stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset fill-rule clip-rule " +
    "fill-opacity stroke-opacity opacity transform x y x1 y1 x2 y2 cx cy r rx ry fx fy width height points offset stop-color stop-opacity " +
    "gradientUnits gradientTransform spreadMethod patternUnits patternTransform clipPathUnits maskUnits id clip-path mask filter " +
    "viewBox preserveAspectRatio font-size font-family font-weight font-style text-anchor dominant-baseline letter-spacing " +
    "stdDeviation dx dy in in2 result mode values type operator k1 k2 k3 k4 flood-color flood-opacity color-interpolation-filters href xlink:href",
);

/** One SVG attribute's value if it is safe to keep: presentational only, and url()/href only to an id in the same SVG. */
function safeSvgAttr(name: string, value: string, ids: Set<string>): string | null {
  if (!SVG_ATTRS.has(name)) return null;
  const v = value.trim();
  if (name === "href" || name === "xlink:href") return /^#[\w-]+$/.test(v) && ids.has(v.slice(1)) ? v : null;
  if (name === "id") return ids.has(v) ? v : null;
  if (/url\(/i.test(v)) return /^url\(\s*#[\w-]+\s*\)$/i.test(v) ? v : null;
  if (/[<>]|javascript:|expression\(|@import/i.test(v) || v.length > 20_000) return null;
  return v;
}

const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeText = (v: string) => decodeEntities(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface Anchor {
  href: string;
  attrs: string;
  inner: string;
  /** Where `inner` starts in the page's HTML, when the region's offset is known. */
  at: number;
  text: string;
}

function anchorsIn(region: string, base: string, offset = 0): Anchor[] {
  const out: Anchor[] = [];
  for (const m of region.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = parseAttrs(m[1]);
    const rawHref = attrs.get("href");
    if (!rawHref || rawHref.trim().startsWith("#") || /^(?:javascript|mailto|tel|data):/i.test(rawHref.trim())) continue;
    let href: string;
    try {
      href = new URL(rawHref, base).href;
    } catch {
      continue;
    }
    if (!/^https?:/.test(href)) continue;
    let text = textOf(m[2]) || attrs.get("aria-label") || "";
    // Animated labels repeat themselves ("Book a demo Book a demo").
    const words = text.split(" ");
    for (let n = 2; n <= 4; n++) {
      if (words.length % n !== 0 || words.length < n) continue;
      const size = words.length / n;
      const first = words.slice(0, size).join(" ");
      if (Array.from({ length: n }, (_, i) => words.slice(i * size, (i + 1) * size).join(" ")).every((w) => w === first)) {
        text = first;
        break;
      }
    }
    out.push({ href, attrs: m[1], inner: m[2], at: offset + m.index! + m[0].length - m[2].length - 4, text });
  }
  return out;
}

function isHome(href: string, origin: string): boolean {
  try {
    const u = new URL(href);
    return u.origin.replace("://www.", "://") === origin.replace("://www.", "://") && (u.pathname === "/" || u.pathname === "") && !u.hash;
  } catch {
    return false;
  }
}

function firstSvg(fragment: string, visible: Visible = () => true, at = 0): string | null {
  for (const m of fragment.matchAll(/<svg\b([^>]*)>/gi)) {
    if (!visible(elementFromTag("svg", m[1]), at + m.index!)) continue;
    return balancedElement(fragment, m.index, "svg");
  }
  return null;
}

/** Whether `el`, whose tag starts at `pos` in the page's HTML, is shown at desktop width. */
type Visible = (el: El, pos: number) => boolean;

function imgSrc(fragment: string, base: string, visible: Visible = () => true, at = 0): { src: string; square?: boolean } | null {
  const m = [...fragment.matchAll(/<img\b([^>]*)>/gi)].find((img) => visible(elementFromTag("img", img[1]), at + img.index!));
  if (!m) return null;
  const a = parseAttrs(m[1]);
  const raw = a.get("src") || a.get("data-src") || a.get("srcset")?.split(/\s+/)[0];
  if (!raw || raw.startsWith("data:image/gif")) return null;
  try {
    const src = new URL(raw, base).href;
    if (!/^https?:|^data:image\/(?:svg\+xml|png|webp|jpeg)/.test(src)) return null;
    const w = parseFloat(a.get("width") ?? "");
    const h = parseFloat(a.get("height") ?? "");
    return { src, ...(w > 0 && h > 0 ? { square: w / h <= 1.4 } : {}) };
  } catch {
    return null;
  }
}

function findLogo(region: string, regionAt: number, base: string, origin: string, name: string, visible: Visible): BrandLogo | null {
  const anchors = anchorsIn(region, base, regionAt);
  const nameRe = name ? new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  const candidates = [
    ...anchors.filter((a) => isHome(a.href, origin)),
    ...anchors.filter((a) => /logo|home|brand/i.test(a.attrs) || (nameRe && nameRe.test(parseAttrs(a.attrs).get("aria-label") ?? ""))),
  ];
  for (const a of candidates) {
    const svg = firstSvg(a.inner, visible, a.at);
    if (svg) {
      const clean = sanitizeSvg(svg);
      if (clean && clean.svg.length > 150) return { svg: clean.svg, square: clean.square };
    }
    const img = imgSrc(a.inner, base, visible, a.at);
    if (img) return img;
  }
  // No home link: a logo-ish image or SVG near the top of the header.
  const logoImg = region.match(/<img\b[^>]*(?:logo|brand)[^>]*>/i)?.[0];
  if (logoImg) {
    const img = imgSrc(logoImg, base);
    if (img) return img;
  }
  const svgAt = region.search(/<svg\b[^>]*(?:logo|brand)/i);
  if (svgAt >= 0) {
    const svg = balancedElement(region, svgAt, "svg");
    const clean = svg && sanitizeSvg(svg);
    if (clean && clean.svg.length > 150) return { svg: clean.svg, square: clean.square };
  }
  return null;
}

const CTA_PRIORITY: RegExp[] = [
  /\bsign\s?up\b|\bcreate (?:an |your |a free )?account\b|\bregister\b|\bjoin (?:now|free|for free)\b/i,
  /\bget started\b/i,
  /^(?:start|try)\b|\bfree trial\b|\bstart (?:for )?free\b|\btry (?:it )?(?:for )?free\b|\bstart building\b|\bdeploy\b/i,
  /\b(?:book|request|get|schedule|see) a demo\b|\bdemo\b|\btalk to (?:sales|us)\b/i,
  /\bcontact\b/i,
];

const NOT_NAV = /^(?:log ?in|sign ?in|login|signin|account|dashboard|skip to .*|menu|open menu|close|search|toggle .*|github|star.*|read the announcement|.*announcement.*|learn more|read more|see more|new|.*→)$/i;

function pickCta(anchors: Anchor[]): Anchor | null {
  for (const re of CTA_PRIORITY) {
    const hit = anchors.find((a) => a.text.length > 1 && a.text.length <= 32 && re.test(a.text));
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Radius

/** + - * / and parentheses over numbers (a resolved calc()); null for anything else. */
function evalArithmetic(expr: string): number | null {
  const tokens = expr.match(/\d*\.?\d+(?:e[+-]?\d+)?|[-+*/()]|\S/gi) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const factor = (): number => {
    const t = tokens[i++];
    if (t === "-") return -factor();
    if (t === "+") return factor();
    if (t === "(") {
      const v = sum();
      if (tokens[i++] !== ")") throw new Error("paren");
      return v;
    }
    const n = Number(t);
    if (t === undefined || !Number.isFinite(n)) throw new Error("number");
    return n;
  };
  const product = (): number => {
    let v = factor();
    while (peek() === "*" || peek() === "/") v = tokens[i++] === "*" ? v * factor() : v / factor();
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (peek() === "+" || peek() === "-") v = tokens[i++] === "+" ? v + product() : v - product();
    return v;
  };
  try {
    const v = sum();
    return i === tokens.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

function radiusPx(value: string | undefined, vars: Map<string, string>): string | null {
  if (!value) return null;
  let v = resolveVars(value, vars).trim().split(/\s+(?![^(]*\))/)[0];
  if (!v) return null;
  if (/%$/.test(v)) return parseFloat(v) >= 25 ? "999px" : null;
  v = v.replace(/^calc\((.*)\)$/i, "$1");
  const expr = v.replace(/(-?[\d.]+)(px|rem|em)?/g, (_, n: string, unit: string | undefined) => String(parseFloat(n) * (unit === "rem" ? 16 : unit === "em" ? 15 : 1)));
  const px = evalArithmetic(expr);
  if (px === null) return null;
  if (!Number.isFinite(px) || px < 0) return null;
  return px >= 100 ? "999px" : `${Math.round(px)}px`;
}

// ---------------------------------------------------------------------------------------------------------------
// Analysis (pure)

export interface BrandFontCandidate {
  cssName: string;
  family: string;
  /** The stack's generic family (serif, sans-serif, monospace…), when it names one. */
  generic?: string;
  weight?: number;
  face?: FontFace;
  googleHref?: string;
}

export interface BrandAnalysis {
  kit: BrandKit;
  /** Raw values the kit was read from, for debugging an extraction. */
  trace: Record<string, string | undefined>;
  fonts: { heading: BrandFontCandidate | null; body: BrandFontCandidate | null };
}

function fontStackOf(st: Styled): string | undefined {
  const ff = st.props.get("font-family");
  if (ff) return ff;
  const font = st.props.get("font");
  if (font) return resolveVars(font, st.vars).replace(/^.*?\d[\w%.]*(?:\/[\w.%]+)?\s+/, "");
  return undefined;
}

function openTag(html: string, tag: string): El | null {
  const m = html.match(new RegExp(`<${tag}\\b([^>]*)>`, "i"));
  return m ? elementFromTag(tag, m[1]) : null;
}

/**
 * Wrapper elements right inside <body>, which often carry the page background (Next.js roots, layout divs): the
 * first visible div/main at each level, skipping hidden subtrees (a closed mobile menu, a `hidden` div).
 */
function wrappers(html: string, isHidden: (el: El) => boolean): El[] {
  const at = html.search(/<body\b[^>]*>/i);
  if (at < 0) return [];
  const after = html.slice(at).replace(/^<body\b[^>]*>/i, "");
  const out: El[] = [];
  const re = /<(div|main)\b([^>]*)>|<(script|noscript|style|template)\b[\s\S]*?<\/\3>|<(link|meta|br|hr|img|input)\b[^>]*>|<(?!\/?(?:div|main)\b)([a-z][\w-]*)\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(after)) !== null && out.length < 3) {
    if (re.lastIndex > 40_000) break;
    if (m[3] || m[4]) continue;
    if (m[5]) {
      // Visible content before any wrapper (a header, a section): the page has no wrapper to read.
      if (/^(?:header|nav|section|article|h1|h2|p|footer|a|button|span)$/i.test(m[5])) break;
      continue;
    }
    const el = elementFromTag(m[1], m[2] ?? "");
    if (el.attrs.has("hidden") || el.attrs.get("aria-hidden") === "true" || isHidden(el)) {
      const whole = balancedElement(after, m.index, m[1].toLowerCase());
      if (whole) re.lastIndex = m.index + whole.length;
      continue;
    }
    out.push(el);
  }
  return out;
}

/**
 * Unconditional theme scripts in <head> (`documentElement.dataset.theme = "dark"`, `classList.add("dark")`) run
 * before paint, so the page a visitor sees has them. Ones that read a stored preference or the OS setting are skipped:
 * a first-time visitor in light mode doesn't get them.
 */
function applyThemeScripts(html: string, htmlEl: El): void {
  // <head> and the start of <body>: frameworks often put the pre-paint script right after <body>.
  const bodyAt = html.search(/<body\b/i);
  const head = html.slice(0, bodyAt >= 0 ? bodyAt + 40_000 : 200_000);
  for (const m of head.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const js = m[1];
    applyNextThemes(js, htmlEl);
    if (js.length > 4000 || /matchMedia|prefers-color-scheme|localStorage|sessionStorage|getItem|cookie/.test(js)) continue;
    for (const d of js.matchAll(/documentElement\.dataset\.([a-zA-Z]+)\s*=\s*["']([\w-]+)["']/g)) {
      htmlEl.attrs.set(`data-${d[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, d[2]);
    }
    for (const d of js.matchAll(/documentElement\.setAttribute\(\s*["'](data-[\w-]+|class)["']\s*,\s*["']([\w -]+)["']\s*\)/g)) {
      if (d[1] === "class") for (const c of d[2].split(/\s+/)) htmlEl.classes.add(c);
      else htmlEl.attrs.set(d[1], d[2]);
    }
    for (const d of js.matchAll(/documentElement\.classList\.add\(([^)]*)\)/g)) {
      for (const c of d[1].matchAll(/["']([\w-]+)["']/g)) htmlEl.classes.add(c[1]);
    }
  }
}

/**
 * next-themes' pre-paint script reads a stored choice, so the general rule above skips it, but its arguments say what
 * a first-time visitor gets: `(attribute, storageKey, defaultTheme, forcedTheme, themes, value, enableSystem, ...)`.
 * A forced theme always applies; a default one applies unless it is "system" (which follows the visitor's OS).
 */
function applyNextThemes(js: string, htmlEl: El): void {
  const m = js.match(/\}\)\(\s*("[\w-]+"|\[[^\]]*\])\s*,\s*"[^"]*"\s*,\s*"([\w-]+)"\s*,\s*(null|"([\w-]+)")/);
  if (!m || !/localStorage/.test(js)) return;
  const theme = m[4] ?? (m[2] !== "system" ? m[2] : null);
  if (!theme) return;
  for (const a of m[1].matchAll(/"([\w-]+)"/g)) {
    if (a[1] === "class") htmlEl.classes.add(theme);
    else htmlEl.attrs.set(a[1], theme);
  }
}

export function analyzeBrand(input: { url: string; html: string; css: string; name?: string }): BrandAnalysis {
  const { html, url } = input;
  const origin = new URL(url).origin;
  const parsed = parseCss(input.css);
  const rules = parsed.rules;
  const found = new Set<BrandKit["found"][number]>();

  const htmlEl = openTag(html, "html") ?? elementFromTag("html", "");
  applyThemeScripts(html, htmlEl);
  const bodyEl = openTag(html, "body") ?? elementFromTag("body", "");
  const htmlStyle = computeStyle(htmlEl, rules, [], null, true);
  const bodyStyle = computeStyle(bodyEl, rules, [htmlEl], htmlStyle, true);
  const chain: El[] = [htmlEl, bodyEl];

  // Background: the topmost opaque one of html, body and the first wrappers.
  let bg: Rgba | null = null;
  // `scope` is where page text inherits from: body, or a wrapper that paints its own background (and so its own text).
  let scope = bodyStyle;
  const bgOf = (st: Styled) => resolvedColor(st.props.get("background-color") ?? st.props.get("background"), st.vars);
  for (const st of [htmlStyle, bodyStyle]) {
    const c = bgOf(st);
    if (c && c.a >= 0.9) bg = c;
  }
  let parentStyle = bodyStyle;
  const hiddenByCss = (el: El) => {
    const own = computeStyle(el, rules, chain, null, false);
    return own.props.get("display")?.trim() === "none" || own.props.get("visibility")?.trim() === "hidden";
  };
  for (const w of wrappers(html, hiddenByCss)) {
    const st = computeStyle(w, rules, chain, parentStyle, false);
    const c = bgOf(st);
    chain.push(w);
    parentStyle = st;
    if (c && c.a >= 0.9) {
      bg = c;
      scope = st;
    } else if (!brandFamily(resolveVars(fontStackOf(scope) ?? "", scope.vars)) && brandFamily(resolveVars(fontStackOf(st) ?? "", st.vars))) {
      // A layout root that sets the font (and nothing else) still sets it for the whole page.
      scope = { props: new Map([...scope.props, ["font-family", fontStackOf(st)!]]), vars: st.vars };
    }
  }
  const themeColor = parseColor(html.match(/<meta[^>]+name=["']theme-color["'][^>]*content=["']([^"']+)["']/i)?.[1] ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']theme-color["']/i)?.[1] ?? "");
  if (!bg && themeColor && themeColor.a === 1 && saturation(themeColor) < 0.15) bg = themeColor;
  const bgFound = Boolean(bg);
  if (!bg) bg = parseColor("#ffffff")!;

  // Ink: the text colour that reaches the page, checked against the background.
  let ink = resolvedColor(scope.props.get("color"), scope.vars) ?? resolvedColor(bodyStyle.props.get("color"), bodyStyle.vars);
  if (ink && ink.a < 1) ink = over(ink, bg);
  // Body text is near-neutral; a strong colour here came from a banner or a highlight, not the page.
  if (ink && saturation(ink) > 0.4 && luminance(ink) > 0.02) {
    const bodyInk = resolvedColor(bodyStyle.props.get("color"), bodyStyle.vars);
    ink = bodyInk && saturation(bodyInk) <= 0.4 ? over(bodyInk, bg) : null;
  }
  const dark = luminance(bg) < 0.18;
  if (!ink || contrast(ink, bg) < 4.5) ink = parseColor(dark ? "#f5f5f5" : "#111111")!;

  // Fonts.
  const rootVars = scope.vars;
  // One file per family stands for every weight on our page: the upright face nearest the weight it is used at.
  const faceFor = (cssName: string, weight = 400): FontFace | undefined => {
    const faces = parsed.faces.filter((f) => f.family.toLowerCase() === cssName.toLowerCase() && f.src);
    const score = (f: FontFace) => {
      const ws = f.weight.split(/\s+/).map((w) => weightOf(w) ?? 400);
      const dist = ws.length > 1 && weight >= ws[0] && weight <= ws[ws.length - 1] ? 0 : Math.min(...ws.map((w) => Math.abs(w - weight)));
      return (/italic|oblique/.test(f.style) ? 10_000 : 0) + dist;
    };
    return faces.sort((a, b) => score(a) - score(b))[0];
  };
  const googleLinks = [...html.matchAll(/<link[^>]+href=["']([^"']*fonts\.googleapis\.com\/css[^"']*)["']/gi)].map((m) => decodeEntities(m[1]));
  const fontCandidate = (stack: string | undefined, weight?: number): BrandFontCandidate | null => {
    const fam = brandFamily(stack ? resolveVars(stack, rootVars) : undefined);
    if (!fam) return null;
    const [cssName, family] = fam;
    const plus = family.replace(/\s+/g, "+");
    const googleHref = googleLinks.find((l) => l.includes(`family=${plus}`) || l.includes(`family=${encodeURIComponent(family)}`));
    const generic = splitTopLevel(resolveVars(stack ?? "", rootVars), ",")
      .map((f) => f.trim().replace(/^["']|["']$/g, "").toLowerCase())
      .find((f) => /^(?:serif|sans-serif|monospace|system-ui|ui-serif|ui-sans-serif|ui-monospace|cursive)$/.test(f));
    return { cssName, family, weight, face: faceFor(cssName, weight), ...(generic ? { generic } : {}), ...(googleHref ? { googleHref } : {}) };
  };
  const fontStack = fontStackOf;
  const bodyFont = fontCandidate(fontStack(scope) ?? fontStack(bodyStyle));
  const h1Match = html.match(/<h1\b([^>]*)>/i);
  const h1El = elementFromTag("h1", h1Match?.[1] ?? "");
  const h1Style = computeStyle(h1El, rules, chain, scope, false);
  const h1Own = computeStyle(h1El, rules, chain, null, false);
  const headingWeight = weightOf(resolveVars(h1Own.props.get("font-weight") ?? "", h1Style.vars)) ?? 700;
  const headingFont = fontCandidate(fontStack(h1Style), headingWeight) ?? (bodyFont ? { ...bodyFont, weight: headingWeight } : null);

  // Header: logo, nav, CTA.
  const siteName = input.name ?? siteNameFromHtml(html, url);
  // Shown when neither it nor anything it sits in is hidden. Matched against its real ancestors, so a rule like
  // `.date-picker svg { display: none }` hides only the SVGs inside a date picker, not every SVG on the page.
  const visible: Visible = (el, pos) => {
    const stack = ancestorsAt(html, pos).map((a) => (a.tag === "html" ? htmlEl : a.tag === "body" ? bodyEl : a));
    const line = [...stack, el];
    for (let i = line.length - 1; i >= Math.max(0, line.length - 40); i--) {
      const node = line[i];
      if (node.tag === "html" || node.tag === "body") continue;
      if (node.attrs.has("hidden")) return false;
      const st = computeStyle(node, rules, line.slice(0, i), null, true);
      if (st.props.get("display")?.trim() === "none" || st.props.get("visibility")?.trim() === "hidden") return false;
    }
    return true;
  };
  const region = headerRegion(html, visible);
  const logo = findLogo(region.text, region.at, url, origin, siteName, visible);
  const headerAnchors = anchorsIn(region.text, url, region.at);
  let ctaAnchor = pickCta(headerAnchors);
  if (!ctaAnchor) {
    const body = html.slice(Math.max(0, html.search(/<body\b/i)));
    ctaAnchor = pickCta(anchorsIn(body.slice(0, 150_000), url));
  }
  const seen = new Set<string>();
  const nav: BrandLink[] = [];
  for (const a of headerAnchors) {
    if (nav.length >= 5) break;
    const text = a.text;
    if (text.length < 2 || text.length > 24 || NOT_NAV.test(text) || /^[\d.,]+[kKmM]?\+?$/.test(text) || a === ctaAnchor || isHome(a.href, origin)) continue;
    if (ctaAnchor && text === ctaAnchor.text) continue;
    if (/<img\b|<svg\b/i.test(a.inner) && textOf(a.inner).length === 0) continue;
    if (seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    nav.push({ text, href: a.href });
  }

  // Button: the CTA's own rule(s), or the first element inside it.
  let button: BrandKit["colors"]["button"] | null = null;
  if (ctaAnchor) {
    const tryEl = (el: El) => {
      const st = computeStyle(el, rules, chain, scope, false);
      const own = computeStyle(el, rules, chain, null, false);
      const vars = st.vars;
      // A gradient button reads as its first colour.
      const b =
        resolvedColor(own.props.get("background-color"), vars) ??
        resolvedColor(own.props.get("background") ?? own.props.get("background-image"), vars, true);
      const c = resolvedColor(own.props.get("color"), vars) ?? resolvedColor(st.props.get("color"), vars);
      const r = radiusPx(own.props.get("border-radius"), vars);
      return { b, c, r };
    };
    const aMatch = `<a ${ctaAnchor.attrs}>`.match(/<a\b([^>]*)>/i)!;
    const els = [elementFromTag("a", aMatch[1])];
    const child = ctaAnchor.inner.match(/<(button|span|div)\b([^>]*)>/i);
    if (child) els.push(elementFromTag(child[1], child[2]));
    let best: { b: Rgba | null; c: Rgba | null; r: string | null } = { b: null, c: null, r: null };
    for (const el of els) {
      const got = tryEl(el);
      if (got.b && got.b.a >= 0.6) {
        best = { b: got.b, c: got.c ?? best.c, r: got.r ?? best.r };
        break;
      }
      best = { b: best.b, c: best.c ?? got.c, r: best.r ?? got.r };
    }
    if (best.b && best.b.a >= 0.6) {
      const b = over(best.b, bg);
      let c = best.c ? over(best.c, b) : null;
      if (!c || contrast(c, b) < 3) c = contrast(parseColor("#ffffff")!, b) >= contrast(parseColor("#111111")!, b) ? parseColor("#ffffff")! : parseColor("#111111")!;
      button = { bg: toHex(b), ink: toHex(c), radius: best.r ?? "8px" };
      found.add("button");
    } else if (best.r) {
      button = { bg: toHex(ink), ink: toHex(bg), radius: best.r };
      found.add("button");
    }
  }
  if (!button) button = { bg: toHex(ink), ink: toHex(bg), radius: bgFound ? "8px" : DEFAULT_BRAND_KIT.colors.button.radius };
  // A button the same colour as the page reads as plain text: use ink instead.
  if (contrast(parseColor(button.bg)!, bg) < 1.25) button = { bg: toHex(ink), ink: toHex(bg), radius: button.radius };

  // Hero: what paints behind the page's main heading. A strong colour there over a plain page is the colour people
  // remember, so the page's top band takes it.
  let hero: { bg: Rgba; ink: Rgba } | null = null;
  // Light heading text over a light declared background with an image: the image is dark, and the band takes the
  // site's own dark brand colour (decided below, once the accent is known).
  let heroOverImage: Rgba | null = null;
  const bodyStart = Math.max(0, html.search(/<body\b/i));
  // Its <h1>, or the first <h2> on a page that has none.
  const headM = /<h1\b([^>]*)>/i.exec(html.slice(bodyStart)) ?? /<h2\b([^>]*)>/i.exec(html.slice(bodyStart));
  if (headM && saturation(bg) < 0.15) {
    const headEl = elementFromTag(headM[0].slice(1, 3), headM[1]);
    const line = [...ancestorsAt(html, bodyStart + headM.index).map((a) => (a.tag === "html" ? htmlEl : a.tag === "body" ? bodyEl : a)), headEl];
    const styles: Styled[] = [];
    let parent: Styled | null = null;
    for (let i = 0; i < line.length; i++) {
      parent = line[i].tag === "html" ? htmlStyle : line[i].tag === "body" ? bodyStyle : computeStyle(line[i], rules, line.slice(0, i), parent, true);
      styles.push(parent);
    }
    const headStyle = styles[styles.length - 1];
    const headInk = resolvedColor(headStyle.props.get("color"), new Map([...rootVars, ...headStyle.vars]));
    for (let i = line.length - 1; i >= 0; i--) {
      if (line[i].tag === "html" || line[i].tag === "body") break;
      const st = styles[i];
      const vars = new Map([...rootVars, ...st.vars]);
      const image = st.props.get("background-image") ?? st.props.get("background");
      const c =
        resolvedColor(st.props.get("background-color"), vars) ??
        resolvedColor(st.props.get("background") ?? st.props.get("background-image"), vars, true);
      if (!c || c.a < 0.9) continue;
      if (saturation(c) > 0.35 && luminance(c) > 0.01 && luminance(c) < 0.6 && contrast(c, bg) >= 1.6) {
        hero = { bg: c, ink: headInk && headInk.a >= 0.9 && contrast(headInk, c) >= 4.5 ? headInk : bestInk(c) };
      } else if (image && /url\(/i.test(image) && headInk && headInk.a >= 0.9 && luminance(headInk) > 0.6 && contrast(headInk, c) < 2) {
        heroOverImage = headInk;
      }
      break;
    }
  }

  // Accent: the button when it's a colour, else the most used saturated colour.
  const isAccent = (c: Rgba) => c.a >= 0.8 && saturation(c) > 0.45 && luminance(c) > 0.04 && luminance(c) < 0.8 && contrast(c, bg) >= 2.2;
  let accent: Rgba | null = null;
  const btnColor = parseColor(button.bg)!;
  if (found.has("button") && isAccent(btnColor)) accent = btnColor;
  if (!accent) {
    const counts = new Map<string, number>();
    for (const rule of rules) {
      for (const [k, v] of rule.decls) {
        if (!/color|background|fill|stroke|border|^--/.test(k)) continue;
        const weight = k.startsWith("--") ? 0.2 : 1;
        for (const c of colorsIn(resolveVars(v, rootVars))) {
          if (!isAccent(c)) continue;
          const hex = toHex(c);
          counts.set(hex, (counts.get(hex) ?? 0) + weight);
        }
      }
    }
    const top = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 2) accent = parseColor(top[0]);
    else if (themeColor && isAccent(themeColor)) accent = themeColor;
  }

  if (!hero && heroOverImage && accent && luminance(accent) < 0.2 && contrast(heroOverImage, accent) >= 4.5) hero = { bg: accent, ink: heroOverImage };

  if (bgFound || resolvedColor(bodyStyle.props.get("color"), bodyStyle.vars)) found.add("colors");
  if (bodyFont || headingFont) found.add("fonts");
  if (logo) found.add("logo");
  if (nav.length) found.add("nav");
  if (ctaAnchor) found.add("cta");

  const icon =
    html.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]*href=["']([^"']+)["']/i)?.[1] ??
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["'](?:shortcut )?icon["']/i)?.[1] ??
    html.match(/<link[^>]+rel=["']apple-touch-icon["'][^>]*href=["']([^"']+)["']/i)?.[1] ??
    null;
  let iconUrl: string | null = null;
  try {
    iconUrl = icon ? new URL(decodeEntities(icon), url).href : null;
  } catch {
    iconUrl = null;
  }

  const kit: BrandKit = {
    scheme: luminance(bg) < 0.18 ? "dark" : "light",
    colors: {
      bg: toHex(bg),
      ink: toHex(ink),
      ...(accent ? { accent: toHex(accent) } : {}),
      ...(hero ? { hero: { bg: toHex(hero.bg), ink: toHex(hero.ink) } } : {}),
      button,
    },
    // A site whose CSS names only system fonts gets the system font, not Letter's default type.
    fonts: {
      heading: headingFont
        ? { family: headingFont.family, weight: headingFont.weight }
        : rules.length
          ? { family: SYSTEM_FONT, weight: headingWeight }
          : { ...DEFAULT_BRAND_KIT.fonts.heading },
      body: bodyFont ? { family: bodyFont.family } : rules.length ? { family: SYSTEM_FONT } : { ...DEFAULT_BRAND_KIT.fonts.body },
    },
    logo,
    icon: iconUrl,
    nav,
    cta: ctaAnchor ? { text: ctaAnchor.text, href: ctaAnchor.href } : null,
    found: [...found],
  };
  if (!found.has("colors") && !found.has("button")) {
    kit.colors = { ...DEFAULT_BRAND_KIT.colors, button: { ...DEFAULT_BRAND_KIT.colors.button } };
    kit.scheme = "light";
  }
  const trace = {
    htmlBg: htmlStyle.props.get("background-color") ?? htmlStyle.props.get("background"),
    bodyBg: bodyStyle.props.get("background-color") ?? bodyStyle.props.get("background"),
    scopeColor: scope.props.get("color"),
    scopeColorResolved: scope.props.get("color") && resolveVars(scope.props.get("color")!, scope.vars),
    bodyColor: bodyStyle.props.get("color"),
    bodyFont: fontStack(scope),
    h1Font: fontStack(h1Style),
    cta: ctaAnchor?.attrs,
  };
  return { kit, trace, fonts: { heading: headingFont, body: bodyFont } };
}

// ---------------------------------------------------------------------------------------------------------------
// Fetching

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 LetterAgentSite";

/** GET with every redirect hop checked against private addresses, reading at most `maxBytes` of the body. */
async function safeFetch(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ res: Response; url: string } | null> {
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    if (!isSafePublicUrl(current)) return null;
    const res = await fetchImpl(current, { headers: { "user-agent": UA, ...headers }, redirect: "manual", signal });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return { res, url: res.url || current };
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
    try {
      const next = new URL(location, current);
      if (new URL(current).protocol === "https:" && next.protocol !== "https:") return null;
      current = next.href;
    } catch {
      return null;
    }
  }
  return null;
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  try {
    await reader.cancel();
  } catch {
    // ignore
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

async function fetchText(
  fetchImpl: typeof fetch,
  url: string,
  opts: { timeoutMs: number; maxBytes: number; headers?: Record<string, string> },
): Promise<{ url: string; text: string; ok: boolean; headers: Headers } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const got = await safeFetch(fetchImpl, url, { accept: "*/*", ...opts.headers }, ctrl.signal);
    if (!got) return null;
    const text = await readCapped(got.res, opts.maxBytes);
    return { url: got.url, text, ok: got.res.ok, headers: got.res.headers };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function headOk(fetchImpl: typeof fetch, url: string, headers: Record<string, string>, timeoutMs: number): Promise<Headers | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const got = await safeFetch(fetchImpl, url, headers, ctrl.signal);
    if (!got) return null;
    try {
      await got.res.body?.cancel();
    } catch {
      // ignore
    }
    return got.res.ok ? got.res.headers : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A Google Fonts stylesheet for `family`, or null when Google Fonts doesn't have it. */
async function googleFontHref(fetchImpl: typeof fetch, family: string, weights: number[], timeoutMs: number): Promise<{ href: string; name: string } | null> {
  const title = family.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const words = title.split(/\s+/);
  const names = [
    ...new Set([
      family,
      title,
      title.replace(/\s*(?:Variable|VF|Web|Pro)$/i, "").trim(),
      title.replace(/(Sans|Serif|Mono)$/, " $1").replace(/\s+/g, " ").trim(),
      title.replace(/\s*Sans$/, "").trim(),
      // "Inter Instant Start", "Inter Display": the family is the first word.
      ...(words.length > 1 ? [words[0]] : []),
    ]),
  ].filter((n) => n.length > 1);
  for (const name of names) {
    const fam = name.replace(/\s+/g, "+");
    const ws = [...new Set([400, ...weights])].sort((a, b) => a - b);
    for (const q of [`family=${fam}:wght@${ws.join(";")}`, `family=${fam}`]) {
      const href = `https://fonts.googleapis.com/css2?${q}&display=swap`;
      const res = await fetchText(fetchImpl, href, { timeoutMs, maxBytes: 200_000 });
      if (res?.ok && /@font-face/.test(res.text)) return { href, name };
    }
  }
  return null;
}

/**
 * The Google Font closest to a family the page can't load (self-hosted without CORS, licensed, unknown), by class:
 * from its name when the name says it, else from the stack's generic family.
 */
export function closestGoogleFont(family: string, generic?: string): string {
  const n = family.toLowerCase();
  if (/\b(?:mono|code|consolas|courier|menlo)\b/.test(n) || /monospace/.test(generic ?? "")) return "JetBrains Mono";
  const serifName =
    !/sans/.test(n) &&
    /serif|garamond|\btimes\b|georgia|tiempos|caslon|baskerville|didot|bodoni|playfair|freight|\blyon\b|canela|editorial|recoleta|domaine|gt super|publico|merriweather|charter|\bogg\b|reckless/.test(n);
  if (serifName || /serif/.test(generic ?? "") && !/sans/.test(generic ?? "")) return "Source Serif 4";
  if (/futura|avenir|circular|gilroy|gotham|proxima|poppins|montserrat|euclid|general sans|satoshi|nohemi|cal sans|product sans|brown|cera|averta|manrope|eina|tt norms|tt commons|sofia pro|museo sans|clash|geometric|outfit|urbanist|lexend|campton|gordita|matter|sharp sans|apercu|visby|object sans/.test(n))
    return "Plus Jakarta Sans";
  return "Inter";
}

async function resolveFont(
  fetchImpl: typeof fetch,
  cand: BrandFontCandidate | null,
  base: string,
  weights: number[],
  timeoutMs: number,
): Promise<BrandFont | null> {
  if (!cand) return null;
  const out: BrandFont = { family: cand.family, ...(cand.weight ? { weight: cand.weight } : {}) };
  const google = await googleFontHref(fetchImpl, cand.family, weights, timeoutMs);
  if (google) return { ...out, family: google.name, src: google.href };
  if (cand.googleHref) return { ...out, src: cand.googleHref };
  if (cand.face?.src) {
    let src: string;
    try {
      src = new URL(cand.face.src, base).href;
    } catch {
      return out;
    }
    if (LICENSED_FONT_HOSTS.test(new URL(src).hostname)) return out;
    // Fonts load cross-origin only when the host allows it.
    const h = await headOk(fetchImpl, src, { origin: "https://preview.letteraq.com" }, timeoutMs);
    const acao = h?.get("access-control-allow-origin");
    if (acao === "*" || acao === "https://preview.letteraq.com") return { ...out, src };
  }
  // The page can't load their font: the closest Google Font by class, rather than the visitor's system font.
  const near = await googleFontHref(fetchImpl, closestGoogleFont(cand.family, cand.generic), weights, timeoutMs);
  return near ? { ...out, family: near.name, src: near.href, like: cand.family } : out;
}

/**
 * An SVG logo file as an inline logo. Fills that would vanish on the page (a white logo made for a dark header,
 * shown on a light page) become currentColor, so they take the page's ink.
 */
export function inlineSvgLogo(text: string, bg: string): BrandLogo | null {
  const start = text.search(/<svg\b/i);
  if (start < 0) return null;
  const el = balancedElement(text, start, "svg");
  const clean = el ? sanitizeSvg(el) : null;
  if (!clean) return null;
  const page = parseColor(bg) ?? parseColor("#ffffff")!;
  // Every colour the logo paints with, gradient stops included.
  const painted = [...clean.svg.matchAll(/\s(?:fill|stroke|stop-color)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((v) => !/^(none|currentcolor)$/i.test(v) && !v.startsWith("url("));
  const colors = painted.map(parseColor).filter((c): c is Rgba => Boolean(c));
  let svg = clean.svg;
  if (colors.length && colors.every((c) => contrast(c, page) < 1.6)) {
    svg = svg.replace(/\s(fill|stroke)="([^"]+)"/g, (m, attr: string, v: string) => {
      if (/^none$/i.test(v)) return m;
      const c = parseColor(v);
      return v.startsWith("url(") || (c && contrast(c, page) < 1.6) ? ` ${attr}="currentColor"` : m;
    });
  }
  return { svg, square: clean.square };
}

/**
 * The company's name as its homepage gives it: og:site_name, else its JSON-LD WebSite or Organization name, else the
 * part of the <title> that names the site ("Oso" from "AI Agent Security | Oso for Agents", "Acme Labs" on acme.com), else the home link's logo alt or label, else the domain's
 * first label capitalised. Never the bare domain.
 */
const GENERIC_TITLE =
  /^(?:home|homepage|home page|welcome|index|untitled.*|loading(?:\.*|…)|just a moment(?:\.*|…)|welcome to (?:nginx|apache|iis).*|apache.*default page.*|\d{3}\b.*|.*\b(?:forbidden|not found|access denied|attention required)\b.*)$/i;

/** Words that name a page, not a company: "Acme Home", "Acme Pricing". */
const PAGE_WORD = /\b(?:home|homepage|website|pricing|plans|docs|documentation|blog|login|dashboard)\b/i;

/** Up to four capitalised words ("Acme Labs", "Acme Revenue Partners"), not a tagline ("Oso for Agents"). */
function isNameLike(phrase: string): boolean {
  const words = phrase.split(" ");
  return phrase.length <= 40 && words.length <= 4 && words.every((w) => /^[A-Z0-9]/.test(w) || /^(?:&|\+|and|of)$/.test(w));
}

/** The `name` of the page's top-level JSON-LD WebSite and Organization entries (also inside `@graph`). */
function jsonLdNames(html: string): { website?: string; organization?: string } {
  const out: { website?: string; organization?: string } = {};
  for (const m of html.matchAll(/<script\b[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const nodes = (Array.isArray(data) ? data : [data]).flatMap((d) =>
      d && typeof d === "object" && Array.isArray((d as { "@graph"?: unknown })["@graph"]) ? (d as { "@graph": unknown[] })["@graph"] : [d],
    );
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const { "@type": type, name } = node as { "@type"?: unknown; name?: unknown };
      if (typeof name !== "string") continue;
      const types = (Array.isArray(type) ? type : [type]).filter((t): t is string => typeof t === "string");
      if (types.includes("WebSite")) out.website ??= name;
      if (types.some((t) => t === "Organization" || t === "Corporation" || t === "LocalBusiness")) out.organization ??= name;
    }
  }
  return out;
}

export function siteNameFromHtml(html: string, url: string): string {
  const host = new URL(url).hostname.replace(/^www\./, "");
  const label = host.split(".")[0];
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  // Control and bidi-override characters never belong in a name (they reach a terminal and the config file).
  const clean = (t: string) =>
    decodeEntities(t)
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const usable = (t: string | undefined) => {
    const c = clean(t ?? "");
    return c && c.length <= 40 && !/^https?:/.test(c) && !GENERIC_TITLE.test(c) ? c : null;
  };
  const ogTag = [...html.matchAll(/<meta\b([^>]*)>/gi)].map((m) => parseAttrs(m[1])).find((a) => (a.get("property") ?? a.get("name")) === "og:site_name");
  const og = usable(ogTag?.get("content"));
  if (og) return og;
  // The name the site's structured data gives itself: its WebSite, else its Organization.
  const ld = jsonLdNames(html);
  const fromLd = usable(ld.website) ?? usable(ld.organization);
  if (fromLd) return fromLd;
  // The words of a phrase that spell the domain's label: "Parade DB" or "ParadeDB" for paradedb.com.
  const named = (phrase: string): string | null => {
    if (norm(phrase) === norm(label) || norm(phrase) === norm(host)) return phrase;
    const words = phrase.split(" ");
    for (let i = 0; i < words.length; i++) {
      for (let j = i + 1; j <= Math.min(words.length, i + 3); j++) {
        const w = words.slice(i, j).join(" ").replace(/^[^\w]+|[^\w.]+$/g, "");
        if (w && (norm(w) === norm(label) || norm(w) === norm(host))) return w;
      }
    }
    return null;
  };
  const title = clean(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "");
  if (title) {
    const parts = title.split(/\s+[|·–—:-]\s+|\s*[|·]\s*|:\s+/).map((p) => p.trim()).filter(Boolean);
    // The part that names the domain is the brand, all of it when it starts with the brand and reads as a name
    // ("Acme Labs" on acme.com), else just the words that match ("Oso" in "Oso for Agents" or "Get Oso Today").
    const brandOf = (part: string, hit: string) =>
      part.startsWith(`${hit} `) && isNameLike(part) && !PAGE_WORD.test(part.slice(hit.length)) ? part : hit;
    for (const part of parts) {
      const hit = named(part);
      if (hit) return brandOf(part, hit);
    }
    // A brand word inside the domain: "Oso" for osohq.com, "Census" for getcensus.com, when it is at least half
    // the label.
    for (const part of parts) {
      for (const w of part.split(" ").map((x) => x.replace(/^[^\w]+|[^\w.]+$/g, ""))) {
        const n = norm(w);
        if (n.length >= 3 && n.length * 2 >= norm(label).length && norm(label).includes(n) && /^[A-Z0-9]/.test(w)) return brandOf(part, w);
      }
    }
  }
  for (const a of anchorsIn(headerRegion(html).text, url)) {
    if (!isHome(a.href, new URL(url).origin)) continue;
    const alt = parseAttrs(a.inner.match(/<img\b([^>]*)>/i)?.[1] ?? "").get("alt") || parseAttrs(a.attrs).get("aria-label") || "";
    const text = clean(alt).replace(/\s+(?:logo|home|homepage)$/i, "");
    if (text && text.length <= 40 && !/^(?:logo|home)$/i.test(text)) return text;
  }
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Fetches a homepage and reads the company's name from it; the domain's label when it can't. */
export async function fetchSiteName(options: { siteUrl: string; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<string> {
  const home = await fetchText(options.fetchImpl ?? globalThis.fetch, options.siteUrl, {
    timeoutMs: options.timeoutMs ?? 10_000,
    maxBytes: 4_000_000,
    headers: { accept: "text/html" },
  });
  return siteNameFromHtml(home?.ok ? home.text : "", home?.url || options.siteUrl);
}

export async function extractBrandKit(options: {
  siteUrl: string;
  name?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<BrandKit> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const home = await fetchText(fetchImpl, options.siteUrl, { timeoutMs, maxBytes: 4_000_000, headers: { accept: "text/html" } });
  if (!home || !home.ok || !/<html|<body|<head/i.test(home.text)) return structuredClone(DEFAULT_BRAND_KIT);
  const html = home.text;
  const base = home.url;
  const head = html.slice(0, Math.max(html.search(/<\/head>/i), 0) || 200_000);
  const sheetUrls: string[] = [];
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    const a = parseAttrs(m[1]);
    const rel = (a.get("rel") ?? "").toLowerCase();
    const as = (a.get("as") ?? "").toLowerCase();
    const href = a.get("href");
    if (!href) continue;
    if (!(rel.split(/\s+/).includes("stylesheet") || (rel === "preload" && as === "style"))) continue;
    if (SKIP_MEDIA.test(a.get("media") ?? "")) continue;
    if (/fonts\.googleapis\.com/.test(href)) continue;
    try {
      const u = new URL(href, base).href;
      if (!sheetUrls.includes(u)) sheetUrls.push(u);
    } catch {
      // ignore
    }
  }
  void head;
  const inline = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const sheets = await Promise.all(
    sheetUrls.slice(0, 60).map((u) => fetchText(fetchImpl, u, { timeoutMs, maxBytes: 3_000_000, headers: { accept: "text/css" } })),
  );
  const cssParts: string[] = [];
  const imports: string[] = [];
  for (const s of sheets) {
    if (!s?.ok) continue;
    cssParts.push(s.text);
    for (const m of s.text.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/gi)) {
      try {
        const u = new URL(m[1], s.url).href;
        if (!/fonts\.googleapis\.com/.test(u)) imports.push(u);
      } catch {
        // ignore
      }
    }
  }
  const imported = await Promise.all(imports.slice(0, 6).map((u) => fetchText(fetchImpl, u, { timeoutMs, maxBytes: 2_000_000 })));
  // Imports first, then linked sheets in document order, then inline styles (which come later in most pages).
  const css = [...imported.filter((s) => s?.ok).map((s) => s!.text), ...cssParts, ...inline].join("\n");

  const analysis = analyzeBrand({ url: base, html, css, name: options.name });
  const kit = analysis.kit;
  const headingWeight = analysis.fonts.heading?.weight ?? 700;
  const [heading, body] = await Promise.all([
    resolveFont(fetchImpl, analysis.fonts.heading, base, [headingWeight], timeoutMs),
    resolveFont(fetchImpl, analysis.fonts.body, base, [500, 600], timeoutMs),
  ]);
  if (heading) kit.fonts.heading = heading;
  if (body) kit.fonts.body = body;
  if (kit.logo && "src" in kit.logo && /\.svg(?:[?#]|$)/i.test(kit.logo.src)) {
    const svg = await fetchText(fetchImpl, kit.logo.src, { timeoutMs, maxBytes: 200_000, headers: { accept: "image/svg+xml" } });
    const inline = svg?.ok ? inlineSvgLogo(svg.text.trim(), kit.colors.bg) : null;
    if (inline) kit.logo = inline;
  }
  return kit;
}

// ---------------------------------------------------------------------------------------------------------------
// Config override and validation

function safeColor(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = parseColor(v);
  return c && c.a > 0 ? toHex(c) : null;
}

function safeUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

function safeLink(v: unknown): BrandLink | null {
  if (!v || typeof v !== "object") return null;
  const { text, href } = v as BrandLink;
  const url = safeUrl(href);
  return typeof text === "string" && text.trim() && url ? { text: text.trim().slice(0, 40), href: url } : null;
}

/** Applies `brand:` from letter.config.mjs over what the build found. Set fields win; contrast is re-checked. */
export function applyBrandOverride(kit: BrandKit, override: BrandKitOverride | false | undefined): BrandKit {
  if (override === false) return structuredClone(DEFAULT_BRAND_KIT);
  if (!override) return finalizeKit(kit);
  const out: BrandKit = structuredClone(kit);
  const c = override.colors ?? {};
  out.colors.bg = safeColor(c.bg) ?? out.colors.bg;
  out.colors.ink = safeColor(c.ink) ?? out.colors.ink;
  if (c.accent !== undefined) out.colors.accent = safeColor(c.accent) ?? out.colors.accent;
  if (c.hero === null) delete out.colors.hero;
  else if (c.hero) {
    const heroBg = safeColor(c.hero.bg) ?? out.colors.hero?.bg;
    if (heroBg) out.colors.hero = { bg: heroBg, ink: safeColor(c.hero.ink) ?? out.colors.hero?.ink ?? "" };
  }
  if (c.button) {
    out.colors.button = {
      bg: safeColor(c.button.bg) ?? out.colors.button.bg,
      ink: safeColor(c.button.ink) ?? out.colors.button.ink,
      radius: typeof c.button.radius === "string" && /^\d{1,4}(?:\.\d+)?(px|rem|em|%)$/.test(c.button.radius.trim()) ? c.button.radius.trim() : out.colors.button.radius,
    };
  }
  if (c.bg && !override.scheme) out.scheme = luminance(parseColor(out.colors.bg)!) < 0.18 ? "dark" : "light";
  if (override.scheme === "dark" || override.scheme === "light") out.scheme = override.scheme;
  for (const key of ["heading", "body"] as const) {
    const f = override.fonts?.[key];
    if (!f) continue;
    const next: BrandFont = { ...out.fonts[key] };
    if (typeof f.family === "string" && f.family.trim()) {
      next.family = f.family.replace(/["<>;{}\\]/g, "").replace(/\s+/g, " ").trim();
      delete next.like;
      if (f.src === undefined) delete next.src;
    }
    if (typeof f.weight === "number" && f.weight >= 100 && f.weight <= 1000) next.weight = f.weight;
    if (f.src !== undefined) {
      const src = safeUrl(f.src);
      if (src) next.src = src;
      else delete next.src;
    }
    out.fonts[key] = next;
  }
  if (override.logo === null) out.logo = null;
  else if (override.logo && "svg" in override.logo && typeof override.logo.svg === "string") {
    const clean = sanitizeSvg(override.logo.svg.trim());
    if (clean) out.logo = { svg: clean.svg, square: clean.square };
  } else if (override.logo && "src" in override.logo) {
    const src = safeUrl(override.logo.src);
    if (src) out.logo = { src };
  }
  if (override.icon !== undefined) out.icon = override.icon === null ? null : safeUrl(override.icon) ?? out.icon;
  if (Array.isArray(override.nav)) out.nav = override.nav.map(safeLink).filter((l): l is BrandLink => Boolean(l)).slice(0, 5);
  if (override.cta !== undefined) out.cta = override.cta === null ? null : safeLink(override.cta) ?? out.cta;
  return finalizeKit(out);
}

/** Never ship unreadable text: dark on dark, light on light, or an invisible button. */
export function finalizeKit(kit: BrandKit): BrandKit {
  const out = structuredClone(kit);
  const bg = parseColor(out.colors.bg) ?? parseColor("#ffffff")!;
  out.colors.bg = toHex(bg);
  let ink = parseColor(out.colors.ink);
  const dark = luminance(bg) < 0.18;
  if (!ink || contrast(ink, bg) < 4.5) ink = parseColor(dark ? "#f5f5f5" : "#111111")!;
  if (contrast(ink, bg) < 4.5) {
    out.colors = { ...DEFAULT_BRAND_KIT.colors, button: { ...DEFAULT_BRAND_KIT.colors.button } };
    out.scheme = "light";
    return out;
  }
  out.colors.ink = toHex(ink);
  out.scheme = dark ? "dark" : "light";
  const btn = parseColor(out.colors.button.bg);
  const btnInk = parseColor(out.colors.button.ink);
  if (!btn || !btnInk || contrast(btn, btnInk) < 3 || contrast(btn, bg) < 1.25) {
    out.colors.button = { bg: toHex(ink), ink: toHex(bg), radius: out.colors.button.radius };
  }
  if (out.colors.accent) {
    const acc = parseColor(out.colors.accent);
    if (!acc || contrast(acc, bg) < 2.2) delete out.colors.accent;
  }
  if (out.colors.hero) {
    const hb = parseColor(out.colors.hero.bg);
    let hi = parseColor(out.colors.hero.ink);
    if (hb && (!hi || contrast(hi, hb) < 4.5)) {
      const white = parseColor("#ffffff")!;
      const black = parseColor("#111111")!;
      hi = contrast(white, hb) >= contrast(black, hb) ? white : black;
    }
    if (!hb || !hi || contrast(hi, hb) < 4.5) delete out.colors.hero;
    else out.colors.hero = { bg: toHex(hb), ink: toHex(hi) };
  }
  return out;
}

/** One line for `letter build`: what the kit is made of. */
export function describeBrandKit(kit: BrandKit): string {
  if (kit.found.length === 0) return "Brand: none found, default look (override in letter.config.mjs)";
  const parts: string[] = [];
  parts.push(kit.logo ? "logo" : "no logo");
  const fam = (f: BrandFont) => (f.family === SYSTEM_FONT ? "system font" : f.like ? `${f.family} for ${f.like}` : f.family);
  parts.push(`${fam(kit.fonts.heading)} / ${fam(kit.fonts.body)}`);
  parts.push(kit.colors.bg);
  parts.push(`${kit.nav.length} nav link${kit.nav.length === 1 ? "" : "s"}`);
  if (kit.cta) parts.push(`"${kit.cta.text}"`);
  return `Brand: ${parts.join(", ")} (override in letter.config.mjs)`;
}
