import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, LifeBuoy } from 'lucide-react'
import {
  adminSupportAccessApi,
  type SupportAccessGrant,
} from '../services/adminSupabaseApi'
import {
  SUPPORT_ACCESS_WINDOW_MINUTES,
  SUPPORT_REASON_MAX,
  grantState,
  isJobId,
  minutesRemaining,
  validateSupportReason,
} from '../lib/supportAccess'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import AdminLoadError from './AdminLoadError'

// Support access: an admin reads one driver's live position for one job for a fixed window. The server
// (admin_location_access_grant) enforces the role, the reason and the window. This screen starts a grant
// and lists the admin's own grants. Read logs are not shown: RLS does not let the admin read them.

const BUTTON =
  'inline-flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] px-4 py-2 rounded-xl text-sm font-medium ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'
const INPUT =
  'w-full min-h-[44px] px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 ' +
  'text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent'
const LABEL = 'block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1'
const HINT = 'text-xs text-slate-500 dark:text-slate-400'
const TH = 'py-2 pr-3 font-medium'
const TD = 'py-2 pr-3 align-top'
const TR = 'border-t border-slate-100 dark:border-slate-700 text-slate-800 dark:text-slate-100'
const MONO = 'font-mono text-xs break-all'

const NOW_TICK_MS = 30_000

function formatDateTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
}

