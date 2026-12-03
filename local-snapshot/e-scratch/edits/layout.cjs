const fs = require('fs')
const { editFile } = require('./lib.cjs')
const p = process.argv[2]
editFile(p, [
[`              <p className="text-xs text-slate-400 mt-1 truncate max-w-[140px]">`,
 `              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate max-w-[140px]">`],
[`<p className="text-xs font-semibold text-slate-400 uppercase tracking-wider px-3 mb-3">Menu</p>`,
 `<p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider px-3 mb-3">Menu</p>`],
[`            <p className="text-xs text-slate-400 truncate max-w-[140px]">`,
 `            <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[140px]">`],
[`<p className="px-4 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider text-slate-400">More</p>`,
 `<p className="px-4 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">More</p>`],
])
// Bottom-nav inactive labels appear twice (tab links and the More button): fix both.
let s = fs.readFileSync(p, 'utf8')
const oldNav = `: 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'`
const newNav = `: 'text-slate-500 hover:text-slate-600 dark:text-slate-400 dark:hover:text-slate-300'`
const n = s.split(oldNav).length - 1
if (n !== 2) throw new Error('nav count ' + n)
s = s.split(oldNav).join(newNav)
fs.writeFileSync(p, s)
console.log('nav labels fixed: ' + n)
