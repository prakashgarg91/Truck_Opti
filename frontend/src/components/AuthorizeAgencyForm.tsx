import { useState } from 'react'
import { customerShipmentsApi, normaliseAgencyCode } from '../services/customerSupabaseApi'
import { logger } from '../utils/logger'

// BOOK-11: authorise a transport agency for one shipment by the short code the agency shares
// (shown on its Profile page). The grant runs authorize_agency_by_share_code.

interface Props {
  shipmentId: string
  className?: string
}

export default function AuthorizeAgencyForm({ shipmentId, className = '' }: Props) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const inputId = `authorize-agency-code-${shipmentId}`

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^[A-Z0-9]{8}$/.test(normaliseAgencyCode(code))) {
      setMessage({ kind: 'error', text: 'An agency code has 8 letters and numbers.' })
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      const result = await customerShipmentsApi.authorizeAgencyByCode(shipmentId, code)
      const name = result.agencyName ?? 'The agency'
      const text = result.state === 'already_active'
        ? `${name} can already quote for this shipment.`
        : `${name} can now quote for this shipment.`
      setMessage({ kind: 'success', text })
      setCode('')
    } catch (error) {
      logger.error('[AuthorizeAgencyForm] authorizeAgencyByCode:', error)
      const text = error instanceof Error && error.message ? error.message : 'Failed to authorize agency'
      setMessage({ kind: 'error', text })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className={`space-y-3 text-left ${className}`}>
      <label htmlFor={inputId} className="block text-xs font-medium text-slate-600 dark:text-slate-400">
        {'Send to a transport agency (optional)'}
      </label>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {'Enter the agency code the transport agency gave you. The agency can then see the route, weight, date and truck type and quote for this shipment.'}
      </p>
      <input
        id={inputId}
        type="text"
        autoComplete="off"
        autoCapitalize="characters"
        maxLength={12}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="e.g., AB3D EF7H"
        className="w-full px-3 py-2 text-sm uppercase tracking-widest bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-lg"
        disabled={busy}
      />
      <button
        type="submit"
        disabled={busy || !code.trim()}
        className="w-full min-h-[44px] btn btn-primary py-2 text-sm disabled:opacity-50"
      >
        {busy ? 'Sending...' : 'Send to agency'}
      </button>
      {message && (
        <p
          role="status"
          className={`text-xs ${message.kind === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}
        >
          {message.text}
        </p>
      )}
    </form>
  )
}
