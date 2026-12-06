import { useCallback, useEffect, useState } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import { agencyShareCodeApi } from '../services/agencySupabaseApi'
import { logger } from '../utils/logger'

// BOOK-11: the code customers enter to send this agency a booking to quote on.

export default function AgencyShareCodeCard() {
  const [code, setCode] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')

  const load = useCallback(async () => {
    setState('loading')
    try {
      setCode(await agencyShareCodeApi.get())
      setState('ready')
    } catch (error) {
      logger.error('[AgencyShareCodeCard] load:', error)
      setState('error')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const copy = async () => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      toast.success('Agency code copied')
    } catch {
      toast.error('Could not copy. Select the code and copy it.')
    }
  }

  return (
    <div className="rounded-[2rem] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-600 dark:text-slate-400">Customer bookings</p>
      <h2 className="mt-2 text-xl font-bold text-slate-900 dark:text-white">Your agency code</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        Give this code to customers. When they enter it on a booking, the booking appears on your Jobs page with the route, weight, date and truck type so you can quote.
      </p>
      {state === 'loading' && (
        <div role="status" aria-busy="true" className="mt-4 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading…</span>
        </div>
      )}
      {state === 'error' && (
        <div role="alert" className="mt-4 flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
          <span>Could not load your agency code.</span>
          <button
            type="button"
            onClick={() => void load()}
            className="min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-700 dark:border-slate-600 dark:text-slate-200"
          >
            Retry
          </button>
        </div>
      )}
      {state === 'ready' && code && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span data-testid="agency-share-code" className="font-mono text-xl font-semibold tracking-[0.2em] text-slate-900 dark:text-white">
            {`${code.slice(0, 4)} ${code.slice(4)}`}
          </span>
          <button
            type="button"
            onClick={() => void copy()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-700 dark:border-slate-600 dark:text-slate-200"
          >
            <Copy className="h-4 w-4" aria-hidden="true" />
            Copy code
          </button>
        </div>
      )}
    </div>
  )
}
