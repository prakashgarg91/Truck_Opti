/**
 * Where the 3D truck viewer puts its camera. Pure: no three.js objects, no DOM.
 *
 * The viewer draws the body from (0, 0, 0) to (length, height, width): x along the length, y up and
 * z across. The camera and the orbit controls both aim at the body centre, and the camera stands just
 * far enough back, along the chosen view direction, that all 8 body corners fit in the frame with a
 * margin, for the canvas's own width-to-height ratio (a phone held upright needs more room than a
 * desktop window).
 */

export type TruckViewMode = '3d' | 'top' | 'side'

export type BodyDims = { length: number; width: number; height: number }

type Vec3 = [number, number, number]

/** Vertical field of view of the viewer's camera, in degrees. */
export const TRUCK_VIEW_FOV = 50

/** Share of the frame the body may fill at most, so it does not touch the edges. */
const FILL = 0.85

/**
 * View directions, from the body centre towards the camera. "top" leans a hair towards the near side so
 * the orbit controls do not sit exactly on the pole; "side" looks at the long side from slightly above.
 */
const DIRECTIONS: Record<TruckViewMode, Vec3> = {
    '3d': [1, 0.9, 1.4],
    top: [0, 1, 0.02],
    side: [0, 0.12, 1],
}

const UP: Vec3 = [0, 1, 0]

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const unit = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(a[0], a[1], a[2]))

export function bodyCentre({ length, width, height }: BodyDims): Vec3 {
    return [length / 2, height / 2, width / 2]
}

export type TruckViewFrame = {
    /** Point the camera and the orbit controls look at: the body centre. */
    target: Vec3
    position: Vec3
    /** Distance from the camera to the target. */
    distance: number
    /** How far the orbit controls may zoom out. */
    maxDistance: number
}

/**
 * Camera position for a view of the whole body. aspect is the canvas width divided by its height; a
 * missing or broken value counts as square.
 */
export function frameTruckView(dims: BodyDims, mode: TruckViewMode, aspect: number, fovDeg: number = TRUCK_VIEW_FOV): TruckViewFrame {
    const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
    const target = bodyCentre(dims)
    const back = unit(DIRECTIONS[mode])
    // Camera axes: it looks along -back; right and up are across the frame.
    const right = unit(cross(scale(back, -1), UP))
    const up = cross(right, scale(back, -1))

    const tanV = Math.tan(((fovDeg / 2) * Math.PI) / 180) * FILL
    const tanH = tanV * ratio

    let distance = 0
    for (const x of [0, dims.length]) {
        for (const y of [0, dims.height]) {
            for (const z of [0, dims.width]) {
                const q = sub([x, y, z], target)
                // A corner at depth (distance - q.back) in front of the camera fits when its offsets
                // across the frame are within depth * tan(half angle).
                const towards = dot(q, back)
                distance = Math.max(distance, towards + Math.abs(dot(q, up)) / tanV, towards + Math.abs(dot(q, right)) / tanH)
            }
        }
    }

    const position: Vec3 = [target[0] + back[0] * distance, target[1] + back[1] * distance, target[2] + back[2] * distance]
    return { target, position, distance, maxDistance: distance * 3 }
}
