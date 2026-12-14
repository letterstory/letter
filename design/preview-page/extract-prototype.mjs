// Prototype brand-kit extractor: homepage HTML + its CSS, no browser.
const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131 Safari/537.36' };
const get = async (u) => { const r = await fetch(u, { headers: UA, redirect: 'follow' }); return { url: r.url, text: await r.text(), type: r.headers.get('content-type') || '' }; };
const hex = (s) => { s = s.toLowerCase(); if (s.length === 4) s = '#' + [...s.slice(1)].map(c => c + c).join(''); return s.slice(0, 7); };
const rgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = (h) => { const [r, g, b] = rgb(h).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
const sat = (h) => { const [r, g, b] = rgb(h); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx ? (mx - mn) / mx : 0; };
export async function extract(site) {
  const home = await get(site);
  const h = home.text;
  const abs = (u) => { try { return new URL(u, home.url).href; } catch { return null; } };
  const header = h.match(/<header[\s\S]*?<\/header>/i)?.[0] || h.match(/<nav[\s\S]*?<\/nav>/i)?.[0] || h.slice(0, 40000);
  // css
  const sheets = [...h.matchAll(/<link[^>]+rel=["']?stylesheet["']?[^>]*href=["']([^"']+)/gi)].map(m => abs(m[1])).filter(Boolean);
  let css = (h.match(/<style[\s\S]*?<\/style>/gi) || []).join('\n');
  for (const s of sheets.slice(0, 6)) { try { css += '\n' + (await get(s)).text; } catch {} }
  // colours: count every hex in CSS; the body/html background; theme-color; button-ish rules
  const counts = new Map();
  for (const m of css.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) { const c = hex(m[0]); counts.set(c, (counts.get(c) || 0) + 1); }
  const theme = h.match(/<meta[^>]+name=["']theme-color["'][^>]+content=["'](#[0-9a-fA-F]{3,6})/i)?.[1];
  const bodyBg = css.match(/(?:^|[}\s])(?:html|body)\s*\{[^}]*background(?:-color)?:\s*(#[0-9a-fA-F]{3,6})/i)?.[1];
  const ranked = [...counts].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  const neutrals = ranked.filter(c => sat(c) < .12);
  const bg = hex(bodyBg || theme || neutrals[0] || '#ffffff');
  const dark = lum(bg) < .2;
  const ink = neutrals.filter(c => Math.abs(lum(c) - lum(bg)) > .55)[0] || (dark ? '#f5f5f5' : '#111111');
  const accent = ranked.filter(c => sat(c) > .45 && lum(c) > .06 && lum(c) < .75)[0] || ink;
  // fonts: @font-face families and google font links, then the first families used in font-family
  const faces = [...css.matchAll(/@font-face\s*\{[^}]*font-family:\s*["']?([^;"'}]+)["']?[^}]*src:[^}]*url\(["']?([^)"']+\.woff2)/gi)].map(m => ({ family: m[1].trim(), url: abs(m[2]) }));
  const google = [...h.matchAll(/<link[^>]+href=["']([^"']*fonts\.googleapis[^"']*)/gi)].map(m => m[1].replace(/&amp;/g, '&'));
  const families = [...new Set([...css.matchAll(/font-family:\s*([^;}]+)/gi)].map(m => m[1].split(',')[0].replace(/["']/g, '').trim()).filter(f => !/^(var\(|inherit|initial|sans-serif|serif|monospace|system-ui|-apple)/i.test(f) && !/fallback/i.test(f)))];
  const faceNames = [...new Set(faces.map(f => f.family).filter(f => !/fallback/i.test(f)))];
  // logo: first inline svg or img in the header, favicon
  const svg = header.match(/<svg[\s\S]*?<\/svg>/i)?.[0];
  const img = header.match(/<img[^>]+src=["']([^"']+)/i)?.[1];
  const icon = h.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]*href=["']([^"']+)/i)?.[1] || h.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["'](?:shortcut )?icon/i)?.[1];
  // nav: short link texts in the header
  const nav = [...header.matchAll(/<a[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map(m => ({ href: abs(m[1]), text: m[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() }))
    .filter(l => l.text.length > 1 && l.text.length < 24);
  const seen = new Set(); const links = nav.filter(l => !seen.has(l.text) && seen.add(l.text));
  const cta = links.find(l => /sign ?up|get started|start|try|book|demo|contact/i.test(l.text));
  return {
    name: (h.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i)?.[1]) || new URL(home.url).hostname.replace(/^www\./, ''),
    colors: { bg, ink, accent, scheme: dark ? 'dark' : 'light' },
    fonts: { heading: faceNames[0] || families[0] || null, body: faceNames[1] || families[1] || faceNames[0] || null, faces: faces.slice(0, 6), google },
    logo: svg ? { svg: svg.slice(0, 20000) } : img ? { src: abs(img) } : null,
    icon: icon ? abs(icon) : null,
    nav: links.filter(l => l !== cta).slice(0, 5), cta: cta || null,
  };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  for (const s of process.argv.slice(2)) { const k = await extract(s); const show = { ...k, logo: k.logo?.svg ? `inline svg ${k.logo.svg.length}b` : k.logo, fonts: { ...k.fonts, faces: k.fonts.faces.map(f => f.family + ' ' + f.url.slice(-40)) } }; console.log(JSON.stringify(show, null, 1)); }
}
