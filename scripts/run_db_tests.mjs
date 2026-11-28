#!/usr/bin/env node
// Runs every scripts/*.db.test.mjs suite sequentially (the same set release_gates
// gate 2 discovers) and exits non-zero on the first failure. Used by CI and by
// anyone who wants the DB battery without the full release runner.
//
//   node scripts/run_db_tests.mjs            run all suites
//   node scripts/run_db_tests.mjs <filter>   only suites whose name contains <filter>

import { spawn, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const filter = process.argv[2] || ''

const suites = readdirSync(join(ROOT, 'scripts'))
  .filter((f) => f.endsWith('.db.test.mjs'))
  .sort()
  .filter((f) => f.includes(filter))

if (suites.length === 0) {
  console.error(`run_db_tests: no suite matches "${filter}"`)
  process.exit(2)
}

function killTree(child) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGKILL')
  }
}

function runSuite(file) {
  return new Promise((done) => {
    const child = spawn('node', [join('scripts', file)], { cwd: ROOT, windowsHide: true })
    let output = ''
    const onData = (c) => {
      output += c.toString('utf8')
      if (output.length > 2_000_000) output = output.slice(-2_000_000)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    const timer = setTimeout(() => killTree(child), 10 * 60_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, output })
    })
  })
}

let failed = 0
for (const file of suites) {
  process.stdout.write(`[db] ${file} ... `)
  const { code, output } = await runSuite(file)
  if (code === 0) {
    const m = [...output.matchAll(/(\d+)\/(\d+) cases passed/g)].pop()
    console.log(`PASS${m ? ` (${m[1]}/${m[2]} cases)` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL (exit ${code})`)
    const lines = output.trimEnd().split(/\r?\n/)
    for (const line of lines.slice(-40)) console.log(`    ${line}`)
  }
}

console.log(`\nrun_db_tests: ${suites.length - failed}/${suites.length} suites passed${filter ? ` (filter: ${filter})` : ''}`)
process.exit(failed === 0 ? 0 : 1)
