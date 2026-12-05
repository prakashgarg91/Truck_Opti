// Web worker for the Load Plan page's 3D view: places a load's units off the main thread.
import { buildLoadView } from '../lib/loadPlan3d'
import type { LoadViewRequest } from '../lib/loadPlan3dAsync'

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<LoadViewRequest>) => void) | null
  postMessage: (message: unknown) => void
}

scope.onmessage = (e) => {
  scope.postMessage(buildLoadView(e.data.bodyDimsM, e.data.lines))
}
