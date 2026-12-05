import { Component, type ErrorInfo, type ReactNode } from 'react'
import { logger } from '../utils/logger'

// A local error boundary for the 3D views. A canvas that cannot get a WebGL context, a lost GPU or a
// 3D chunk that fails to load then shows a plain message in place of the view, and the rest of the page
// keeps working, instead of the whole app falling back to the App-level error screen.
// This file has no three.js import, so pages can use it without pulling the 3D bundle in.

export const VIEW_3D_UNAVAILABLE = "3D view isn't available on this device."

export function View3DUnavailable({ message = VIEW_3D_UNAVAILABLE }: { message?: string }) {
  return (
    <p
      role="status"
      data-testid="view3d-unavailable"
      className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
    >
      {message}
    </p>
  )
}

type Props = {
  children: ReactNode
  /** What to say in place of the view; the default fits any page. */
  message?: string
}

type State = { failed: boolean }

export default class View3DBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.warn('3D view failed; showing the fallback message instead.', error, info.componentStack)
  }

  render() {
    if (this.state.failed) return <View3DUnavailable message={this.props.message} />
    return this.props.children
  }
}
