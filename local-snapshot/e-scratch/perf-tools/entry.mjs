import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const dist = process.argv[2];
const gz = (p) => zlib.gzipSync(fs.readFileSync(path.join(dist, p)), { level: 9 }).length;
const raw = (p) => fs.statSync(path.join(dist, p)).size;
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const entry = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(m => m[1].replace(/^\//, 'x'))[0].replace(/^x/, '');
const preloads = [...html.matchAll(/<link rel="modulepreload"[^>]*href="([^"]+)"/g)].map(m => m[1].replace(/^\//, ''));
const css = [...html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map(m => m[1].replace(/^\//, ''));
// static import closure of entry chunk
const seen = new Set();
const walk = (f) => {
  if (seen.has(f)) return; seen.add(f);
  const src = fs.readFileSync(path.join(dist, f), 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) walk('assets/' + m[1]);
};
walk(entry);
const staticClosure = [...seen];
console.log('entry:', entry, 'raw', raw(entry), 'gzip', gz(entry));
console.log('modulepreload:', preloads.map(p => `${p} gzip=${gz(p)}`).join('\n  '));
console.log('css:', css.map(p => `${p} raw=${raw(p)} gzip=${gz(p)}`).join(' '));
console.log('static import closure of entry (' + staticClosure.length + ' files):');
let cg = 0, cr = 0;
for (const f of staticClosure) { console.log('  ', f, 'raw', raw(f), 'gzip', gz(f)); cg += gz(f); cr += raw(f); }
console.log('closure raw', cr, 'gzip', cg);
const union = new Set([...staticClosure, ...preloads]);
let ug = 0, ur = 0; for (const f of union) { ug += gz(f); ur += raw(f); }
const htmlG = zlib.gzipSync(Buffer.from(html), { level: 9 }).length;
const cssG = css.reduce((a, p) => a + gz(p), 0), cssR = css.reduce((a, p) => a + raw(p), 0);
console.log('index.html raw', html.length, 'gzip', htmlG);
console.log('union(static closure + modulepreload) js raw', ur, 'gzip', ug);
console.log(`INITIAL TRANSFER (html + css + union js): raw ${html.length + cssR + ur} B, gzip ${htmlG + cssG + ug} B = ${((htmlG + cssG + ug)/1024).toFixed(2)} KiB`);
