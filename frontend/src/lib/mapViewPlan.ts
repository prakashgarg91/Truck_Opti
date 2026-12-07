/**
 * What a map should do when its inputs change (BOOK-18 review).
 *
 * Pages rebuild their marker arrays on every render, so a map that reacts to array identity re-fits
 * to all markers on every render and throws away an explicit selection. This compares the inputs by
 * value against what was last applied and returns only the moves that are due:
 *   - an explicit selection (focus) wins: the map centres on it when it first appears or moves, and
 *     never fits to all markers while it is set;
 *   - with no selection, the map follows a changed center and fits to the markers when their
 *     positions change, or when a selection is cleared.
 */
export type LatLng = [number, number]

export interface MapViewApplied {
  focus: string
  center: string
  markers: string
}

export type MapViewStep =
  | { kind: 'setView'; center: LatLng }
  | { kind: 'fitBounds'; points: LatLng[] }

const keyOf = (p?: LatLng | null) => (p ? `${p[0]},${p[1]}` : '')

export function planMapView(
  prev: MapViewApplied | null,
  next: { focus?: LatLng | null; center?: LatLng; points: LatLng[] },
): { steps: MapViewStep[]; applied: MapViewApplied } {
  const applied: MapViewApplied = {
    focus: keyOf(next.focus),
    center: keyOf(next.center),
    markers: next.points.map((p) => keyOf(p)).join('|'),
  }
  const steps: MapViewStep[] = []
  if (next.focus) {
    if (!prev || prev.focus !== applied.focus) steps.push({ kind: 'setView', center: next.focus })
  } else {
    if (next.center && (!prev || prev.center !== applied.center)) steps.push({ kind: 'setView', center: next.center })
    const markersMoved = !prev || prev.markers !== applied.markers || prev.focus !== ''
    if (next.points.length > 0 && markersMoved) steps.push({ kind: 'fitBounds', points: next.points })
  }
  return { steps, applied }
}
