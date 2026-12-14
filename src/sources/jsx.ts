export interface ExtractedPage {
  title?: string;
  description?: string;
  noindex?: boolean;
  markdown: string;
}

export interface ExtractJsxOptions {
  /** Optional resolver returning extracted Markdown for an imported component tag name. */
  resolveComponent?: (tagName: string) => string | undefined;
}

/**
 * Extracts local ESM import bindings (`./`, `../`, `@/`, `~/`) mapped to their module specifier.
 * Skips type-only imports (`import type ...` and `type Foo`).
 */
export function parseLocalImports(source: string): Record<string, string> {
  const imports: Record<string, string> = {};
  const re = /^\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+["']([^"']+)["']\s*;?/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const clause = m[1].trim();
    const spec = m[2].trim();
    if (!spec.startsWith(".") && !spec.startsWith("@/") && !spec.startsWith("~/")) continue;
    // Split default import and named imports: `Default, { A, B as C }`
    const braceStart = clause.indexOf("{");
    if (braceStart === -1) {
      // Default or namespace import (`import Foo from ...` or `import * as Foo from ...`)
      const nsMatch = /^\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(clause);
      if (nsMatch) {
        imports[nsMatch[1]] = spec;
      } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(clause)) {
        imports[clause] = spec;
      }
      continue;
    }
    const beforeBrace = clause.slice(0, braceStart).replace(/,\s*$/, "").trim();
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(beforeBrace)) {
      imports[beforeBrace] = spec;
    }
    const braceEnd = clause.indexOf("}", braceStart);
    if (braceEnd !== -1) {
      const inner = clause.slice(braceStart + 1, braceEnd);
      for (const part of inner.split(",")) {
        const trimmed = part.trim();
        if (!trimmed || /^type\s+/.test(trimmed)) continue;
        const asMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(trimmed);
        if (asMatch) {
          imports[asMatch[2]] = spec;
        } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed)) {
          imports[trimmed] = spec;
        }
      }
    }
  }
  return imports;
}

