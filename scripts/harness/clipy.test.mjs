// node --test scripts/harness/clipy.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildClipyBundles, clipyAvailable, cuesForContext, srtTime, toSrt } from './clipy.mjs'

const T0 = 1_800_000_000_000
const steps = [
  { name: 'sign in', status: 'pass', detail: '', context: 'owner', startedAt: T0 + 1000, endedAt: T0 + 3000 },
  { name: 'book from packing', status: 'fail', failure: { error: 'Booking Confirmed\nbut no shipment row' }, context: 'owner', startedAt: T0 + 4000, endedAt: T0 + 16000 },
  { name: 'accept invite', status: 'pass', context: 'finance', startedAt: T0 + 2000, endedAt: T0 + 2500 },
  { name: 'old step without timing', status: 'pass', context: 'owner' },
]

test('srtTime formats hours, minutes, seconds and millis', () => {
  assert.equal(srtTime(0), '00:00:00,000')
  assert.equal(srtTime(3723456), '01:02:03,456')
  assert.equal(srtTime(-5), '00:00:00,000')
})

test('cues: one per step of this context, a waiting cue for slow steps, errors, sorted', () => {
  const cues = cuesForContext({
    label: 'owner',
    steps,
    t0: T0,
    consoleErrors: [{ text: 'TypeError: x is undefined', at: T0 + 9000 }, { text: 'net::ERR_BLOCKED_BY_CLIENT', at: T0 + 9100 }],
    pageErrors: [{ text: 'Uncaught boom', at: T0 + 10000 }],
  })
  const texts = cues.map((c) => c.text)
  assert.deepEqual(texts, [
    'PASS: sign in',
    'still waiting: book from packing (12 s in all) - check for a spinner or stuck screen',
    'console error: TypeError: x is undefined',
    'page error: Uncaught boom',
    'FAIL: book from packing - Booking Confirmed but no shipment row',
  ])
  assert.equal(cues[0].startMs, 2000) // at the end of the step, where the outcome is on screen
  assert.equal(cues[1].startMs, 9000)
  assert.ok(cues.every((c, i) => i === 0 || c.startMs >= cues[i - 1].startMs))
})

test('toSrt numbers cues and never writes an empty duration', () => {
  const srt = toSrt([{ startMs: 1000, endMs: 1000, text: 'a' }, { startMs: 2000, endMs: 3000, text: 'b' }])
  assert.equal(srt, '1\n00:00:01,000 --> 00:00:01,200\na\n\n2\n00:00:02,000 --> 00:00:03,000\nb\n')
})

test('buildClipyBundles keeps the .srt and says why when there is no video', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clipy-test-'))
  try {
    const r = buildClipyBundles({ videos: [{ label: 'owner', path: null, t0: T0 }], steps, outRoot: dir })
    assert.equal(r[0].ok, false)
    assert.equal(r[0].error, 'no video file')
    assert.match(readFileSync(join(dir, 'INDEX.md'), 'utf8'), /## owner/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const haveTools = clipyAvailable() && spawnSync('ffmpeg', ['-version']).status === 0
test('end to end: a WebM becomes a Clipy bundle with a frame per cue', { skip: !haveTools && 'clipy or ffmpeg not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'clipy-e2e-'))
  try {
    const video = join(dir, 'owner.webm')
    const ff = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=18:size=640x360:rate=10', '-c:v', 'libvpx', video])
    assert.equal(ff.status, 0, String(ff.stderr))
    const r = buildClipyBundles({ videos: [{ label: 'owner', path: video, t0: T0, consoleErrors: [], pageErrors: [] }], steps, outRoot: join(dir, 'clipy') })
    assert.equal(r[0].ok, true, r[0].error)
    assert.equal(r[0].moments, 3)
    assert.ok(existsSync(r[0].arec))
    assert.deepEqual(r[0].failed, ['book from packing'])
    assert.match(readFileSync(r[0].arec, 'utf8'), /FAIL: book from packing/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
