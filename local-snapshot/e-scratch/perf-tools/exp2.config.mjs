// Experiment only (not an app change): drop manual chunks for three, jspdf/html2canvas,
// leaflet, xlsx, pglite; keep only query-vendor and ui-vendor. Output to E:/scratch/exp2-dist.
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
const manual = (id) => {
  if (!id.includes('node_modules')) return undefined;
  if (/node_modules\/(lucide-react|react-hot-toast)\//.test(id)) return 'ui-vendor';
  if (/node_modules\/@tanstack\//.test(id)) return 'query-vendor';
  return undefined;
};
export default defineConfig({
  root: 'E:/scratch/truckopti-perf/frontend',
  logLevel: 'silent',
  plugins: [react(), pwaStub],
  build: {
    outDir: 'E:/scratch/exp2-dist',
    emptyOutDir: true,
    rollupOptions: { output: { manualChunks: manual } },
  },
});