const SKIP_TAGS = new Set(["script", "style", "svg", "noscript", "head", "template"]);
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&rsquo;/gi, "'")
    .replace(/&lsquo;/gi, "'")
    .replace(/&rdquo;/gi, '"')
    .replace(/&ldquo;/gi, '"')
    .replace(/&hellip;/gi, "...")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function unquoteJsString(raw: string): string | undefined {
  const s = raw.trim();
  if (s.length < 2) return undefined;
  const quote = s[0];
  if ((quote !== '"' && quote !== "'" && quote !== "`") || s[s.length - 1] !== quote) {
    return undefined;
  }
  const inner = s.slice(1, -1);
  if (quote === "`" && inner.includes("${")) return undefined;
  return inner
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "")
    .replace(/\\t/g, "\t")
    .replace(/\\(["'`\\])/g, "$1");
}

function findMatchingDelimiter(src: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedString(src, i);
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      i = nl === -1 ? src.length : nl;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipQuotedString(src: string, start: number): number {
  const quote = src[start];
  for (let i = start + 1; i < src.length; i++) {
    if (src[i] === "\\") {
      i++;
      continue;
    }
    if (src[i] === quote) return i;
  }
  return src.length - 1;
}

/**
 * Extracts top-level `title`, `description`, and `noindex` from Next.js `export const metadata = { ... }`
 * (and checks `generateMetadata` for literal `robots: { index: false }` / `noindex`).
 */
export function extractNextMetadata(source: string): { title?: string; description?: string; noindex?: boolean } {
  const vars = extractTopLevelStringConsts(source);
  const resolveStr = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    const unquoted = unquoteJsString(raw)?.trim();
    if (unquoted !== undefined) return unquoted;
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw) && raw in vars) return vars[raw].trim();
    return undefined;
  };

  const metaMatch = /\bexport\s+const\s+metadata(?:\s*:\s*[^=]+)?\s*=\s*\{/.exec(source);
  if (!metaMatch) {
    // Fallback: detect `robots: { index: false }` or `robots: "noindex"` inside `generateMetadata`.
    const hasGenMetaNoindex =
      /\bgenerateMetadata\b[\s\S]{0,1200}\brobots\s*:\s*(?:\{[^}]*\bindex\s*:\s*false\b|["'][^"']*noindex[^"']*["']|false\b)/.test(
        source,
      );
    return hasGenMetaNoindex ? { noindex: true } : {};
  }
  const braceStart = metaMatch.index + metaMatch[0].length - 1;
  const braceEnd = findMatchingDelimiter(source, braceStart, "{", "}");
  if (braceEnd === -1) return {};
  const block = source.slice(braceStart + 1, braceEnd);

  const readTopLevelProp = (objBody: string, propName: string): string | undefined => {
    let i = 0;
    while (i < objBody.length) {
      while (i < objBody.length && /[\s,]/.test(objBody[i])) i++;
      if (i >= objBody.length) break;
      if (objBody[i] === "/" && objBody[i + 1] === "/") {
        const nl = objBody.indexOf("\n", i + 2);
        i = nl === -1 ? objBody.length : nl + 1;
        continue;
      }
      if (objBody[i] === "/" && objBody[i + 1] === "*") {
        const end = objBody.indexOf("*/", i + 2);
        i = end === -1 ? objBody.length : end + 2;
        continue;
      }

      const keyMatch = /^(?:([A-Za-z_$][A-Za-z0-9_$]*)|"([^"]+)"|'([^']+)')\s*:/.exec(objBody.slice(i));
      if (!keyMatch) {
        // Skip to next comma at depth 0
        while (i < objBody.length && objBody[i] !== ",") {
          if (objBody[i] === "{") {
            const end = findMatchingDelimiter(objBody, i, "{", "}");
            i = end === -1 ? objBody.length : end + 1;
          } else if (objBody[i] === "[") {
            const end = findMatchingDelimiter(objBody, i, "[", "]");
            i = end === -1 ? objBody.length : end + 1;
          } else if (objBody[i] === '"' || objBody[i] === "'" || objBody[i] === "`") {
            i = skipQuotedString(objBody, i) + 1;
          } else {
            i++;
          }
        }
        i++;
        continue;
      }

      const key = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3];
      i += keyMatch[0].length;
      while (i < objBody.length && /\s/.test(objBody[i])) i++;

      const valStart = i;
      if (objBody[i] === "{") {
        const end = findMatchingDelimiter(objBody, i, "{", "}");
        i = end === -1 ? objBody.length : end + 1;
      } else if (objBody[i] === "[") {
        const end = findMatchingDelimiter(objBody, i, "[", "]");
        i = end === -1 ? objBody.length : end + 1;
      } else if (objBody[i] === '"' || objBody[i] === "'" || objBody[i] === "`") {
        i = skipQuotedString(objBody, i) + 1;
      } else {
        while (i < objBody.length && objBody[i] !== "," && objBody[i] !== "\n") i++;
      }

      if (key === propName) {
        return objBody.slice(valStart, i).trim();
      }
    }
    return undefined;
  };

  let title: string | undefined;
  const rawTitle = readTopLevelProp(block, "title");
  if (rawTitle) {
    if (rawTitle.startsWith("{") && rawTitle.endsWith("}")) {
      const inner = rawTitle.slice(1, -1);
      const absOrDef = readTopLevelProp(inner, "absolute") ?? readTopLevelProp(inner, "default");
      title = resolveStr(absOrDef);
    } else {
      title = resolveStr(rawTitle);
    }
  }

  const rawDesc = readTopLevelProp(block, "description");
  const description = resolveStr(rawDesc);

  let noindex = false;
  const rawRobots = readTopLevelProp(block, "robots");
  if (rawRobots) {
    if (rawRobots === "false") {
      noindex = true;
    } else if (rawRobots.startsWith("{") && rawRobots.endsWith("}")) {
      const inner = rawRobots.slice(1, -1);
      const rawIndex = readTopLevelProp(inner, "index");
      if (rawIndex === "false") noindex = true;
    } else {
      const strRobots = resolveStr(rawRobots);
      if (strRobots && /\bnoindex\b/i.test(strRobots)) noindex = true;
    }
  }

  return { title, description, ...(noindex ? { noindex: true } : {}) };
}

