import { act, createElement, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

// jsdom cannot draw WebGL. The canvas is a stub that keeps the scene it was given (without drawing it),
// so the tests can look at what the scene is made of; it throws when a test asks it to, as a real canvas
// does when the GPU refuses a context.
const h = vi.hoisted(() => ({
    webgl: true,
    canvasThrows: false,
    scene: null as ReactNode,
    three: null as null | { camera: unknown; controls: unknown; size: { width: number; height: number } },
}))

vi.mock('../lib/webgl', () => ({ hasWebGL: () => h.webgl }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() } }))
vi.mock('@react-three/fiber', async () => {
    const { createElement: el } = await vi.importActual<typeof import('react')>('react')
    return {
        Canvas: ({ children }: { children: ReactNode }) => {
            if (h.canvasThrows) throw new Error('Error creating WebGL context.')
            h.scene = children
            return el('div', { 'data-testid': 'truckviewer-canvas' })
        },
        useThree: (select: (s: unknown) => unknown) => select(h.three),
    }
})
vi.mock('@react-three/drei', () => ({
    OrbitControls: function OrbitControls() { return null },
    PerspectiveCamera: function PerspectiveCamera() { return null },
    ContactShadows: function ContactShadows() { return null },
    Environment: function Environment() { return null },
}))

import TruckViewer, { CameraRig } from './TruckViewer'
import { frameTruckView } from '../lib/truckViewFraming'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

beforeEach(() => {
    h.webgl = true
    h.canvasThrows = false
    h.scene = null
    h.three = null
})

afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

const DIMS = { length: 4, width: 1.8, height: 1.8 }
const BOX = { id: 'b1', x: 0, y: 0, z: 0, width: 1, height: 1, depth: 1, color: '#f00', label: 'Box' }

async function mount(props: Record<string, unknown> = {}) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement('div', null,
                createElement('p', { 'data-testid': 'page-rest' }, 'Rest of the page'),
                createElement(TruckViewer, { truckDimensions: DIMS, packedBoxes: [BOX], ...props }),
            ),
        )
    })
    return container
}

/** Every element in the scene tree given to the canvas, without drawing it. */
function sceneElements(node: ReactNode = h.scene): { type: unknown; props: Record<string, unknown> }[] {
    const out: { type: unknown; props: Record<string, unknown> }[] = []
    const walk = (n: ReactNode) => {
        if (Array.isArray(n)) return n.forEach(walk)
        if (!isValidElement(n)) return
        const props = n.props as Record<string, unknown>
        out.push({ type: n.type, props })
        walk(props.children as ReactNode)
    }
    walk(node)
    return out
}
const typeName = (t: unknown) => (typeof t === 'string' ? t : (t as { name?: string })?.name)

const q = (sel: string) => container!.querySelector(sel)
const byLabel = (label: string) => q(`button[aria-label="${label}"]`) as HTMLButtonElement | null
async function click(el: HTMLElement) {
    await act(async () => {
        el.click()
    })
}

