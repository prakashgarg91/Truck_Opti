/**
 * Clipy video evidence for the local journey (`npm run test:journey:video`).
 *
 * With JOURNEY_VIDEO=1, run.mjs records every browser context to a WebM (Playwright recordVideo). After the
 * journey, this module turns each video into a Clipy local bundle (recording.arec + frames/ + transcript.json)
 * with `clipy context import <video> --local --transcript <steps.srt>`. The transcript is written from the
 * journey itself: one cue per step (PASS / FAIL / HOSTED-ONLY + detail), a "still waiting" cue in the middle of
 * every slow step (so a spinner or a stuck screen gets its own frame), and one cue per console or page error.
 * Clipy makes a key moment and a screenshot for every cue, so an agent can read the AREC and look at the exact
 * frame where a step failed.
 *
 * Local mode only: no Clipy account, nothing uploaded, no model provider (CLIPY_TRANSCRIBE=none).
 * Needs the Clipy CLI on PATH (`npm i -g @clipy/cli`) or CLIPY_BIN pointing at it, plus ffmpeg (Clipy uses it).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export const SLOW_STEP_MS = 8000

const TAG = { pass: 'PASS', fail: 'FAIL', 'hosted-only': 'HOSTED-ONLY', skipped: 'SKIP' }

/** 00:01:02,345 */
export function srtTime(ms) {
  const v = Math.max(0, Math.round(ms))
  const h = Math.floor(v / 3600000)
  const m = Math.floor((v % 3600000) / 60000)
  const s = Math.floor((v % 60000) / 1000)
  const r = v % 1000
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`
}

const oneLine = (t, max = 220) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * Cues for one context's video. `steps` are the journey steps (with context, startedAt, endedAt);
 * `t0` is when that context's video started (epoch ms). Errors: [{ text, at }].
 */
export function cuesForContext({ label, steps, t0, consoleErrors = [], pageErrors = [], noise = /ERR_BLOCKED_BY_CLIENT/ }) {
  const cues = []
  for (const s of steps.filter((x) => x.context === label && Number.isFinite(x.startedAt))) {
    const start = s.startedAt - t0
    const end = Math.max(start + 1000, (s.endedAt ?? s.startedAt) - t0)
    if (end - start >= SLOW_STEP_MS) {
      cues.push({ startMs: start + Math.min(5000, (end - start) / 2), endMs: start + Math.min(5000, (end - start) / 2) + 1000, text: `still waiting: ${s.name} (${Math.round((end - start) / 1000)} s in all) - check for a spinner or stuck screen` })
    }
    const why = s.status === 'fail' ? s.failure?.error : s.detail
    // the cue sits at the END of the step, where the outcome (or the failure state) is on screen
    cues.push({ startMs: Math.max(start, end - 1000), endMs: end + 500, text: `${TAG[s.status] ?? s.status}: ${s.name}${why ? ` - ${oneLine(why)}` : ''}` })
  }
  for (const e of consoleErrors) if (!noise.test(e.text)) cues.push({ startMs: e.at - t0, endMs: e.at - t0 + 800, text: `console error: ${oneLine(e.text, 160)}` })
  for (const e of pageErrors) cues.push({ startMs: e.at - t0, endMs: e.at - t0 + 800, text: `page error: ${oneLine(e.text, 160)}` })
  return cues.filter((c) => c.startMs >= 0).sort((a, b) => a.startMs - b.startMs)
}

export function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.startMs)} --> ${srtTime(Math.max(c.endMs, c.startMs + 200))}\n${c.text}\n`).join('\n')
}

function clipy(args) {
  const bin = process.env.CLIPY_BIN || 'clipy'
  // the transcript comes from the journey (--transcript), so no speech model is needed
  const env = { ...process.env, CLIPY_TRANSCRIBE: 'none' }
  // Windows: clipy is clipy.cmd, which needs a shell
  return spawnSync(bin, args, { env, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true, timeout: 600000 })
}

export function clipyAvailable() {
  const r = clipy(['--version'])
  return r.status === 0 ? r.stdout.trim() : null
}

/**
 * Build one Clipy bundle per recorded context. `videos`: [{ label, path, t0, consoleErrors, pageErrors }].
 * Returns [{ label, ok, arec, frames, moments, failed, error }] and writes <outRoot>/INDEX.md.
 */
export function buildClipyBundles({ videos, steps, outRoot }) {
  mkdirSync(outRoot, { recursive: true })
  const version = clipyAvailable()
  const results = []
  for (const v of videos) {
    const res = { label: v.label, ok: false }
    results.push(res)
    if (!v.path || !existsSync(v.path)) {
      res.error = 'no video file'
      continue
    }
    const cues = cuesForContext({ label: v.label, steps, t0: v.t0, consoleErrors: v.consoleErrors, pageErrors: v.pageErrors })
    const srt = join(outRoot, `${v.label}.srt`)
    writeFileSync(srt, toSrt(cues))
    res.failed = steps.filter((s) => s.context === v.label && s.status === 'fail').map((s) => s.name)
    if (!version) {
      res.error = 'clipy CLI not found (npm i -g @clipy/cli, or set CLIPY_BIN); video and .srt kept'
      res.video = v.path
      continue
    }
    const out = join(outRoot, v.label)
    const r = clipy(['context', 'import', v.path, '--local', '--transcript', srt, '--out', out, '--title', `Truck Opti journey: ${v.label}`, '--force', '--json'])
    const last = (r.stdout || '').trim().split('\n').filter(Boolean).pop() ?? ''
    try {
      const j = JSON.parse(last)
      Object.assign(res, { ok: !!j.ok, arec: j.arec, frames: j.frames, moments: j.moments, warnings: j.warnings })
      if (!j.ok) res.error = oneLine(j.error ?? `clipy exited ${r.status}`, 400)
    } catch {
      res.error = oneLine(`${r.stderr || ''} ${r.stdout || ''}`, 400) || `clipy exited ${r.status}`
    }
  }
  const lines = [`# Truck Opti journey: Clipy recordings`, '', `Clipy ${version ?? 'not installed'} (local mode, nothing uploaded).`, '']
  for (const r of results) {
    lines.push(`## ${r.label}`)
    if (r.ok) lines.push(`- AREC: ${relative(outRoot, r.arec).replace(/\\/g, '/')} (${r.moments} moments, ${r.frames} frames)`)
    else lines.push(`- not built: ${r.error}`)
    lines.push(`- failed steps: ${r.failed?.length ? r.failed.join('; ') : 'none'}`, '')
  }
  writeFileSync(join(outRoot, 'INDEX.md'), lines.join('\n'))
  return results
}
