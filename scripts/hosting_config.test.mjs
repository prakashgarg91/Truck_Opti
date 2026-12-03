import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const redirects = fs.readFileSync('frontend/public/_redirects', 'utf8')
const headersRaw = fs.readFileSync('frontend/public/_headers', 'utf8')
const hostingDoc = fs.readFileSync('docs/HOSTING-CLOUDFLARE-PAGES.md', 'utf8')
const envExample = fs.readFileSync('frontend/.env.example', 'utf8')

// Parse a Cloudflare Pages _headers file into path -> [directive, ...],
// skipping comments, the same way the Pages build does.
function parseHeaderBlocks(text) {
  const blocks = new Map()
  let currentPath = null
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (/^\s/.test(line)) {
      if (currentPath) blocks.get(currentPath).push(trimmed.toLowerCase())
    } else {
      currentPath = trimmed
      if (!blocks.has(currentPath)) blocks.set(currentPath, [])
    }
  }
  return blocks
}

test('_redirects serves index.html for every route with HTTP 200 (SPA fallback)', () => {
  const rules = redirects
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  assert.ok(
    rules.some((rule) => /^\/\*\s+\/index\.html\s+200$/.test(rule)),
    `_redirects must contain the rule "/*  /index.html  200", found: ${JSON.stringify(rules)}`
  )
})

test('_headers applies the required security headers to all paths', () => {
  const all = parseHeaderBlocks(headersRaw).get('/*') || []
  for (const directive of [
    'x-content-type-options: nosniff',
    'referrer-policy: strict-origin-when-cross-origin',
    'x-frame-options: deny',
  ]) {
    assert.ok(all.includes(directive), `missing "${directive}" under /* in _headers`)
  }
  const permissions = all.find((d) => d.startsWith('permissions-policy:'))
  assert.ok(permissions, 'missing Permissions-Policy under /* in _headers')
  assert.match(permissions, /geolocation=\(self\)/, 'Permissions-Policy must allow geolocation for self only')
  assert.match(permissions, /camera=\(self\)/, 'Permissions-Policy must allow camera for self only')
})

test('_headers sets no Content-Security-Policy directive', () => {
  for (const [path, directives] of parseHeaderBlocks(headersRaw)) {
    for (const directive of directives) {
      assert.ok(
        !directive.startsWith('content-security-policy'),
        `_headers must not set a Content-Security-Policy (would break Razorpay/Google/Maps); found "${directive}" under ${path}`
      )
    }
  }
})

test('_headers caches /assets/* immutably and revalidates /index.html', () => {
  const blocks = parseHeaderBlocks(headersRaw)
  assert.match(
    (blocks.get('/assets/*') || []).join('\n'),
    /cache-control:\s*public,\s*max-age=31536000,\s*immutable/
  )
  assert.match((blocks.get('/index.html') || []).join('\n'), /cache-control:\s*no-cache/)
})

test('every VITE_ name mentioned in the hosting doc exists in frontend/.env.example', () => {
  const mentioned = new Set(hostingDoc.match(/VITE_[A-Z0-9_]+/g) || [])
  assert.ok(mentioned.size >= 8, 'expected the hosting doc to list the VITE_ variables')
  for (const name of mentioned) {
    assert.ok(
      envExample.includes(name),
      `${name} appears in docs/HOSTING-CLOUDFLARE-PAGES.md but not in frontend/.env.example`
    )
  }
})

test('_headers keeps public tracking links (/t/*) out of search engines', () => {
  const tracking = parseHeaderBlocks(headersRaw).get('/t/*') || []
  assert.ok(tracking.includes('x-robots-tag: noindex, nofollow'), 'missing X-Robots-Tag under /t/* in _headers')
  assert.match(fs.readFileSync('frontend/public/robots.txt', 'utf8'), /^Disallow: \/t\/$/m)
})
