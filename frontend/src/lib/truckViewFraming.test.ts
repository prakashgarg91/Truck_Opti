import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { TRUCK_VIEW_FOV, bodyCentre, frameTruckView, type TruckViewMode } from './truckViewFraming'

// The viewer draws the body from (0, 0, 0) to (length, height, width): x along the length, y up, z across.
type Dims = { length: number; width: number; height: number }

const corners = ({ length, width, height }: Dims) => {
    const out: THREE.Vector3[] = []
    for (const x of [0, length]) for (const y of [0, height]) for (const z of [0, width]) out.push(new THREE.Vector3(x, y, z))
    return out
}

/** Projects the 8 body corners with a real three.js camera placed as the framing says; returns how many land in frame. */
function cornersInFrame(dims: Dims, mode: TruckViewMode, aspect: number) {
    const { position, target } = frameTruckView(dims, mode, aspect)
    const camera = new THREE.PerspectiveCamera(TRUCK_VIEW_FOV, aspect, 0.1, 2000)
    camera.position.set(...position)
    camera.lookAt(...target)
    camera.updateMatrixWorld()
    camera.updateProjectionMatrix()
    return corners(dims).filter((c) => {
        const p = c.clone().project(camera)
        return Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z > -1 && p.z < 1
    }).length
}

const BODIES: Record<string, Dims> = {
    'Tata 407 (4 x 1.8 x 1.8 m)': { length: 4, width: 1.8, height: 1.8 },
    '32 ft container (9.75 x 2.4 x 2.6 m)': { length: 9.75, width: 2.4, height: 2.6 },
    'small van (2 x 1.2 x 1.2 m)': { length: 2, width: 1.2, height: 1.2 },
}
const ASPECTS: Record<string, number> = { 'phone 390x844': 390 / 844, 'desktop 1280x900': 1280 / 900 }
const MODES: TruckViewMode[] = ['3d', 'top', 'side']

describe('frameTruckView', () => {
    it('aims at the body centre, not the corner at (0, 0, 0)', () => {
        const dims = BODIES['Tata 407 (4 x 1.8 x 1.8 m)']
        expect(bodyCentre(dims)).toEqual([2, 0.9, 0.9])
        for (const mode of MODES) expect(frameTruckView(dims, mode, 1.4).target).toEqual([2, 0.9, 0.9])
    })

    for (const [body, dims] of Object.entries(BODIES)) {
        for (const [screen, aspect] of Object.entries(ASPECTS)) {
            for (const mode of MODES) {
                it(`keeps all 8 corners of the ${body} in frame for the ${mode} view on a ${screen} screen`, () => {
                    expect(cornersInFrame(dims, mode, aspect)).toBe(8)
                })
            }
        }
    }

    it('looks down from above for the top view and from the long side for the side view', () => {
        const dims = BODIES['32 ft container (9.75 x 2.4 x 2.6 m)']
        const [cx, cy, cz] = bodyCentre(dims)
        const top = frameTruckView(dims, 'top', 1.4).position
        expect(top[1] - cy).toBeGreaterThan(10 * Math.abs(top[2] - cz))
        expect(top[0]).toBeCloseTo(cx)
        const side = frameTruckView(dims, 'side', 1.4).position
        expect(side[2] - cz).toBeGreaterThan(5 * Math.abs(side[1] - cy))
        expect(side[0]).toBeCloseTo(cx)
    })

    it('does not stand further back than it needs to (the body fills a good part of the frame)', () => {
        const dims = BODIES['Tata 407 (4 x 1.8 x 1.8 m)']
        const near = frameTruckView(dims, '3d', 1.4)
        const camera = new THREE.PerspectiveCamera(TRUCK_VIEW_FOV, 1.4, 0.1, 2000)
        camera.position.set(...near.position)
        camera.lookAt(...near.target)
        camera.updateMatrixWorld()
        const xs = corners(dims).map((c) => c.clone().project(camera))
        const spanX = Math.max(...xs.map((p) => p.x)) - Math.min(...xs.map((p) => p.x))
        const spanY = Math.max(...xs.map((p) => p.y)) - Math.min(...xs.map((p) => p.y))
        // NDC runs from -1 to 1, so a span of 2 is the whole frame; one side should fill well over half of it.
        expect(Math.max(spanX, spanY)).toBeGreaterThan(1.2)
    })

    it('gives a distance that matches the camera position and a wider zoom-out limit', () => {
        const dims = BODIES['small van (2 x 1.2 x 1.2 m)']
        const f = frameTruckView(dims, '3d', 390 / 844)
        const d = new THREE.Vector3(...f.position).distanceTo(new THREE.Vector3(...f.target))
        expect(f.distance).toBeCloseTo(d)
        expect(f.maxDistance).toBeGreaterThan(f.distance)
    })

    it('falls back to a square frame for a zero or broken aspect', () => {
        const dims = BODIES['Tata 407 (4 x 1.8 x 1.8 m)']
        expect(frameTruckView(dims, '3d', 0)).toEqual(frameTruckView(dims, '3d', 1))
        expect(frameTruckView(dims, '3d', Number.NaN)).toEqual(frameTruckView(dims, '3d', 1))
    })
})