export function extractHeadMetadata(source: string): { title?: string; description?: string; noindex?: boolean } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : undefined;
  const descMatch =
    /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(source) ??
    /<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i.exec(source);
  const description = descMatch ? decodeEntities(descMatch[1]).trim() : undefined;
  const robotsMatch =
    /<meta\s+[^>]*name=["']robots["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(source) ??
    /<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["']robots["'][^>]*>/i.exec(source);
  const noindex = Boolean(robotsMatch && /\bnoindex\b/i.test(robotsMatch[1]));
  return {
    title: title || undefined,
    description: description || undefined,
    ...(noindex ? { noindex: true } : {}),
  };
}

function skipTypeArgs(src: string, start: number): number {
  if (src[start] !== "<") return start;
  const end = findMatchingDelimiter(src, start, "<", ">");
  return end === -1 ? start : end + 1;
}

function parseTagEnd(src: string, start: number): { end: number; selfClosing: boolean; attrs: string } | null {
  let i = skipTypeArgs(src, start);
  const attrStart = i;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedString(src, i) + 1;
      continue;
    }
    if (ch === "{") {
      const close = findMatchingDelimiter(src, i, "{", "}");
      if (close === -1) return null;
      i = close + 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === ">") {
      return { end: i + 1, selfClosing: true, attrs: src.slice(attrStart, i) };
    }
    if (ch === ">") {
      return { end: i, selfClosing: false, attrs: src.slice(attrStart, i) };
    }
    i++;
  }
  return null;
}

function extractStaticAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*("[^"]*"|'[^']*')\\s*\\})`);
  const m = re.exec(attrs);
  if (!m) return undefined;
  if (m[1] !== undefined) return decodeEntities(m[1]);
  if (m[2] !== undefined) return decodeEntities(m[2]);
  if (m[3] !== undefined) return unquoteJsString(m[3]);
  return undefined;
}

function normalizeInlineText(text: string): string {
  return decodeEntities(text).replace(/[ \t\r\n]+/g, " ");
}

interface RenderContext {
  vars: Record<string, string>;
  resolveComponent?: (tagName: string) => string | undefined;
}

/**
 * Converts a JSX / Astro template fragment into clean Markdown,
 * preserving inline spacing across animated spans (e.g. `<span>Build</span>{" "}<motion.span>fast</motion.span>`).
 */
export function jsxFragmentToMarkdown(
  fragment: string,
  vars: Record<string, string> = {},
  resolveComponent?: (tagName: string) => string | undefined,
): string {
  const ctx: RenderContext = { vars, resolveComponent };
  const raw = renderNodes(fragment, 0, fragment.length, ctx);
  return cleanupMarkdown(raw);
}

