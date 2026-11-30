#!/usr/bin/env node
// Owner-run helper: copy the Razorpay TEST keys from the git-ignored .env.proof into the PILOT Supabase
// project's function secrets. Run it yourself after `npx supabase login` (agents never enter secrets).
//
//   node scripts/prod/set_pilot_razorpay_secrets.mjs --dry-run     (checks only, sets nothing)
//   node scripts/prod/set_pilot_razorpay_secrets.mjs               (sets the three secrets on the pilot)
//
// Safety: only the pilot project ref is allowed; the key id must be a Razorpay TEST key (rzp_test_...);
// values are passed to the CLI as arguments and are never printed.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PILOT_REF = 'ekyposovbburubgnlfrl'
const NAMES = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']
const dry = process.argv.includes('--dry-run')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const env = {}
for (const line of readFileSync(join(root, '.env.proof'), 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
  if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
}
const missing = NAMES.filter((n) => !env[n])
if (missing.length) { console.error(`Missing in .env.proof: ${missing.join(', ')}`); process.exit(1) }
if (!/^rzp_test_/.test(env.RAZORPAY_KEY_ID)) { console.error('RAZORPAY_KEY_ID is not a TEST key (rzp_test_...). Refusing: the pilot stays in test mode.'); process.exit(1) }

console.log(`Target: pilot project ${PILOT_REF}. Test key id present, secret present, webhook secret present.`)
if (dry) { console.log('Dry run: nothing set.'); process.exit(0) }

const args = ['supabase', 'secrets', 'set', ...NAMES.map((n) => `${n}=${env[n]}`), '--project-ref', PILOT_REF]
const r = spawnSync('npx', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' })
const out = `${r.stdout}${r.stderr}`.split(/\r?\n/).map((l) => NAMES.reduce((s, n) => s.split(env[n]).join('<hidden>'), l)).join('\n')
console.log(out.trim())
process.exit(r.status === 0 ? 0 : 1)
