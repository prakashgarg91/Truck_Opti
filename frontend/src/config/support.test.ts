import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Owner decision (docs/FABLE-RULINGS-2026-11-18-C.md §3): support is EMAIL ONLY.
// The platform support phone number must not come back in any visitor-facing
// surface. These tests fail if it does.
const FORBIDDEN_DIGITS = ['99993', '9999352050']
const DEFAULT_SUPPORT_EMAIL = 'prakashgarg91@gmail.com'
const here = dirname(fileURLToPath(import.meta.url))
const frontendRoot = join(here, '..', '..')

// The config resolves VITE_SUPPORT_EMAIL once at import time, so every env
// scenario must stub the variable first and then import the module fresh.
async function importSupport(): Promise<typeof import('./support')> {
    vi.resetModules()
    return import('./support')
}

function listFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === 'graphify-out' || name === 'node_modules') continue
        const full = join(dir, name)
        if (statSync(full).isDirectory()) {
            listFiles(full, out)
        } else {
            out.push(full)
        }
    }
    return out
}

const INVALID_OVERRIDES: Array<{ label: string; value: string }> = [
    { label: 'empty string', value: '' },
    { label: 'whitespace only', value: '   ' },
    { label: 'no @', value: 'support.truckopti.app' },
    { label: 'no dot after @', value: 'support@truckopti' },
    { label: 'two @', value: 'support@@truckopti.app' },
    { label: 'space inside', value: 'sup port@truckopti.app' },
    { label: 'tel: prefix', value: 'tel:+919999352050' },
]

describe('support config', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('exports the default support email and no phone/tel surface when VITE_SUPPORT_EMAIL is unset', async () => {
        vi.stubEnv('VITE_SUPPORT_EMAIL', undefined)
        const support = await importSupport()
        expect(support.SUPPORT_EMAIL).toBe(DEFAULT_SUPPORT_EMAIL)
        expect(support.SUPPORT_PATH).toBe('/support')
        const phoneExports = Object.keys(support).filter((key) => /PHONE|TEL/i.test(key))
        expect(phoneExports).toEqual([])
        const exportValues = Object.values(support).filter((value): value is string => typeof value === 'string')
        for (const value of exportValues) {
            expect(value.toLowerCase()).not.toContain('tel:')
            for (const digits of FORBIDDEN_DIGITS) {
                expect(value).not.toContain(digits)
            }
        }
    })

    it('uses a valid VITE_SUPPORT_EMAIL override', async () => {
        vi.stubEnv('VITE_SUPPORT_EMAIL', 'support@truckopti.app')
        const support = await importSupport()
        expect(support.SUPPORT_EMAIL).toBe('support@truckopti.app')
    })

    it('trims surrounding whitespace off the override before using it', async () => {
        vi.stubEnv('VITE_SUPPORT_EMAIL', '  support@truckopti.app \n')
        const support = await importSupport()
        expect(support.SUPPORT_EMAIL).toBe('support@truckopti.app')
    })

    it.each(INVALID_OVERRIDES)('ignores an invalid override ($label) and keeps the default', async ({ value }) => {
        vi.stubEnv('VITE_SUPPORT_EMAIL', value)
        const support = await importSupport()
        expect(support.SUPPORT_EMAIL).toBe(DEFAULT_SUPPORT_EMAIL)
        expect(support.SUPPORT_EMAIL.toLowerCase()).not.toContain('tel:')
        for (const digits of FORBIDDEN_DIGITS) {
            expect(support.SUPPORT_EMAIL).not.toContain(digits)
        }
    })

    it('no shipped source, page or public asset contains the support phone digits', () => {
        const roots = [join(frontendRoot, 'src'), join(frontendRoot, 'public')]
        const files = roots.filter((r) => existsSync(r)).flatMap((r) => listFiles(r))
        if (existsSync(join(frontendRoot, 'index.html'))) files.push(join(frontendRoot, 'index.html'))

        const offenders: string[] = []
        for (const file of files) {
            const ext = extname(file)
            if (!['.ts', '.tsx', '.js', '.jsx', '.html', '.json', '.md', '.txt', '.xml'].includes(ext)) continue
            // Test files may name the forbidden digits; they are the guard itself.
            if (/\.test\.[tj]sx?$/.test(file)) continue
            const text = readFileSync(file, 'utf8')
            if (FORBIDDEN_DIGITS.some((digits) => text.includes(digits))) offenders.push(file)
        }
        expect(offenders).toEqual([])
    })
})
