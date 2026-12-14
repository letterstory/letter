const sites = process.argv.slice(2);
const pick = (re, s) => [...s.matchAll(re)].map(m => m[1]);
for (const u of sites) {
  try {
    const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131 Safari/537.36' }, redirect: 'follow' });
    const h = await r.text();
    const header = h.match(/<header[\s\S]*?<\/header>/i)?.[0] || h.match(/<nav[\s\S]*?<\/nav>/i)?.[0] || '';
    const footer = h.match(/<footer[\s\S]*?<\/footer>/i)?.[0] || '';
    const css = pick(/<link[^>]+rel=["']?stylesheet["']?[^>]*href=["']([^"']+)/gi, h);
    const fonts = pick(/<link[^>]+href=["']([^"']*fonts\.(?:googleapis|bunny)[^"']*)/gi, h);
    const theme = h.match(/<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)/i)?.[1];
    const icon = h.match(/<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*href=["']([^"']+)/i)?.[1];
    const logo = header.match(/<svg[\s\S]*?<\/svg>/i) ? 'inline svg' : (header.match(/<img[^>]+src=["']([^"']+)/i)?.[1] || null);
    const links = pick(/<a[^>]*>([^<]{2,30})<\/a>/gi, header).map(s=>s.trim()).filter(Boolean).slice(0,8);
    let vars = 0, ff = new Set();
    for (const c of css.slice(0, 4)) { try { const t = await (await fetch(new URL(c, r.url))).text(); vars += (t.match(/--[\w-]+:\s*#[0-9a-f]{3,8}/gi)||[]).length; for (const m of t.matchAll(/font-family:\s*([^;}]+)/gi)) ff.add(m[1].split(',')[0].replace(/["']/g,'').trim()); } catch {} }
    const inlineStyle = (h.match(/<style[\s\S]*?<\/style>/gi)||[]).join('');
    vars += (inlineStyle.match(/--[\w-]+:\s*#[0-9a-f]{3,8}/gi)||[]).length;
    for (const m of inlineStyle.matchAll(/font-family:\s*([^;}]+)/gi)) ff.add(m[1].split(',')[0].replace(/["']/g,'').trim());
    console.log(`\n${u} [${r.status}] html=${(h.length/1024|0)}KB`);
    console.log(` header: ${header ? (header.length/1024|0)+'KB' : 'none'}  footer: ${footer ? (footer.length/1024|0)+'KB':'none'}  logo: ${logo}  icon: ${icon?'yes':'no'}  theme-color: ${theme||'-'}`);
    console.log(` stylesheets: ${css.length}  color vars: ${vars}  fonts: ${[...ff].slice(0,5).join(' | ')}`);
    console.log(` nav: ${links.join(' · ')}`);
  } catch (e) { console.log(u, 'ERR', e.message); }
}
