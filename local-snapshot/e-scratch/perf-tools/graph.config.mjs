const FE = 'file:///E:/scratch/truckopti-perf/frontend/node_modules';
const { defineConfig } = await import(`${FE}/vite/dist/node/index.js`);
const react = (await import(`${FE}/@vitejs/plugin-react/dist/index.js`)).default;
const heavy = /node_modules[\\/](three|@react-three|jspdf|html2canvas|@electric-sql|xlsx-js-style|papaparse|leaflet|react-leaflet|@react-google-maps|razorpay|@sentry|@supabase|crypto-js|@tanstack|react-hot-toast|lucide-react)[\\/]/;
const STUB = '\0pwa-stub';
const pwaStub = {
  name: 'pwa-stub',
  enforce: 'pre',
  resolveId(id) { if (id === 'virtual:pwa-register') return STUB; return null; },
  load(id) { if (id === STUB) return 'export function registerSW(){ return () => {} }'; return null; },
};
const graphPlugin = {
  name: 'graph-report',
  apply: 'build',
  buildEnd() {
    const ids = [...this.getModuleIds()];
    const info = new Map(ids.map((id) => [id, this.getModuleInfo(id)]));
    const entry = ids.find((i) => /src[\\/]main\.tsx$/.test(i));
    console.log('ids', ids.length, 'entry', entry, 'importedIds', info.get(entry)?.importedIds?.length);
    const parent = new Map([[entry, null]]);
    const q = [entry];
    while (q.length) {
      const cur = q.shift();
      for (const dep of info.get(cur)?.importedIds ?? []) {
        if (!parent.has(dep)) { parent.set(dep, cur); q.push(dep); }
      }
    }
    const short = (p) => p.replace(/^.*?(src[\\/]|node_modules[\\/])/, '$1');
    const chain = (id) => { const out = []; let c = id; while (c) { out.push(short(c)); c = parent.get(c); } return out.reverse(); };
    const hits = [...parent.keys()].filter((i) => heavy.test(i));
    const byPkg = {};
    for (const h of hits) {
      const m = h.match(/node_modules[\\/](@[^\\/]+[\\/][^\\/]+|[^\\/]+)/);
      const pkg = m ? m[1] : h;
      (byPkg[pkg] ??= []).push(h);
    }
    console.log('STATIC-REACHABLE from main.tsx: modules', parent.size);
    for (const [pkg, list] of Object.entries(byPkg)) {
      console.log('\nPKG', pkg, 'count', list.length);
      console.log('  chain:\n    ' + chain(list[0]).join('\n    -> '));
    }
  },
};
export default defineConfig({
  root: 'E:/scratch/truckopti-perf/frontend',
  logLevel: 'silent',
  plugins: [react(), pwaStub, graphPlugin],
  build: { outDir: 'E:/scratch/graph-out', emptyOutDir: true, write: false },
});
