import { describe, expect, it } from 'vitest'

// The 3D views must not fetch anything from outside the app: an HDR map from a CDN left the canvas
// blank until it loaded, and broke the view offline or behind a firewall. drei's Environment presets,
// its asset loaders and its Text (which fetches a font) all fetch from CDNs by default.
const sources = import.meta.glob(['../**/*.tsx', '../**/*.ts', '!../**/*.test.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const REMOTE_PATTERNS: [string, RegExp][] = [
    ['drei Environment', /<Environment\b/],
    ['drei loader hook', /\buse(GLTF|Texture|FBX|KTX2|CubeTexture|Font|Environment)\s*\(/],
    ['drei Text', /<Text3?D?\s/],
    ['remote 3D asset URL', /https?:\/\/[^'"`\s]+\.(hdr|exr|glb|gltf|fbx|ktx2|obj)\b/i],
    ['githack CDN', /githack\.com/],
]

describe('3D views fetch nothing from outside', () => {
    it('reads the source files', () => {
        expect(Object.keys(sources).some((p) => p.endsWith('/TruckViewer.tsx'))).toBe(true)
    })

    it('no source file uses a remote environment map, a 3D asset loader or a remote 3D asset', () => {
        const hits: string[] = []
        for (const [path, text] of Object.entries(sources)) {
            if (!/@react-three|from 'three'/.test(text) && !/\.(hdr|exr|glb|gltf)\b/i.test(text)) continue
            for (const [what, re] of REMOTE_PATTERNS) if (re.test(text)) hits.push(`${path}: ${what}`)
        }
        expect(hits).toEqual([])
    })
})
