/**
 * P1-5 — wiring guard for the admin edge functions that return driver and agency rows.
 * The functions run under Deno and cannot be imported here, so this reads their source and checks that
 * every response carrying a driver or agency row passes it through the sensitive-field mask.
 *   node --test supabase/functions/_shared/admin-portal-masking.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const functionsDir = join(here, '..')

function readFunction(name: string): string {
  return readFileSync(join(functionsDir, name, 'index.ts'), 'utf8')
}

/** Bodies of every jsonResponse({ ... }) call in the source. */
function responseBodies(source: string): string[] {
  return [...source.matchAll(/jsonResponse\(\{([\s\S]*?)\}\)/g)].map((match) => match[1])
}

test('admin-portal-drivers imports the driver mask and masks every response that returns a driver', () => {
  const source = readFunction('admin-portal-drivers')

  assert.match(source, /import \{ maskDriverRow \} from '\.\.\/_shared\/sensitive-mask\.ts'/)

  const driverBodies = responseBodies(source).filter((body) => /\bdrivers?\s*:/.test(body))
  assert.ok(driverBodies.length >= 5, `expected list, get, approve, reject and suspend responses, found ${driverBodies.length}`)

  for (const body of driverBodies) {
    assert.match(body, /maskDriverRow/, `unmasked driver response: ${body.trim()}`)
  }
})

test('admin-portal-agencies imports the agency mask and masks every response that returns an agency', () => {
  const source = readFunction('admin-portal-agencies')

  assert.match(source, /import \{ maskAgencyRow \} from '\.\.\/_shared\/sensitive-mask\.ts'/)

  const agencyBodies = responseBodies(source).filter((body) => /\b(agency|agencies)\s*:/.test(body))
  assert.ok(agencyBodies.length >= 4, `expected list, approve, reject and suspend responses, found ${agencyBodies.length}`)

  for (const body of agencyBodies) {
    assert.match(body, /maskAgencyRow/, `unmasked agency response: ${body.trim()}`)
  }
})

test('no admin edge response returns a raw driver or agency row from the database', () => {
  for (const name of ['admin-portal-drivers', 'admin-portal-agencies']) {
    const source = readFunction(name)
    assert.doesNotMatch(source, /jsonResponse\(\{\s*(driver|agency)\s*:\s*data\s*\}\)/, `${name} returns raw data`)
    assert.doesNotMatch(
      source,
      /(drivers|agencies)\s*:\s*\w+\.slice\(0, LIST_ROW_CAP\)(?!\.map\(mask(Driver|Agency)Row\))/,
      `${name} returns an unmasked page of rows`,
    )
  }
})
