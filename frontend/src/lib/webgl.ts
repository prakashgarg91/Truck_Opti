/**
 * Whether this browser can draw the 3D views. Checked before a three.js canvas is mounted, so a phone
 * or a locked-down PC without WebGL gets a plain message instead of a crash.
 */
export function hasWebGL(): boolean {
    try {
        if (typeof window === 'undefined' || typeof document === 'undefined') return false
        if (!('WebGLRenderingContext' in window) || !window.WebGLRenderingContext) return false
        const canvas = document.createElement('canvas')
        const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as WebGLRenderingContext | null
        if (!gl) return false
        // Browsers allow only a few live contexts; give this test one back at once.
        gl.getExtension?.('WEBGL_lose_context')?.loseContext()
        return true
    } catch {
        return false
    }
}
