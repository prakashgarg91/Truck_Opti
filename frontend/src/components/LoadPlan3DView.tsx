import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import TruckViewer from './TruckViewer'
import View3DBoundary from './View3DBoundary'
import { MAX_VIEW_UNITS, type LoadView, type LoadViewLine } from '../lib/loadPlan3d'
import { buildLoadViewOffThread } from '../lib/loadPlan3dAsync'

// 3D view of one proposed load on the Load Plan page (roadmap #67). The page loads this module lazily,
// so three.js stays out of the page's own bundle. Working out the stacking takes about 2 s for
// MAX_VIEW_UNITS units, so it runs in a web worker (on this thread after the "Building" state has
// painted, where there is no worker). Without WebGL, or when the canvas fails, the summary, colours
// and left-over units below still show.

const UNAVAILABLE = "3D view isn't available on this device. The list above shows every box and its place."
const EMPTY = 'No boxes to show for this load'

type Props = {
  /** For example "Load 1". */
  title: string
  bodyDimsM: readonly [number, number, number]
  lines: readonly LoadViewLine[]
}

const units = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'unit' : 'units'}`

export default function LoadPlan3DView({ title, bodyDimsM, lines }: Props) {
  const [view, setView] = useState<LoadView | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    setDone(false)
    setView(null)
    let live = true
    const job = buildLoadViewOffThread(bodyDimsM, lines)
    void job.result.then((built) => {
      if (!live) return
      setView(built)
      setDone(true)
    })
    return () => {
      live = false
      job.cancel()
    }
  }, [bodyDimsM, lines])

  if (!done) {
    return (
      <div role="status" aria-busy="true" data-testid="loadplan-3d-working" className="flex min-h-[44px] items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
        <RefreshCw size={16} className="animate-spin" aria-hidden="true" />
        Building 3D view…
      </div>
    )
  }

  if (!view) {
    return (
      <p role="alert" className="text-sm text-amber-900 dark:text-amber-200">
        The 3D view could not be made for this load.
      </p>
    )
  }

  const unplacedTotal = view.unplaced.reduce((sum, u) => sum + u.units, 0)

  return (
    <div className="space-y-3" data-testid="loadplan-3d-view">
      <p className="text-sm text-slate-800 dark:text-slate-200">
        {title}: {units(view.boxes.length)} shown in a {view.truckDimensions.length} m × {view.truckDimensions.width} m ×{' '}
        {view.truckDimensions.height} m body.
      </p>
      {view.capped && (
        <p className="text-sm text-amber-900 dark:text-amber-200">
          This load has {units(view.totalUnits)}. Only the first {units(MAX_VIEW_UNITS)} are shown, to keep the view quick.
        </p>
      )}
      <View3DBoundary message={UNAVAILABLE}>
        <TruckViewer truckDimensions={view.truckDimensions} packedBoxes={view.boxes} emptyMessage={EMPTY} unavailableMessage={UNAVAILABLE} />
      </View3DBoundary>
      {view.legend.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-800 dark:text-slate-200" aria-label={`${title} colours`}>
          {view.legend.map((entry) => (
            <li key={`${entry.orderId}-${entry.lineNo}`} className="flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded-sm" style={{ backgroundColor: entry.color }} aria-hidden="true" />
              {entry.label} ({units(entry.units)})
            </li>
          ))}
        </ul>
      )}
      {unplacedTotal > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950" data-testid="loadplan-3d-unplaced">
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
            {units(unplacedTotal)} could not be placed in this stacking:
          </p>
          <ul className="mt-1 space-y-1 text-sm text-amber-900 dark:text-amber-200">
            {view.unplaced.map((u) => (
              <li key={`${u.orderId}-${u.lineNo}`}>
                {u.label}: {units(u.units)}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-amber-900 dark:text-amber-200">
            The plan still counts them on this truck by weight and volume. Nothing is stacked on fragile or
            non-stackable cartons here, so those often need floor space of their own. A different stacking by hand
            may fit them.
          </p>
        </div>
      )}
    </div>
  )
}
