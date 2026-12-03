import fs from 'node:fs';
import path from 'node:path';
const dist = process.argv[2];
const sw = fs.readFileSync(path.join(dist, 'sw-v2.js'), 'utf8');
const urls = [...sw.matchAll(/url:\s*"([^"]+)"/g)].map(m => m[1]);
let total = 0; const cat = {};
for (const u of urls) {
  const p = path.join(dist, u);
  const size = fs.existsSync(p) ? fs.statSync(p).size : 0;
  total += size;
  const k = u.includes('/assets/') ? (u.match(/assets\/(.*?)-[A-Za-z0-9_-]{6,}\./)?.[1] ? (u.endsWith('.js') ? (/vendor/.test(u) ? 'vendor-js' : (/Page|Dashboard|Layout|Map|Viewer/.test(u)? 'page-js':'other-js')) : 'css') : 'other') : path.extname(u) || 'root';
  cat[k] = cat[k] || { n: 0, bytes: 0 };
  cat[k].n++; cat[k].bytes += size;
}
console.log('precache entries', urls.length, 'total raw KiB', (total/1024).toFixed(1));
for (const [k, v] of Object.entries(cat)) console.log(k, v.n, (v.bytes/1024).toFixed(1) + ' KiB');
console.log('largest:', urls.map(u => [u, fs.statSync(path.join(dist,u)).size]).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([u,s])=>`${u} ${(s/1024).toFixed(1)}KiB`).join('\n  '));
console.log('non-asset root urls:', urls.filter(u => !u.startsWith('assets/')).join(', '));
