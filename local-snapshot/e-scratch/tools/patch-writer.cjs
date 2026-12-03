const fs = require('fs')
const f = 'E:/scratch/truckopti-journey4/scripts/staging/hosted_journey.browser.mjs'
let s = fs.readFileSync(f, 'utf8')
const rep = (a, b) => {
  if (s.split(a).length !== 2) throw new Error('match count is not 1: ' + a.slice(0, 70))
  s = s.replace(a, () => b)
}
rep('  if (ONLY_STEPS && existsSync(NEW_JSON)) {',
  '  const TARGET_JSON = PAGES_ONLY ? PAGES_JSON : NEW_JSON\n  const TARGET_MD = PAGES_ONLY ? PAGES_MD : NEW_MD\n  if (ONLY_STEPS && !PAGES_ONLY && existsSync(NEW_JSON)) {')
rep('  writeFileSync(NEW_JSON, JSON.stringify(report, null, 2) + \'\n\')',
  '  writeFileSync(TARGET_JSON, JSON.stringify(report, null, 2) + \'\n\')')
rep("    '# Hosted staging journey: new agency features',",
  "    PAGES_ONLY ? '# Hosted staging journey: reports, availability, suggest-all and drivers (n8 to n11)' : '# Hosted staging journey: new agency features',")
rep("  writeFileSync(NEW_MD, lines.join('\n'))",
  "  writeFileSync(TARGET_MD, lines.join('\n'))")
fs.writeFileSync(f, s)
console.log('patched')