function findMatchingCloseTag(src: string, from: number, limit: number, tagName: string): { closeStart: number; closeEnd: number } | null {
  const lowerTag = tagName.toLowerCase();
  let depth = 1;
  let i = from;
  while (i < limit) {
    if (src[i] === "{") {
      const close = findMatchingDelimiter(src, i, "{", "}");
      i = close === -1 ? limit : close + 1;
      continue;
    }
    if (src[i] === "<") {
      if (src.startsWith("<!--", i)) {
        const endComment = src.indexOf("-->", i + 4);
        i = endComment === -1 ? limit : endComment + 3;
        continue;
      }
      if (src[i + 1] === "/") {
        const closeMatch = /^<\/\s*([A-Za-z0-9_.:-]*)\s*>/.exec(src.slice(i, limit));
        if (closeMatch) {
          if (closeMatch[1].toLowerCase() === lowerTag) {
            depth--;
            if (depth === 0) {
              return { closeStart: i, closeEnd: i + closeMatch[0].length };
            }
          }
          i += closeMatch[0].length;
          continue;
        }
      } else if (lowerTag === "" && src.startsWith("<>", i)) {
        depth++;
        i += 2;
        continue;
      } else {
        const openMatch = /^<([A-Za-z][A-Za-z0-9_.:-]*)(?=[\s/><]|$)/.exec(src.slice(i, limit));
        if (openMatch) {
          const parsed = parseTagEnd(src, i + openMatch[0].length);
          if (parsed) {
            if (!parsed.selfClosing && openMatch[1].toLowerCase() === lowerTag) {
              depth++;
            }
            i = parsed.end + 1;
            continue;
          }
        }
      }
    }
    i++;
  }
  return null;
}

function renderNodes(src: string, start: number, end: number, ctx: RenderContext): string {
  let out = "";
  let i = start;

  while (i < end) {
    // HTML comments
    if (src.startsWith("<!--", i)) {
      const commentEnd = src.indexOf("-->", i + 4);
      i = commentEnd === -1 ? end : Math.min(end, commentEnd + 3);
      continue;
    }

    // JSX expression `{ ... }`
    if (src[i] === "{") {
      const close = findMatchingDelimiter(src, i, "{", "}");
      if (close === -1 || close >= end) {
        i++;
        continue;
      }
      const expr = src.slice(i + 1, close).trim();
      if (!expr || (expr.startsWith("/*") && expr.endsWith("*/"))) {
        // JSX comment or empty expression
      } else {
        const strVal = unquoteJsString(expr);
        if (strVal !== undefined) {
          out += strVal;
        } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(expr) && expr in ctx.vars) {
          out += ctx.vars[expr];
        } else if (expr.includes("<")) {
          // Conditional or mapped JSX inside expression: extract any embedded JSX elements.
          out += extractEmbeddedJsx(expr, ctx);
        }
      }
      i = close + 1;
      continue;
    }

    // Fragment `<> ... </>`
    if (src.startsWith("<>", i)) {
      const closeFrag = findMatchingCloseTag(src, i + 2, end, "");
      if (closeFrag) {
        out += renderNodes(src, i + 2, closeFrag.closeStart, ctx);
        i = closeFrag.closeEnd;
        continue;
      }
      i += 2;
      continue;
    }

    // Opening tag `<Tag ...>`
    if (src[i] === "<" && src[i + 1] !== "/") {
      const openMatch = /^<([A-Za-z][A-Za-z0-9_.:-]*)(?=[\s/><]|$)/.exec(src.slice(i, end));
      if (openMatch) {
        const tagName = openMatch[1];
        const lower = tagName.toLowerCase();
        const parsed = parseTagEnd(src, i + openMatch[0].length);
        if (parsed && parsed.end < end) {
          const isSelfClosing = parsed.selfClosing || VOID_TAGS.has(lower);
          if (isSelfClosing) {
            if (lower === "br") out += "\n";
            else if (lower === "hr") out += "\n\n---\n\n";
            else if (lower === "img") {
              const alt = extractStaticAttr(parsed.attrs, "alt");
              if (alt) out += alt;
            } else if (/^[A-Z]/.test(tagName) && ctx.resolveComponent) {
              const resolved = ctx.resolveComponent(tagName);
              if (resolved) out += `\n\n${resolved}\n\n`;
            }
            i = parsed.end + 1;
            continue;
          }

          const closing = findMatchingCloseTag(src, parsed.end + 1, end, tagName);
          const innerStart = parsed.end + 1;
          const innerEnd = closing ? closing.closeStart : end;
          const nextIdx = closing ? closing.closeEnd : end;

          if (SKIP_TAGS.has(lower)) {
            i = nextIdx;
            continue;
          }

          const inner = renderNodes(src, innerStart, innerEnd, ctx);
          if (/^[A-Z]/.test(tagName) && ctx.resolveComponent) {
            const resolved = ctx.resolveComponent(tagName);
            if (resolved) {
              const combined = [resolved, inner.trim()].filter(Boolean).join("\n\n");
              out += combined ? `\n\n${combined}\n\n` : "";
              i = nextIdx;
              continue;
            }
          }
          out += formatTag(lower, parsed.attrs, inner);
          i = nextIdx;
          continue;
        }
      }
    }

    // Stray closing tag
    if (src[i] === "<" && src[i + 1] === "/") {
      const closeMatch = /^<\/\s*[A-Za-z0-9_.:-]*\s*>/.exec(src.slice(i, end));
      if (closeMatch) {
        i += closeMatch[0].length;
        continue;
      }
    }

    // Plain text until next `<` or `{`
    let textEnd = i + 1;
    while (textEnd < end && src[textEnd] !== "<" && src[textEnd] !== "{") {
      textEnd++;
    }
    out += normalizeInlineText(src.slice(i, textEnd));
    i = textEnd;
  }

  return out;
}

