import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasWebGL } from './webgl'

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('hasWebGL', () => {
    it('is false where the browser has no WebGL at all (jsdom has none)', () => {
        expect(hasWebGL()).toBe(false)
    })

    it('is true when a canvas gives a WebGL context, and lets that test context go', () => {
        const loseContext = vi.fn()
        vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {})
        const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
            ((kind: string) => (kind === 'webgl2' ? { getExtension: () => ({ loseContext }) } : null)) as unknown as typeof HTMLCanvasElement.prototype.getContext,
        )
        expect(hasWebGL()).toBe(true)
        expect(getContext).toHaveBeenCalledWith('webgl2')
        expect(loseContext).toHaveBeenCalled()
    })

    it('is false when the browser has WebGL but will not give a context (blocked or lost GPU)', () => {
        vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {})
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
        expect(hasWebGL()).toBe(false)
    })

    it('is false when asking for a context throws', () => {
        vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {})
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
            throw new Error('GPU process crashed')
        })
        expect(hasWebGL()).toBe(false)
    })
})
