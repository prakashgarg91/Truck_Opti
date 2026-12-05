import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

// jsdom cannot draw WebGL: the viewer is a stub that records how many boxes it was given.
// It throws when a test asks it to, as the real canvas does when the GPU refuses a context.
const h = vi.hoisted(() => ({ boxes: [] as number[], props: [] as Record<string, unknown>[], viewerThrows: false }))
vi.mock('./TruckViewer', () => ({
    default: (props: { packedBoxes: unknown[] }) => {
        if (h.viewerThrows) throw new Error('Error creating WebGL context.')
        h.boxes.push(props.packedBoxes.length)
        h.props.push(props)
        return null
    },
}))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() } }))

import LoadPlan3DView from './LoadPlan3DView'
import type { LoadViewLine } from '../lib/loadPlan3d'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
    h.boxes.length = 0
    h.props.length = 0
    h.viewerThrows = false
    vi.unstubAllGlobals()
})

const line = (overrides: Partial<LoadViewLine>): LoadViewLine => ({
    orderId: 'o-1', lineNo: 1, label: 'Order SO-1 line 1', units: 4, unitDimsM: [1, 1, 1],
    weightKg: 40, stackable: true, fragile: false, ...overrides,
})

async function mount(lines: LoadViewLine[]) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
        root!.render(createElement(LoadPlan3DView, { title: 'Load 1', bodyDimsM: [4, 1.8, 1.8] as const, lines }))
    })
    const working = container.querySelector('[data-testid="loadplan-3d-working"]')?.cloneNode(true) as HTMLElement | undefined
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
    return { working, text: container.textContent || '' }
}

describe('LoadPlan3DView', () => {
    it('shows a working state first, then the stacking, the colours and the units that did not fit', async () => {
        // A 4 x 1.8 x 1.8 m body holds four 1 m cubes; two are left over.
        const { working, text } = await mount([line({ units: 6 })])
        expect(working?.getAttribute('role')).toBe('status')
        expect(working?.getAttribute('aria-busy')).toBe('true')
        expect(working?.textContent).toContain('Building 3D view…')
        expect(h.boxes.at(-1)).toBe(4)
        expect(text).toContain('Load 1: 4 units shown in a 4 m × 1.8 m × 1.8 m body.')
        expect(container!.querySelector('[aria-label="Load 1 colours"]')!.textContent).toContain('Order SO-1 line 1 (4 units)')
        const unplaced = container!.querySelector('[data-testid="loadplan-3d-unplaced"]')!.textContent
        expect(unplaced).toContain('2 units could not be placed in this stacking')
        expect(unplaced).toContain('Order SO-1 line 1: 2 units')
        expect(unplaced).toContain('Nothing is stacked on fragile or non-stackable cartons here')
        expect(text).not.toContain('Only the first')
    })

    it('says when it shows only the first 500 units', async () => {
        const { text } = await mount([line({ units: 600, unitDimsM: [0.2, 0.2, 0.2] })])
        expect(text).toContain('This load has 600 units. Only the first 500 units are shown')
        expect(h.boxes.at(-1)).toBe(500)
        expect(container!.querySelector('[data-testid="loadplan-3d-unplaced"]')).toBeNull()
    })

    it('tells the viewer what to say on this page when it has no boxes or no 3D', async () => {
        await mount([line({ units: 1 })])
        expect(h.props.at(-1)!.emptyMessage).toBe('No boxes to show for this load')
        expect(h.props.at(-1)!.unavailableMessage).toBe(
            "3D view isn't available on this device. The list above shows every box and its place.",
        )
    })

    it('keeps the summary, colours and left-over units when the 3D canvas fails', async () => {
        h.viewerThrows = true
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { text } = await mount([line({ units: 6 })])
        spy.mockRestore()
        expect(container!.querySelector('[data-testid="view3d-unavailable"]')!.textContent).toBe(
            "3D view isn't available on this device. The list above shows every box and its place.",
        )
        expect(text).toContain('Load 1: 4 units shown')
        expect(container!.querySelector('[aria-label="Load 1 colours"]')).not.toBeNull()
        expect(container!.querySelector('[data-testid="loadplan-3d-unplaced"]')).not.toBeNull()
    })

    it('works the stacking out in a web worker where the browser has one, so the page stays responsive', async () => {
        const made: { url: URL; options: unknown; posted: unknown[]; onmessage: ((e: MessageEvent) => void) | null; terminate: () => void }[] = []
        vi.stubGlobal('Worker', class {
            posted: unknown[] = []
            onmessage: ((e: MessageEvent) => void) | null = null
            onerror: unknown = null
            constructor(public url: URL, public options: unknown) {
                made.push(this)
            }
            postMessage(data: unknown) {
                this.posted.push(data)
            }
            terminate() {}
        })
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        const lines = [line({ units: 6 })]
        await act(async () => {
            root!.render(createElement(LoadPlan3DView, { title: 'Load 1', bodyDimsM: [4, 1.8, 1.8] as const, lines }))
        })
        // Still building: nothing was worked out on this thread.
        expect(container.querySelector('[data-testid="loadplan-3d-working"]')).not.toBeNull()
        expect(h.boxes).toHaveLength(0)
        expect(made).toHaveLength(1)
        expect(String(made[0].url)).toContain('workers/loadPlan3dWorker')
        expect(made[0].options).toEqual({ type: 'module' })
        expect(made[0].posted).toEqual([{ bodyDimsM: [4, 1.8, 1.8], lines }])

        const { buildLoadView } = await import('../lib/loadPlan3d')
        await act(async () => {
            made[0].onmessage!({ data: buildLoadView([4, 1.8, 1.8], lines) } as MessageEvent)
            await Promise.resolve()
        })
        expect(container.querySelector('[data-testid="loadplan-3d-working"]')).toBeNull()
        expect(h.boxes.at(-1)).toBe(4)
    })
})