function extractEmbeddedJsx(expr: string, ctx: RenderContext): string {
  const parts: string[] = [];
  let i = 0;
  while (i < expr.length) {
    if (expr[i] === '"' || expr[i] === "'" || expr[i] === "`") {
      i = skipQuotedString(expr, i) + 1;
      continue;
    }
    if (expr[i] === "<") {
      if (expr.startsWith("<>", i)) {
        const closing = findMatchingCloseTag(expr, i + 2, expr.length, "");
        if (closing) {
          parts.push(renderNodes(expr, i + 2, closing.closeStart, ctx));
          i = closing.closeEnd;
          continue;
        }
      }
      const openMatch = /^<([A-Za-z][A-Za-z0-9_.:-]*)(?=[\s/>]|$)/.exec(expr.slice(i));
      if (openMatch) {
        const tagName = openMatch[1];
        const parsed = parseTagEnd(expr, i + openMatch[0].length);
        if (parsed) {
          if (parsed.selfClosing || VOID_TAGS.has(tagName.toLowerCase())) {
            if (/^[A-Z]/.test(tagName) && ctx.resolveComponent) {
              const resolved = ctx.resolveComponent(tagName);
              if (resolved) parts.push(`\n\n${resolved}\n\n`);
            }
            i = parsed.end + 1;
            continue;
          }
          const closing = findMatchingCloseTag(expr, parsed.end + 1, expr.length, tagName);
          if (closing) {
            const inner = renderNodes(expr, parsed.end + 1, closing.closeStart, ctx);
            if (/^[A-Z]/.test(tagName) && ctx.resolveComponent) {
              const resolved = ctx.resolveComponent(tagName);
              if (resolved) {
                const combined = [resolved, inner.trim()].filter(Boolean).join("\n\n");
                if (combined) parts.push(`\n\n${combined}\n\n`);
                i = closing.closeEnd;
                continue;
              }
            }
            parts.push(formatTag(tagName.toLowerCase(), parsed.attrs, inner));
            i = closing.closeEnd;
            continue;
          }
        }
      }
    }
    i++;
  }
  return parts.join("");
}

