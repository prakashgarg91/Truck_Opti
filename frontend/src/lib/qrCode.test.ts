import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { encodeQr } from './qrCode'

// OPS-11: the GR PDF draws its QR image with this encoder. The fixtures are SHA-256 digests of the module
// matrices that Project Nayuki's reference encoder (PyPI qrcodegen 1.8: byte segment, level MEDIUM, same
// mask, boost off) produced for the same text, so any drift in tables, Reed-Solomon, placement, masking or
// format/version bits fails here. The symbols this encoder picks by itself were also read back with the
// zxing-cpp decoder (one-off check, not part of the suite).

const TOKEN = 'a3f1'.repeat(16)
const GR_PAYLOAD = `TRKOPT:v1:AGY/2026-27/000123:00000000-0000-4000-8000-000000000001:${TOKEN}`

const digest = (rows: boolean[][]) =>
    createHash('sha256').update(rows.map((r) => r.map((c) => (c ? '1' : '0')).join('')).join('\n')).digest('hex')

const FIXTURES: { name: string; text: string; version: number; mask: number; sha256: string }[] = [
    { name: 'version 1', text: 'HELLO', version: 1, mask: 2, sha256: '1fff7fd781f0f59edd796e0f79b20d68de6ecef41b47571460c4bbfbac1afe97' },
    { name: 'GR payload, mask 0', text: GR_PAYLOAD, version: 8, mask: 0, sha256: '4fd4334f21ffb9cf5d45f3ea1f493a254367af236116d0ba6fdd1a75d3db0eb6' },
    { name: 'GR payload, mask 1', text: GR_PAYLOAD, version: 8, mask: 1, sha256: '9b72c27164e00d49ed3df018cb1e50cf6301035c5accfa7de20bf8e984a24195' },
    { name: 'GR payload, mask 2', text: GR_PAYLOAD, version: 8, mask: 2, sha256: '7f6c86dd9b43dde6736bc1bcd4029f7a8d205e6fd548598e9d6c78e971755815' },
    { name: 'GR payload, mask 3', text: GR_PAYLOAD, version: 8, mask: 3, sha256: '49979e682dfa2dfadbf4a8c866d08e9b8f6cd4e8877aba81768ab8061176bf34' },
    { name: 'GR payload, mask 4', text: GR_PAYLOAD, version: 8, mask: 4, sha256: 'e997e56ee4b26a08698e067425ff317c60e13b9413e1df16f3b7dab93f2ace7b' },
    { name: 'GR payload, mask 5', text: GR_PAYLOAD, version: 8, mask: 5, sha256: '3ecb84846b051ba2eb2751c34d954bb3562bd3c09c26f235981a971374df03d6' },
    { name: 'GR payload, mask 6', text: GR_PAYLOAD, version: 8, mask: 6, sha256: '01ece49f9a1d383e465240d84f3cc221c7be78e95854d5e21b5a9ff30c858057' },
    { name: 'GR payload, mask 7', text: GR_PAYLOAD, version: 8, mask: 7, sha256: '3419022adb3812f90e47edaf9d38bce4ae2b625481d7cce039d433bdd7589097' },
    { name: '16-bit length, version 13', text: 'Truck Opti GR '.repeat(22), version: 13, mask: 3, sha256: 'c8b594d632f2a13674088d146ba20441a38746c0612f55b825124e9db8e5ae4e' },
    { name: 'many blocks, version 29', text: 'x'.repeat(1200), version: 29, mask: 6, sha256: '98f81255d1023ee6fc02ae689abf2c4774f7ec0467de9a28f628c4eeaafb727b' },
    { name: 'UTF-8 text', text: 'LR नमस्ते ₹', version: 2, mask: 7, sha256: 'f5f921c30430dcd89fb4f12f6b5889a0439c9a3d2a778d33db93cc1264689998' },
]

describe('encodeQr', () => {
    for (const f of FIXTURES) {
        it(`matches the reference encoder: ${f.name}`, () => {
            const qr = encodeQr(f.text, { mask: f.mask })
            expect(qr.version).toBe(f.version)
            expect(qr.size).toBe(f.version * 4 + 17)
            expect(qr.modules).toHaveLength(qr.size)
            expect(digest(qr.modules)).toBe(f.sha256)
        })
    }

    it('chooses a mask by itself and keeps the smallest version', () => {
        const qr = encodeQr(GR_PAYLOAD)
        expect(qr.version).toBe(8)
        expect(digest(qr.modules)).toBe(FIXTURES.find((f) => f.text === GR_PAYLOAD && f.mask === qr.mask)?.sha256)
        expect(qr.mask).toBeGreaterThanOrEqual(0)
        expect(qr.mask).toBeLessThanOrEqual(7)
    })

    it('refuses text longer than version 40 holds', () => {
        expect(() => encodeQr('x'.repeat(2400))).toThrow('QR payload too long')
    })
})
