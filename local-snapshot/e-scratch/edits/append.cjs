// Usage: node append.cjs <target> <snippetFile>  (appends snippet, CRLF)
const fs = require('fs')
const [target, snippet] = process.argv.slice(2)
let s = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n')
const add = fs.readFileSync(snippet, 'utf8').replace(/\r\n/g, '\n')
s = s.replace(/\n*$/, '\n') + add
fs.writeFileSync(target, s.replace(/\n/g, '\r\n'))
console.log('appended to ' + target)
