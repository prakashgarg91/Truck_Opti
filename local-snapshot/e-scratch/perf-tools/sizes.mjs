import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const dist = process.argv[2];
const assets = path.join(dist, 'assets');
const rows = [];
for (const f of fs.readdirSync(assets)) {
  if (!/\.(js|css)$/.test(f)) continue;
  const buf = fs.readFileSync(path.join(assets, f));
  rows.push({ f, ext: path.extname(f), raw: buf.length, gz: zlib.gzipSync(buf, { level: 9 }).length });
}
rows.sort((a, b) => b.raw - a.raw);
const kb = (n) => (n / 1024).toFixed(2);
let tj = 0, tjg = 0, tc = 0, tcg = 0;
for (const r of rows) { if (r.ext === '.js') { tj += r.raw; tjg += r.gz; } else { tc += r.raw; tcg += r.gz; } }
console.log('file | raw KiB | gzip KiB');
for (const r of rows) console.log(`${r.f} | ${kb(r.raw)} | ${kb(r.gz)}`);
console.log(`TOTAL JS: raw ${kb(tj)} KiB, gzip ${kb(tjg)} KiB (${rows.filter(r=>r.ext==='.js').length} files)`);
console.log(`TOTAL CSS: raw ${kb(tc)} KiB, gzip ${kb(tcg)} KiB (${rows.filter(r=>r.ext==='.css').length} files)`);
