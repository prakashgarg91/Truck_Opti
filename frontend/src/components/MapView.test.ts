import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// BOOK-18 review: with several in-transit trucks the page hands the map a new marker array on every
// render. The real Leaflet MapController must not re-fit to all markers then, and an explicit selection
// (focus) must win over fitting to all markers. Only react-leaflet's useMap is replaced, by a map that
// records its calls; the controller and its planning logic are the real ones.

const h = vi.hoisted(() => ({
    calls: [] as Array<[string, unknown]>,
}))

vi.mock('react-leaflet', () => {
    const map = {
        setView: (center: unknown) => h.calls.push(['setView', center]),
        fitBounds: (bounds: { getSouthWest(): { lat: number; lng: number }; getNorthEast(): { lat: number; lng: number } }) => {
            const sw = bounds.getSouthWest()
            const ne = bounds.getNorthEast()
            h.calls.push(['fitBounds', [[sw.lat, sw.lng], [ne.lat, ne.lng]]])
        },
        getZoom: () => 6,
    }
    const Stub = () => null
    return { useMap: () => map, MapContainer: Stub, TileLayer: Stub, Marker: Stub, Popup: Stub, Polyline: Stub }
})

import { MapController } from './MapView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type P = [number, number]
const MUMBAI: P = [19.07, 72.87]
const DELHI: P = [28.61, 77.2]

// A fresh array on every call, as TrackingPage built before memoising.
const markers = (a: P = MUMBAI, b: P = DELHI) => [
    { id: 'ship-a', position: [a[0], a[1]] as P, label: 'SHP-A', type: 'truck' as const },
    { id: 'ship-b', position: [b[0], b[1]] as P, label: 'SHP-B', type: 'truck' as const },
]

let root: Root | null = null
let container: HTMLElement | null = null

async function render(props: { center?: P; focus?: P | null; markers: ReturnType<typeof markers> }) {
    await act(async () => {
        root!.render(createElement(MapController, props))
    })
}

describe('MapController (BOOK-18 review)', () => {
    beforeEach(() => {
        h.calls.length = 0
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
    })

    afterEach(() => {
        act(() => root?.unmount())
        container?.remove()
        root = null
        container = null
    })

    it('fits to the markers once, not again when the parent re-renders with equal markers', async () => {
        await render({ center: [MUMBAI[0], MUMBAI[1]], markers: markers() })
        expect(h.calls).toEqual([
            ['setView', MUMBAI],
            ['fitBounds', [MUMBAI, DELHI]],
        ])
        h.calls.length = 0
        await render({ center: [MUMBAI[0], MUMBAI[1]], markers: markers() })
        await render({ center: [MUMBAI[0], MUMBAI[1]], markers: markers() })
        expect(h.calls).toEqual([])
    })

    it('a selected truck stays centred: no fit to all markers after it, even across re-renders', async () => {
        await render({ center: [MUMBAI[0], MUMBAI[1]], markers: markers() })
        h.calls.length = 0

        await render({ center: [DELHI[0], DELHI[1]], focus: [DELHI[0], DELHI[1]], markers: markers() })
        expect(h.calls).toEqual([['setView', DELHI]])

        h.calls.length = 0
        await render({ center: [DELHI[0], DELHI[1]], focus: [DELHI[0], DELHI[1]], markers: markers() })
        // Another truck moves: the selection still wins.
        await render({ center: [DELHI[0], DELHI[1]], focus: [DELHI[0], DELHI[1]], markers: markers([19.2, 73.0]) })
        expect(h.calls).toEqual([])
    })

    it('follows the selected truck when it moves, and fits to all markers again once the selection is cleared', async () => {
        await render({ center: [MUMBAI[0], MUMBAI[1]], markers: markers() })
        await render({ focus: [DELHI[0], DELHI[1]], markers: markers() })
        h.calls.length = 0

        const moved: P = [28.7, 77.1]
        await render({ focus: [moved[0], moved[1]], markers: markers(MUMBAI, moved) })
        expect(h.calls).toEqual([['setView', moved]])

        h.calls.length = 0
        await render({ center: [MUMBAI[0], MUMBAI[1]], focus: null, markers: markers(MUMBAI, moved) })
        // Back to the overview: the last move is a fit to all trucks.
        expect(h.calls[h.calls.length - 1]).toEqual(['fitBounds', [MUMBAI, moved]])
    })
})
