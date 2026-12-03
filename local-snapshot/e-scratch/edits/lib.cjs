const fs = require('fs')
// Load a CRLF file as LF, apply replacements, write back as CRLF.
function editFile(p, pairs) {
  let s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
  for (const [oldS, newS] of pairs) {
    const n = s.split(oldS).length - 1
    if (n !== 1) throw new Error('count ' + n + ' for: ' + oldS.slice(0, 100))
    s = s.replace(oldS, () => newS)
  }
  fs.writeFileSync(p, s.replace(/\n/g, '\r\n'))
  console.log('edited ' + p)
}
module.exports = { editFile }
