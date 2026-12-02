import { useEffect, useState } from 'react'
import { CloudOff, LogOut, RefreshCw } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'

type RetryStatus = 'idle' | 'checking' | 'failed'

/**
 * Shown when the role lookup failed (accessError 'role_lookup_failed' or role 'unresolved').
 * A signed-in user with unknown access must not land on any customer or portal shell.
 * "Try again" re-runs the role lookup; "Sign out" ends the session on this device.
 */
export default function AccessRetryScreen() {
  const { retryAccess, logout } = useAuthStore()
  const [status, setStatus] = useState<RetryStatus>('idle')

  useEffect(() => {
    document.title = 'Account access - TruckOpti'
  }, [])

  const handleRetry = async () => {
    if (status === 'checking') return
    setStatus('checking')
    try {
      await retryAccess()
    } catch {
      // retryAccess reports its own failures through the logger; the screen stays up.
    }
    // Only reached while this screen is still mounted, which means access is still unresolved.
    // On success the guard re-renders the real shell and this component unmounts.
    setStatus('failed')
  }

  const checking = status === 'checking'

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 dark:from-slate-900 dark:to-slate-800 flex items-center justify-center p-4">
      <div className="max-w-md w-full rounded-3xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 shadow-xl p-6 sm:p-8 text-center">
        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">
          <CloudOff className="h-8 w-8" aria-hidden="true" />
        </div>

        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
          Account access unavailable
        </h1>

        <p className="mt-3 text-sm sm:text-base text-slate-600 dark:text-slate-300">
          We could not check your account access. Check your connection and try again.
        </p>

        <p role="status" aria-live="polite" className="mt-4 min-h-[1.5rem] text-sm font-medium text-slate-700 dark:text-slate-200">
          {checking && 'Checking your access...'}
          {status === 'failed' && 'We still could not check your access. Try again in a moment.'}
        </p>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={handleRetry}
            disabled={checking}
            aria-busy={checking}
            className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-primary-600 px-6 py-3 font-semibold text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
          >
            <RefreshCw className={`h-5 w-5 ${checking ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
            Try again
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-600 px-6 py-3 font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
          >
            <LogOut className="h-5 w-5" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>
    </div>
  )
}
