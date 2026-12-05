/**
 * Works out a load's 3D view (buildLoadView) off the main thread, so the page stays responsive while up
 * to MAX_VIEW_UNITS units are placed (about 2 s on a phone). Uses a module web worker where the browser
 * has one; where it has none (tests, jsdom) or the worker fails, it works the view out on this thread
 * after a pause, so a "Building 3D view…" state can paint first.
 */
import { buildLoadView, type LoadView, type LoadViewLine } from './loadPlan3d'

type Dims = readonly [number, number, number]

export type LoadViewRequest = { bodyDimsM: Dims; lines: readonly LoadViewLine[] }

/** The parts of a Worker this file uses. */
export type LoadViewWorker = {
  postMessage: (data: LoadViewRequest) => void
  terminate: () => void
  onmessage: ((e: MessageEvent<LoadView | null>) => void) | null
  onerror: ((e: ErrorEvent) => void) | null
}

export function startLoadViewWorker(): LoadViewWorker | null {
  if (typeof Worker === 'undefined') return null
  return new Worker(new URL('../workers/loadPlan3dWorker.ts', import.meta.url), { type: 'module' })
}

export function buildLoadViewOffThread(
  bodyDimsM: Dims,
  lines: readonly LoadViewLine[],
  makeWorker: () => LoadViewWorker | null = startLoadViewWorker,
): { result: Promise<LoadView | null>; cancel: () => void } {
  let worker: LoadViewWorker | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let settle: (view: LoadView | null) => void = () => {}
  const result = new Promise<LoadView | null>((resolve) => {
    settle = resolve
  })

  const stopWorker = () => {
    worker?.terminate()
    worker = null
  }
  const onThisThread = () => {
    timer = setTimeout(() => settle(buildLoadView(bodyDimsM, lines)), 0)
  }

  try {
    worker = makeWorker()
  } catch {
    worker = null
  }

  if (!worker) {
    onThisThread()
  } else {
    worker.onmessage = (e) => {
      stopWorker()
      settle(e.data)
    }
    worker.onerror = () => {
      stopWorker()
      onThisThread()
    }
    worker.postMessage({ bodyDimsM, lines })
  }

  return {
    result,
    cancel: () => {
      stopWorker()
      clearTimeout(timer)
    },
  }
}