function formatTag(lower: string, attrs: string, inner: string): string {
  const singleLine = inner.replace(/\s+/g, " ").trim();

  if (/^h[1-6]$/.test(lower)) {
    if (!singleLine) return "";
    const level = Number(lower[1]);
    return `\n\n${"#".repeat(level)} ${singleLine}\n\n`;
  }
  if (lower === "p") {
    const escaped = singleLine.replace(/^(#{1,6}\s+)/, "\\$1");
    return escaped ? `\n\n${escaped}\n\n` : "";
  }
  if (lower === "li") {
    const cleaned = inner
      .replace(/[ \t]+/g, " ")
      .replace(/\n+/g, " ")
      .trim();
    return cleaned ? `\n- ${cleaned}\n` : "";
  }
  if (lower === "blockquote") {
    return singleLine ? `\n\n> ${singleLine}\n\n` : "";
  }
  if (lower === "pre") {
    const code = inner.trim();
    return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : "";
  }
  if (lower === "code") {
    return singleLine ? `\`${singleLine}\`` : "";
  }
  if (lower === "strong" || lower === "b") {
    return singleLine ? `**${singleLine}**` : "";
  }
  if (lower === "em" || lower === "i") {
    return singleLine ? `*${singleLine}*` : "";
  }
  if (lower === "a") {
    const href = extractStaticAttr(attrs, "href");
    if (singleLine && href && !href.startsWith("javascript:")) {
      return `[${singleLine}](${href})`;
    }
    return inner;
  }
  if (lower === "ul" || lower === "ol") {
    return `\n\n${inner.trim()}\n\n`;
  }
  if (BLOCK_TAGS.has(lower)) {
    const trimmed = inner.trim();
    return trimmed ? `\n\n${trimmed}\n\n` : "";
  }
  // Inline tags (span, motion.span, custom inline wrappers, etc.):
  // preserve inner text without inserting block breaks so animated hero spans stay joined cleanly.
  return inner;
}

function cleanupMarkdown(raw: string): string {
  return raw
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trimEnd())
    .map((line) => (line.trim() === "" ? "" : line.startsWith("- ") || line.startsWith("#") || line.startsWith(">") ? line.trimStart() : line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseRootJsxElement(source: string, start: number): { end: number; text: string } | null {
  if (source.startsWith("<>", start)) {
    const closing = findMatchingCloseTag(source, start + 2, source.length, "");
    if (!closing) return null;
    return { end: closing.closeEnd, text: source.slice(start, closing.closeEnd) };
  }
  const openMatch = /^<([A-Za-z][A-Za-z0-9_.:-]*)(?=[\s/><]|$)/.exec(source.slice(start));
  if (!openMatch) return null;
  const parsed = parseTagEnd(source, start + openMatch[0].length);
  if (!parsed) return null;
  if (parsed.selfClosing) {
    return { end: parsed.end + 1, text: source.slice(start, parsed.end + 1) };
  }
  const closing = findMatchingCloseTag(source, parsed.end + 1, source.length, openMatch[1]);
  if (!closing) return null;
  return { end: closing.closeEnd, text: source.slice(start, closing.closeEnd) };
}

/**
 * Finds JSX return expressions inside a TSX/JSX module and renders them to Markdown,
 * skipping JS strings and comments so code examples inside strings are not treated as page markup.
 */
function extractJsxBodiesFromModule(source: string): string[] {
  const bodies: string[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    // Skip JS comments
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    // Skip JS string/template literals
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedString(source, i) + 1;
      continue;
    }

    let exprStart = -1;
    if (
      source.startsWith("return", i) &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(source[i - 1])) &&
      !/[A-Za-z0-9_$]/.test(source[i + 6] ?? "")
    ) {
      exprStart = i + 6;
    } else if (ch === "=" && source[i + 1] === ">") {
      exprStart = i + 2;
    }

    if (exprStart !== -1) {
      let j = exprStart;
      while (j < source.length && /\s/.test(source[j])) j++;
      if (source[j] === "(") {
        j++;
        while (j < source.length && /\s/.test(source[j])) j++;
      }
      if (source[j] === "<") {
        const root = parseRootJsxElement(source, j);
        if (root) {
          bodies.push(root.text);
          i = root.end;
          continue;
        }
      }
      i = exprStart;
      continue;
    }

    i++;
  }

  return bodies;
}

function extractTopLevelStringConsts(source: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const re = /\b(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::\s*string\s*)?=\s*("[^"\n]*"|'[^'\n]*'|`[^`$\n]*`)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const val = unquoteJsString(m[2]);
    if (val !== undefined) vars[m[1]] = val;
  }
  return vars;
}

function extractRemixMetadata(source: string): { title?: string; description?: string; noindex?: boolean } {
  const metaMatch = /export\s+(?:const|function)\s+meta\b[\s\S]{0,1500}/.exec(source);
  if (!metaMatch) return {};
  const block = metaMatch[0];
  const titleMatch = /\{\s*title\s*:\s*("[^"]*"|'[^']*'|`[^`$]*`)/m.exec(block);
  const title = titleMatch ? unquoteJsString(titleMatch[1]) : undefined;
  const descMatch =
    /name\s*:\s*["']description["']\s*,\s*content\s*:\s*("[^"]*"|'[^']*'|`[^`$]*`)/m.exec(block) ??
    /content\s*:\s*("[^"]*"|'[^']*'|`[^`$]*`)\s*,\s*name\s*:\s*["']description["']/m.exec(block);
  const description = descMatch ? unquoteJsString(descMatch[1]) : undefined;
  const noindex =
    /name\s*:\s*["']robots["'][^}]*content\s*:\s*["'][^"']*noindex[^"']*["']/i.test(block) ||
    /content\s*:\s*["'][^"']*noindex[^"']*["'][^}]*name\s*:\s*["']robots["']/i.test(block);
  return { title, description, ...(noindex ? { noindex: true } : {}) };
}

/**
 * Extracts title, description, and clean Markdown from a Next.js App Router, Pages Router,
 * Remix / React Router, or Vite React `.tsx`/`.jsx` file.
 */
export function extractNextJsxPage(source: string, options: ExtractJsxOptions = {}): ExtractedPage {
  const meta = extractNextMetadata(source);
  const remixMeta = extractRemixMetadata(source);
  const headMeta = extractHeadMetadata(source);
  const title = meta.title || remixMeta.title || headMeta.title;
  const description = meta.description || remixMeta.description || headMeta.description;
  const noindex = Boolean(meta.noindex || remixMeta.noindex || headMeta.noindex);
  const vars = extractTopLevelStringConsts(source);

  const bodies = extractJsxBodiesFromModule(source);
  const renderedParts = bodies.map((b) => jsxFragmentToMarkdown(b, vars, options.resolveComponent)).filter(Boolean);
  let markdown = renderedParts.join("\n\n").trim();

  if (description && !markdown.includes(description)) {
    if (markdown.startsWith("# ")) {
      const firstNl = markdown.indexOf("\n");
      markdown =
        firstNl === -1
          ? `${markdown}\n\n${description}`
          : `${markdown.slice(0, firstNl)}\n\n${description}\n${markdown.slice(firstNl)}`;
    } else if (markdown) {
      markdown = `${description}\n\n${markdown}`;
    } else {
      markdown = description;
    }
  }

  return { title, description, ...(noindex ? { noindex: true } : {}), markdown: markdown.trim() };
}

/**
 * Extracts title, description, and clean Markdown from an Astro `.astro` page file.
 */
export function extractAstroPage(source: string, options: ExtractJsxOptions = {}): ExtractedPage {
  let frontmatterScript = "";
  let template = source;
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (fmMatch) {
    frontmatterScript = fmMatch[1];
    template = source.slice(fmMatch[0].length);
  }

  const vars = extractTopLevelStringConsts(frontmatterScript);
  const headMeta = extractHeadMetadata(template);
  const title = vars.title || headMeta.title;
  const description = vars.description || headMeta.description;
  const noindex = Boolean(headMeta.noindex);

  let markdown = jsxFragmentToMarkdown(template, vars, options.resolveComponent);
  if (description && !markdown.includes(description)) {
    if (markdown.startsWith("# ")) {
      const firstNl = markdown.indexOf("\n");
      markdown =
        firstNl === -1
          ? `${markdown}\n\n${description}`
          : `${markdown.slice(0, firstNl)}\n\n${description}\n${markdown.slice(firstNl)}`;
    } else if (markdown) {
      markdown = `${description}\n\n${markdown}`;
    } else {
      markdown = description;
    }
  }

  return { title, description, ...(noindex ? { noindex: true } : {}), markdown: markdown.trim() };
}

/**
 * Extracts title, description, and clean Markdown from a SvelteKit `.svelte` page file.
 */
export function extractSveltePage(source: string, options: ExtractJsxOptions = {}): ExtractedPage {
  const scriptBlocks: string[] = [];
  let template = source.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, body: string) => {
    scriptBlocks.push(body);
    return "";
  });
  template = template.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

  const headMeta = extractHeadMetadata(template);
  template = template.replace(/<svelte:head\b[^>]*>[\s\S]*?<\/svelte:head>/gi, "");
  // Strip Svelte control-flow blocks ({#if ...}, {:else}, {/if}, {#each ...}, {@html ...})
  template = template.replace(/\{[#:/@][a-zA-Z0-9_$-]+[^}]*\}/g, " ");

  const vars = extractTopLevelStringConsts(scriptBlocks.join("\n"));
  const title = headMeta.title || vars.title;
  const description = headMeta.description || vars.description;
  const noindex = Boolean(headMeta.noindex);

  let markdown = jsxFragmentToMarkdown(template, vars, options.resolveComponent);
  if (description && !markdown.includes(description)) {
    if (markdown.startsWith("# ")) {
      const firstNl = markdown.indexOf("\n");
      markdown =
        firstNl === -1
          ? `${markdown}\n\n${description}`
          : `${markdown.slice(0, firstNl)}\n\n${description}\n${markdown.slice(firstNl)}`;
    } else if (markdown) {
      markdown = `${description}\n\n${markdown}`;
    } else {
      markdown = description;
    }
  }

  return { title, description, ...(noindex ? { noindex: true } : {}), markdown: markdown.trim() };
}

/**
 * Extracts title, description, and clean Markdown from a static `.html` page file.
 */
export function extractHtmlPage(source: string): ExtractedPage {
  const headMeta = extractHeadMetadata(source);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(source);
  const rawBody = (bodyMatch ? bodyMatch[1] : source)
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "");

  let markdown = jsxFragmentToMarkdown(rawBody, {});
  const description = headMeta.description;
  if (description && markdown && !markdown.includes(description)) {
    if (markdown.startsWith("# ")) {
      const firstNl = markdown.indexOf("\n");
      markdown =
        firstNl === -1
          ? `${markdown}\n\n${description}`
          : `${markdown.slice(0, firstNl)}\n\n${description}\n${markdown.slice(firstNl)}`;
    } else {
      markdown = `${description}\n\n${markdown}`;
    }
  }

  return {
    title: headMeta.title,
    description,
    ...(headMeta.noindex ? { noindex: true } : {}),
    markdown: markdown.trim(),
  };
}

/**
 * Cleans MDX content by stripping top-level ESM import/export statements while keeping Markdown prose and headings.
 */
export function cleanMdxBody(raw: string): string {
  const meta = extractNextMetadata(raw);
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let skippingMeta = false;
  let braceBalance = 0;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (skippingMeta) {
      for (const ch of line) {
        if (ch === "{") braceBalance++;
        else if (ch === "}") braceBalance--;
      }
      if (braceBalance <= 0) skippingMeta = false;
      continue;
    }
    if (/^\s*import\s+/.test(line)) continue;
    if (/^\s*export\s+const\s+metadata\b/.test(line)) {
      braceBalance = 0;
      for (const ch of line) {
        if (ch === "{") braceBalance++;
        else if (ch === "}") braceBalance--;
      }
      if (braceBalance > 0) skippingMeta = true;
      continue;
    }
    out.push(line);
  }

  let body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (meta.description && !body.includes(meta.description)) {
    body = body.startsWith("# ")
      ? body.replace(/^(# .+)$/m, `$1\n\n${meta.description}`)
      : `${meta.description}\n\n${body}`;
  }
  return body.trim();
}
