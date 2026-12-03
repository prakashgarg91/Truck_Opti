const FE = 'file:///E:/scratch/truckopti-perf/frontend/node_modules';
const { defineConfig } = await import(`${FE}/vite/dist/node/index.js`);
const react = (await import(`${FE}/@vitejs/plugin-react/dist/index.js`)).default;
const STUB = '\0pwa-stub';
const pwaStub = {
  name: 'pwa-stub',
  enforce: 'pre',
  resolveId(id) { if (id === 'virtual:pwa-register') return STUB; return null; },
  load(id) { if (id === STUB) return 'export function registerSW(){ return () => {} }'; return null; },
};
const chunkDump = {
  name: 'chunk-dump',
  apply: 'build',
  generateBundle(_o, bundle) {
    for (const c of Object.values(bundle)) {
      if (c.type !== 'chunk') continue;
      if (!/^(three|pdf|ui|query|index)/.test(c.name)) continue;
      const mods = Object.keys(c.modules);
      console.log('CHUNK', c.fileName, 'modules', mods.length, 'static-imports', c.imports.join(','));
      const nm = mods.filter((m) => m.includes('node_modules')).map((m) => m.split('node_modules/').pop());
      console.log('   ' + nm.slice(0, 80).join('\n   '));
    }
  },
};
export default defineConfig({
  root: 'E:/scratch/truckopti-perf/frontend',
  logLevel: 'silent',
  plugins: [react(), pwaStub, chunkDump],
  build: {
    outDir: 'E:/scratch/graph-out', emptyOutDir: true, write: false,
    rollupOptions: { output: { manualChunks: {
      'three-vendor': ['three', '@react-three/fiber', '@react-three/drei'],
      'map-vendor': ['leaflet', 'react-leaflet'],
      'pdf-vendor': ['jspdf', 'html2canvas'],
      'excel-vendor': ['xlsx-js-style', 'papaparse'],
      'query-vendor': ['@tanstack/react-query'],
      'ui-vendor': ['lucide-react', 'react-hot-toast'],
      'pglite-vendor': ['@electric-sql/pglite'],
    } } } },
});
