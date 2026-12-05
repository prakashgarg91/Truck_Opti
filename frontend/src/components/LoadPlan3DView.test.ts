import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

// jsdom cannot draw WebGL: the viewer is a stub that records how many boxes it was given.
const h = vi.hoisted(() => ({ boxes: [] as number[] }))
vi.mock('./TruckViewer', () => ({
    default: (props: { packedBoxes: unknown[] }) => {
        h.boxes.push(props.packedBoxes.length)
        return null
    },
}))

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
        expect(working?.textContent).toContain('Working out a suggested stacking')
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
})
