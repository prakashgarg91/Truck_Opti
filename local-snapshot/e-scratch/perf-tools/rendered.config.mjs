const base = (await import('file:///E:/scratch/perf-tools/chunks.config.mjs')).default;
const pkgOf = (id) => { const m = id.split('node_modules/').pop(); if (!id.includes('node_modules/')) return 'APP:' + id.replace(/^.*?src\//, 'src/').split('/').slice(0,2).join('/'); const parts = m.split('/'); return parts[0].startsWith('@') ? parts[0] + '/' + parts[1] : parts[0]; };
const report = {
  name: 'rendered-report', apply: 'build',
  generateBundle(_o, bundle) {
    for (const c of Object.values(bundle)) {
      if (c.type !== 'chunk' || !/^(index|three-vendor|pdf-vendor)$/.test(c.name)) continue;
      const agg = {};
      for (const [id, info] of Object.entries(c.modules)) { const k = pkgOf(id); agg[k] = (agg[k] || 0) + info.renderedLength; }
      const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 14);
      console.log('REPORT', c.fileName, 'total rendered bytes', Object.values(agg).reduce((a,b)=>a+b,0));
      for (const [k, v] of top) console.log('   ', String(v).padStart(8), k);
    }
  },
};
export default { ...base, plugins: [...base.plugins, report] };
