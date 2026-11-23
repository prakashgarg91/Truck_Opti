import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, AlertTriangle, FileText, RefreshCw, ShieldCheck } from 'lucide-react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  adminSupabaseApi,
  type AdminDriverDocumentSummary,
  type AdminDriverProfile,
} from '../services/adminSupabaseApi'
import { toUserFacingErrorMessage } from '../utils/userFacingError'

/**
 * Admin driver detail — documents view.
 *
 * The real documents for drivers who sign up now live in
 * driver_kyc_documents (read through the admin-checked driver-kyc path via
 * adminSupabaseApi.getDriverKycDocuments); the drivers-row dl_url/rc_url
 * columns are only a legacy fallback and are shown presence-only, never as
 * links. Every status, version and timestamp rendered here came from the
 * server; a failed load shows an error with Retry, never an empty list.
 */

const DRIVER_STATUS_COLORS: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400',
  approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
  suspended: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400',
}

const DOCUMENT_STATUS_META: Record<string, { label: string; badge: string }> = {
  pending: { label: 'Not uploaded', badge: 'bg-slate-100 text-slate-500 dark:bg-slate-700/50 dark:text-slate-400' },
  pending_review: { label: 'Pending review', badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
  accepted: { label: 'Accepted', badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400' },
  rejected: { label: 'Review Needed', badge: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400' },
  legacy: { label: 'On file (legacy)', badge: 'bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-400' },
}

function formatDocumentTime(value: string | null): string {
  if (!value) return '—'
  return new Date(value).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function DocumentRow({ doc }: { doc: AdminDriverDocumentSummary }) {
  const statusMeta = DOCUMENT_STATUS_META[doc.status] ?? DOCUMENT_STATUS_META.pending
  return (
    <article
      id={`admin-driver-doc-${doc.kind}`}
      aria-label={doc.title}
      className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-1.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200 truncate">{doc.title}</p>
          {doc.source === 'kyc' && doc.version > 0 && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400">
              v{doc.version}
            </span>
          )}
        </div>
        <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium flex-shrink-0 ${statusMeta.badge}`}>
          {statusMeta.label}
        </span>
      </div>

      {doc.source === 'kyc' && (
        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
          {doc.fileName ?? 'Uploaded file'} · Uploaded {formatDocumentTime(doc.uploadedAt)}
        </p>
      )}
      {doc.source === 'kyc' && doc.reviewedAt && (
        <p className="text-xs text-slate-400 dark:text-slate-500">Reviewed {formatDocumentTime(doc.reviewedAt)}</p>
      )}
      {doc.source === 'kyc' && doc.status === 'rejected' && doc.rejectionReason && (
        <p className="text-xs text-red-600 dark:text-red-400 flex items-start gap-1.5">
          <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" />
          Rejection reason: {doc.rejectionReason}
        </p>
      )}

      {doc.source === 'legacy' && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Legacy copy from the pre-KYC registration. Ask the driver to re-upload it for review.
        </p>
      )}
      {doc.source === 'missing' && (
        <p className="text-xs text-slate-400 dark:text-slate-500">No document uploaded yet.</p>
      )}
    </article>
  )
}

export default function AdminDriverDetailPage() {
  useEffect(() => {
    document.title = 'Driver Details - TruckOpti'
  }, [])
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [driver, setDriver] = useState<AdminDriverProfile | null>(null)
  const [documents, setDocuments] = useState<AdminDriverDocumentSummary[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setError(null)
    try {
      const data = await adminSupabaseApi.getDriverKycDocuments(id)
      setDriver(data.driver)
      setDocuments(data.documents)
    } catch (caught) {
      setError(toUserFacingErrorMessage(caught, 'Unable to load driver details right now. Please try again.'))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  if (loading && !documents) {
    return (
      <div className="min-h-screen flex items-center justify-center" aria-label="Loading driver details">
        <RefreshCw size={28} className="animate-spin text-blue-600" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 p-4 md:p-8 max-w-md md:max-w-3xl mx-auto">
        <div role="alert" className="rounded-2xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/30 p-4 space-y-3">
          <p className="text-sm text-red-600 dark:text-red-400 flex items-center gap-1.5">
            <AlertTriangle size={14} />
            {error}
          </p>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-red-600 text-white disabled:opacity-50"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!driver || !documents) return null

  const kycCount = documents.filter((doc) => doc.source === 'kyc').length
  const legacyCount = documents.filter((doc) => doc.source === 'legacy').length

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      {/* Header */}
      <div className="sticky top-0 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 z-10 px-4 py-3 flex items-center gap-3">
        <button aria-label="Back to drivers" onClick={() => navigate('/admin/drivers')} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700">
          <ArrowLeft size={20} className="text-slate-600 dark:text-slate-300" />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="font-bold text-slate-800 dark:text-slate-100 truncate">{driver.full_name}</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">Driver Documents</p>
        </div>
        <span className={`text-xs px-2.5 py-1 rounded-full font-semibold flex-shrink-0 ${DRIVER_STATUS_COLORS[driver.status] ?? DRIVER_STATUS_COLORS.pending}`}>
          {driver.status}
        </span>
      </div>

      <div className="p-4 md:p-8 space-y-4 max-w-md md:max-w-3xl mx-auto">
        {/* Summary */}
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm space-y-1">
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">{driver.full_name}</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">{driver.phone}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
            {kycCount} of {documents.length} documents through KYC upload
            {legacyCount > 0 ? ` · ${legacyCount} legacy cop${legacyCount === 1 ? 'y' : 'ies'} on file` : ''}
          </p>
        </div>

        {/* Documents */}
        <section aria-label="KYC Documents" className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-2">
              <FileText size={16} className="text-blue-500" />
              Documents
            </h3>
            <button
              type="button"
              onClick={() => void load()}
              aria-label="Refresh documents"
              disabled={loading}
              className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          <div className="space-y-2.5">
            {documents.map((doc) => (
              <DocumentRow key={doc.kind} doc={doc} />
            ))}
          </div>

          <p className="text-[11px] text-slate-400 dark:text-slate-500 flex items-center gap-1.5">
            <ShieldCheck size={12} />
            Statuses, versions and timestamps come from the server. Legacy copies predate the KYC upload flow and are not reviewable here.
          </p>
        </section>
      </div>
    </div>
  )
}