/** Current time, refreshed every 30 seconds so the remaining minutes stay roughly right. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

interface FieldErrors {
  jobId?: string
  reason?: string
}

interface Started {
  jobId: string
  expiresAt: string
}

export default function AdminSupportAccessPage() {
  const navigate = useNavigate()
  const now = useNow(NOW_TICK_MS)

  const [jobId, setJobId] = useState('')
  const [reason, setReason] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [started, setStarted] = useState<Started | null>(null)

  const [grants, setGrants] = useState<SupportAccessGrant[]>([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)

  const jobInputRef = useRef<HTMLInputElement>(null)
  const reasonInputRef = useRef<HTMLTextAreaElement>(null)

  const loadGrants = useCallback(async () => {
    setListLoading(true)
    setListError(null)
    try {
      setGrants(await adminSupportAccessApi.listOwnGrants())
    } catch (e) {
      logger.error('[AdminSupportAccess] grants:', e)
      setGrants([])
      setListError(toUserFacingErrorMessage(e, 'Unable to load support access grants right now. Please try again.'))
    } finally {
      setListLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadGrants()
  }, [loadGrants])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return

    const trimmedJobId = jobId.trim()
    const reasonCheck = validateSupportReason(reason)
    const nextErrors: FieldErrors = {}
    if (!isJobId(trimmedJobId)) {
      nextErrors.jobId = 'Enter the job ID as a full UUID, for example from the trip page.'
    }
    if (!reasonCheck.ok) {
      nextErrors.reason = reasonCheck.error
    }

    setFieldErrors(nextErrors)
    setSubmitError(null)
    setStarted(null)

    if (nextErrors.jobId) {
      jobInputRef.current?.focus()
      return
    }
    if (!reasonCheck.ok) {
      reasonInputRef.current?.focus()
      return
    }

    setSubmitting(true)
    try {
      const result = await adminSupportAccessApi.grant(trimmedJobId, reasonCheck.value)
      setStarted({ jobId: trimmedJobId, expiresAt: result.expiresAt })
      setJobId('')
      setReason('')
      void loadGrants()
    } catch (e) {
      logger.error('[AdminSupportAccess] grant:', e)
      setSubmitError(toUserFacingErrorMessage(e, 'Support access could not be started. Please try again.'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate('/admin')}
          className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 min-h-[44px] min-w-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          aria-label="Back to admin dashboard"
        >
          <ChevronLeft className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
        </button>
        <LifeBuoy className="w-5 h-5 text-indigo-600" aria-hidden="true" />
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Support access</h1>
      </div>

      <section aria-labelledby="support-start-heading" className="bg-white dark:bg-slate-800 rounded-2xl p-4 md:p-6 shadow-sm space-y-4">
        <div className="space-y-1">
          <h2 id="support-start-heading" className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            Start access to one job
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {`You can read the driver's live position for this job for ${SUPPORT_ACCESS_WINDOW_MINUTES} minutes from the moment you start. The access ends by itself. Every read is logged with your reason.`}
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4" aria-describedby={submitError ? 'support-submit-error' : undefined}>
          <div>
            <label htmlFor="support-job-id" className={LABEL}>Job ID</label>
            <input
              id="support-job-id"
              ref={jobInputRef}
              type="text"
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={fieldErrors.jobId ? true : undefined}
              aria-describedby={fieldErrors.jobId ? 'support-job-id-hint support-job-id-error' : 'support-job-id-hint'}
              className={INPUT}
            />
            <p id="support-job-id-hint" className={`${HINT} mt-1`}>The job ID is a UUID, for example 3f2a9c1e-0b7d-4e8a-9c31-7d2b5a6e8f10.</p>
            {fieldErrors.jobId && (
              <p id="support-job-id-error" role="alert" className="text-sm text-red-600 dark:text-red-400 mt-1">{fieldErrors.jobId}</p>
            )}
          </div>

          <div>
            <label htmlFor="support-reason" className={LABEL}>Reason for access</label>
            <textarea
              id="support-reason"
              ref={reasonInputRef}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={SUPPORT_REASON_MAX}
              aria-invalid={fieldErrors.reason ? true : undefined}
              aria-describedby={fieldErrors.reason ? 'support-reason-count support-reason-error' : 'support-reason-count'}
              className={INPUT}
            />
            <p id="support-reason-count" className={`${HINT} mt-1`}>
              {`${reason.length} of ${SUPPORT_REASON_MAX} characters. Required.`}
            </p>
            {fieldErrors.reason && (
              <p id="support-reason-error" role="alert" className="text-sm text-red-600 dark:text-red-400 mt-1">{fieldErrors.reason}</p>
            )}
          </div>

          {submitError && (
            <p id="support-submit-error" role="alert" className="text-sm text-red-600 dark:text-red-400">{submitError}</p>
          )}

          {started && (
            <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
              {`Access to job ${started.jobId} is open until ${formatDateTime(started.expiresAt)}. Every read is logged.`}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
            className={`${BUTTON} bg-indigo-600 text-white hover:bg-indigo-700`}
          >
            {submitting ? 'Starting access...' : `Start ${SUPPORT_ACCESS_WINDOW_MINUTES}-minute access`}
          </button>
        </form>
      </section>

      <section aria-labelledby="support-grants-heading" className="bg-white dark:bg-slate-800 rounded-2xl p-4 md:p-6 shadow-sm space-y-3">
        <div className="space-y-1">
          <h2 id="support-grants-heading" className="text-sm font-semibold text-slate-800 dark:text-slate-100">Your access grants</h2>
          <p className={HINT}>Read logs are kept by the platform and are not shown on this screen.</p>
        </div>

        {listLoading ? (
          <p role="status" data-testid="grants-loading" className="text-sm text-slate-500 dark:text-slate-400 py-6 text-center">
            Loading your grants...
          </p>
        ) : listError ? (
          <AdminLoadError what="support access grants" message={listError} onRetry={() => void loadGrants()} />
        ) : grants.length === 0 ? (
          <p data-testid="grants-empty" className="text-sm text-slate-500 dark:text-slate-400 py-6 text-center">
            You have not started any support access yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table data-testid="grants-table" className="w-full text-sm text-left">
              <caption className="sr-only">Support access grants you started, newest first</caption>
              <thead className="text-xs text-slate-500 dark:text-slate-400">
                <tr>
                  <th scope="col" className={TH}>Job</th>
                  <th scope="col" className={TH}>Reason</th>
                  <th scope="col" className={TH}>Started</th>
                  <th scope="col" className={TH}>Ends</th>
                  <th scope="col" className={TH}>Status</th>
                </tr>
              </thead>
              <tbody>
                {grants.map((grant) => {
                  const state = grantState(grant.expiresAt, now)
                  return (
                    <tr key={grant.id} className={TR}>
                      <td className={TD}><span className={MONO}>{grant.jobId}</span></td>
                      <td className={`${TD} break-words max-w-[12rem]`}>{grant.reason}</td>
                      <td className={TD}>{formatDateTime(grant.grantedAt)}</td>
                      <td className={TD}>{formatDateTime(grant.expiresAt)}</td>
                      <td className={TD}>
                        {state === 'active'
                          ? `Active, ${minutesRemaining(grant.expiresAt, now)} min left`
                          : 'Expired'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