describe('TruckViewer', () => {
    describe('when 3D cannot be drawn', () => {
        it('shows a plain message instead of the canvas when the device has no WebGL', async () => {
            h.webgl = false
            await mount()
            expect(q('[data-testid="truckviewer-canvas"]')).toBeNull()
            expect(q('[data-testid="view3d-unavailable"]')!.textContent).toBe("3D view isn't available on this device.")
            expect(q('[data-testid="page-rest"]')!.textContent).toBe('Rest of the page')
        })

        it('uses the page\'s own wording for that message', async () => {
            h.webgl = false
            await mount({ unavailableMessage: 'Custom words.' })
            expect(q('[data-testid="view3d-unavailable"]')!.textContent).toBe('Custom words.')
        })

        it('keeps the rest of the page when the canvas itself fails', async () => {
            h.canvasThrows = true
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
            await mount()
            spy.mockRestore()
            expect(q('[data-testid="view3d-unavailable"]')!.textContent).toBe("3D view isn't available on this device.")
            expect(q('[data-testid="page-rest"]')!.textContent).toBe('Rest of the page')
        })
    })

    describe('scene', () => {
        it('lights the scene itself and fetches nothing from outside (no Environment map)', async () => {
            await mount()
            const names = sceneElements().map((e) => typeName(e.type))
            expect(names).not.toContain('Environment')
            expect(names).toContain('ambientLight')
            expect(names).toContain('hemisphereLight')
            expect(names).toContain('directionalLight')
        })

        it('aims the camera through a rig that frames the body for the chosen view', async () => {
            await mount()
            const rig = sceneElements().find((e) => e.type === CameraRig)
            expect(rig?.props.mode).toBe('3d')
            expect(rig?.props.dims).toEqual(DIMS)
            // The camera has no fixed position of its own any more: the rig places it.
            const camera = sceneElements().find((e) => typeName(e.type) === 'PerspectiveCamera')
            expect(camera?.props.position).toBeUndefined()
        })
    })

    describe('controls', () => {
        it('has Reset, 3D, Top and Side buttons, each with a name and at least 44 px', async () => {
            await mount()
            for (const label of ['Reset view', '3D view', 'Top view', 'Side view']) {
                const b = byLabel(label)
                expect(b, label).not.toBeNull()
                expect(b!.type).toBe('button')
                expect(b!.className).toContain('min-h-[44px]')
                expect(b!.className).toContain('min-w-[44px]')
            }
        })

        it('marks the chosen view, moves the camera rig to it, and Reset goes back to the 3D view', async () => {
            await mount()
            const rigMode = () => sceneElements().find((e) => e.type === CameraRig)?.props.mode
            expect(byLabel('3D view')!.getAttribute('aria-pressed')).toBe('true')
            expect(byLabel('Top view')!.getAttribute('aria-pressed')).toBe('false')

            await click(byLabel('Side view')!)
            expect(rigMode()).toBe('side')
            expect(byLabel('Side view')!.getAttribute('aria-pressed')).toBe('true')

            await click(byLabel('Top view')!)
            expect(rigMode()).toBe('top')
            expect(byLabel('Top view')!.getAttribute('aria-pressed')).toBe('true')
            expect(byLabel('Side view')!.getAttribute('aria-pressed')).toBe('false')

            const nonceBefore = sceneElements().find((e) => e.type === CameraRig)?.props.nonce as number
            await click(byLabel('Reset view')!)
            expect(rigMode()).toBe('3d')
            expect(byLabel('Top view')!.getAttribute('aria-pressed')).toBe('false')
            expect(byLabel('3D view')!.getAttribute('aria-pressed')).toBe('true')
            // Reset frames the view again even when the 3D view was already chosen (after the user orbited).
            expect(sceneElements().find((e) => e.type === CameraRig)?.props.nonce).not.toBe(nonceBefore)
        })
    })

    describe('empty state', () => {
        it('says what the page asks it to when there are no boxes', async () => {
            await mount({ packedBoxes: [], emptyMessage: 'No boxes to show for this load' })
            expect(container!.textContent).toContain('No boxes to show for this load')
            expect(container!.textContent).not.toContain('Run optimization')
        })

        it('keeps the Packing page wording by default', async () => {
            await mount({ packedBoxes: [] })
            expect(container!.textContent).toContain('Run optimization to see packed boxes')
        })
    })
})

describe('CameraRig', () => {
    it('puts the camera and the orbit target where the framing says, for the canvas aspect', async () => {
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000)
        const controls = { target: new THREE.Vector3(), update: vi.fn(), maxDistance: 1, minDistance: 1 }
        h.three = { camera, controls, size: { width: 390, height: 300 } }
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(createElement(CameraRig, { dims: DIMS, mode: 'top', nonce: 0 }))
        })
        const want = frameTruckView(DIMS, 'top', 390 / 300)
        expect(camera.position.toArray().map((n) => +n.toFixed(6))).toEqual(want.position.map((n) => +n.toFixed(6)))
        expect(controls.target.toArray()).toEqual([2, 0.9, 0.9])
        expect(controls.update).toHaveBeenCalled()
        expect(controls.maxDistance).toBeCloseTo(want.maxDistance)
    })
})
