import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Copy, KeyRound, Pencil, PauseCircle, PlayCircle, RefreshCw, Send, ShieldAlert, ShieldOff, Webhook } from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { SubscriptionLimitPrompt, useBillingGate } from '../components/billing/BillingGate'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import {
  MAX_ATTEMPTS,
  MAX_LIVE_ENDPOINTS,
  URL_PROBLEM_MESSAGES,
  VERIFY_SNIPPET,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_TYPES,
  describeDeliveryError,
  describeEvents,
  eventLabel,
  webhookDispatchEnabled,
  webhookUrlProblem,
  type WebhookEventType,
} from '../lib/webhooks'
import { agencyWebhooksApi, type DeliveryRow, type DeliveryStatus, type EndpointRow } from '../services/agencyWebhooksApi'

// #70 item 7: outgoing webhooks. TruckOpti POSTs a signed JSON event to the agency's (or its
// client's) address whenever an LR changes status.
// SECRET RULES (same as the ERP page): the signing secret lives only in `reveal`, is cleared when the
// panel is dismissed or the page unmounts, is never logged, toasted or put in a URL, and is never read
// back from the database (only the last 4 characters, secret_hint, are listed).

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])

const DELIVERY_STYLE: Record<DeliveryStatus, { label: string; tone: string }> = {
  pending: { label: 'Waiting', tone: 'bg-slate-100 text-slate-800 border-slate-300' },
  delivered: { label: 'Delivered', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  failed: { label: 'Failed', tone: 'bg-red-50 text-red-800 border-red-300' },
}

type Action = 'pause' | 'resume' | 'revoke' | 'rotate'

const ACTION_COPY: Record<Action, { button: string; confirm: string; busy: string; warning: string }> = {
  pause: {
    button: 'Pause',
    confirm: 'Pause endpoint',
    busy: 'Pausing…',
    warning: 'While paused, no new events are queued for this address. Events that happen while paused are not sent later.',
  },
  resume: {
    button: 'Resume',
    confirm: 'Resume endpoint',
    busy: 'Resuming…',
    warning: 'New LR changes will be sent to this address again.',
  },
  revoke: {
    button: 'Revoke',
    confirm: 'Revoke permanently',
    busy: 'Revoking…',
    warning: 'Revoking is final. Nothing more is sent, events still waiting are dropped, and the endpoint cannot be resumed.',
  },
  rotate: {
    button: 'Rotate secret',
    confirm: 'Rotate secret',
    busy: 'Rotating…',
    warning: 'Events are signed with the new secret straight away. Update the receiving system with the new secret.',
  },
}

const MAX_NAME = 60

const SAMPLE_PAYLOAD = `POST <your address>
Content-Type: application/json
TruckOpti-Event: consignment.delivered
TruckOpti-Delivery: <delivery id, the same on every retry>
TruckOpti-Signature: t=1764763200,v1=<hex HMAC-SHA256>

{
  "id": "<event id>",
  "type": "consignment.delivered",
  "created_at": "2026-12-03T10:15:00Z",
  "data": {
    "consignment_id": "<id>",
    "gr_number": "GR-000123",
    "status": "delivered",
    "previous_status": "in_transit",
    "event": "delivered",
    "order_id": "<id or null>",
    "client_order_ref": "PO-1001"
  }
}`

function Chip({ tone, label }: { tone: string; label: string }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${tone}`}>{label}</span>
}

function statusChip(e: EndpointRow): { label: string; tone: string } {
  if (e.status === 'active') return { label: 'Active', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
  if (e.status === 'revoked') return { label: 'Revoked', tone: 'bg-red-50 text-red-800 border-red-300' }
  return e.paused_reason === 'failing'
    ? { label: 'Paused: kept failing', tone: 'bg-red-50 text-red-800 border-red-300' }
    : { label: 'Paused', tone: 'bg-amber-50 text-amber-900 border-amber-300' }
}

function formatWhen(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

interface Reveal {
  heading: string
  endpointName: string
  secret: string
}

function EventChecks({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string
  value: WebhookEventType[]
  onChange: (next: WebhookEventType[]) => void
}) {
  const toggle = (type: WebhookEventType) =>
    onChange(value.includes(type) ? value.filter((t) => t !== type) : WEBHOOK_EVENT_TYPES.filter((t) => t === type || value.includes(t)))
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium text-slate-900">Send these LR changes</legend>
      <div className="grid gap-1 sm:grid-cols-3">
        {WEBHOOK_EVENTS.map((ev) => (
          <label key={ev.type} htmlFor={`${idPrefix}-${ev.type}`} className="flex min-h-[44px] items-center gap-2 text-sm text-slate-800">
            <input
              id={`${idPrefix}-${ev.type}`}
              type="checkbox"
              checked={value.includes(ev.type)}
              onChange={() => toggle(ev.type)}
              className={`h-5 w-5 ${FOCUS_RING}`}
            />
            {ev.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export default function AgencyWebhooksPage() {
  const dispatchOn = webhookDispatchEnabled(import.meta.env.VITE_WEBHOOK_DISPATCH_ENABLED)
  useEffect(() => {
    document.title = 'Webhooks - TruckOpti'
  }, [])

  const [endpoints, setEndpoints] = useState<EndpointRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const gate = useBillingGate()
  const allowed = gate.canWrite && gate.erpIncluded
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)

  // The ONLY place the plaintext secret is held. Cleared on dismiss.
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const revealRef = useRef<HTMLDivElement | null>(null)
  const revealReturnRef = useRef<string | null>(null)

  // One idempotency key per create intent: a failed request retries with the same key.
  const createKey = useRef<string | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<WebhookEventType[]>([...WEBHOOK_EVENT_TYPES])
  const [formError, setFormError] = useState<string | null>(null)

  const [busy, setBusy] = useState<string | null>(null)
  const [pending, setPending] = useState<{ id: string; action: Action } | null>(null)
  const confirmRef = useRef<HTMLDivElement | null>(null)
  const [rowMessage, setRowMessage] = useState<{ id: string; text: string } | null>(null)

  const [editing, setEditing] = useState<{ id: string; url: string; events: WebhookEventType[] } | null>(null)

  const [deliveriesFor, setDeliveriesFor] = useState<string | null>(null)
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([])
  const [deliveriesLoading, setDeliveriesLoading] = useState(false)
  const [deliveriesError, setDeliveriesError] = useState<string | null>(null)

  const fetchAll = useCallback(async () => {
    try {
      setError(null)
      setEndpoints(await agencyWebhooksApi.listEndpoints())
      setDenied(false)
    } catch (e) {
      logger.error('[AgencyWebhooksPage] load failed:', e)
      const message = toUserFacingErrorMessage(e, 'Failed to load webhook endpoints')
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(message)
    } finally {
      setLoading(false)
    }
  }, [])

  // Only the newest deliveries request may change what is shown: switching endpoints or hiding the list
  // makes any answer still on its way stale, so a slow reply for A never lands under B.
  const deliveriesSeq = useRef(0)
  const fetchDeliveries = useCallback(async (endpointId: string) => {
    const seq = ++deliveriesSeq.current
    setDeliveriesLoading(true)
    setDeliveriesError(null)
    try {
      const rows = await agencyWebhooksApi.listDeliveries(endpointId)
      if (seq === deliveriesSeq.current) setDeliveries(rows)
    } catch (e) {
      logger.error('[AgencyWebhooksPage] deliveries load failed:', e)
      if (seq === deliveriesSeq.current) setDeliveriesError(toUserFacingErrorMessage(e, 'Failed to load deliveries'))
    } finally {
      if (seq === deliveriesSeq.current) setDeliveriesLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  useEffect(() => {
    if (pending) {
      const buttons = confirmRef.current?.querySelectorAll<HTMLButtonElement>('button')
      buttons?.[buttons.length - 1]?.focus()
    }
  }, [pending])

  useEffect(() => {
    if (reveal) {
      const active = document.activeElement
      revealReturnRef.current = active instanceof HTMLElement && active.id ? active.id : null
      revealRef.current?.focus()
      return
    }
    const backId = revealReturnRef.current
    revealReturnRef.current = null
    if (backId) document.getElementById(backId)?.focus()
  }, [reveal])

  const liveCount = endpoints.filter((e) => e.status !== 'revoked').length
  const atLimit = liveCount >= MAX_LIVE_ENDPOINTS
  const revealOpen = reveal !== null

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    const address = url.trim()
    if (!trimmed) return setFormError('Enter an endpoint name.')
    if (trimmed.length > MAX_NAME) return setFormError(`Keep the name to ${MAX_NAME} characters or fewer.`)
    const problem = webhookUrlProblem(address)
    if (problem) return setFormError(URL_PROBLEM_MESSAGES[problem])
    if (events.length === 0) return setFormError('Choose at least one LR change to send.')
    setFormError(null)
    if (!createKey.current) createKey.current = crypto.randomUUID()
    setBusy('create')
    setLimitInfo(null)
    try {
      const result = await agencyWebhooksApi.createEndpoint({ name: trimmed, url: address, events, idempotencyKey: createKey.current })
      createKey.current = null
      if (result.ok) {
        if (result.secret) {
          setReveal({ heading: 'Endpoint added', endpointName: trimmed, secret: result.secret })
          toast.success('Endpoint added')
        } else {
          toast.success('This endpoint was already added')
          setFormError('This endpoint already existed, and its secret was shown only once. Use Rotate secret to get a new one.')
        }
        setName('')
        setUrl('')
        setEvents([...WEBHOOK_EVENT_TYPES])
        await fetchAll()
      } else {
        setFormError(result.message)
        toast.error(result.message)
      }
    } catch (err) {
      logger.error('[AgencyWebhooksPage] create failed:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) {
        setLimitInfo(limit)
        return
      }
      const message = toUserFacingErrorMessage(err, 'Failed to add the endpoint')
      setFormError(message)
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const handleConfirm = async (endpoint: EndpointRow, action: Action) => {
    setBusy(`${action}:${endpoint.id}`)
    setRowMessage(null)
    setLimitInfo(null)
    try {
      if (action === 'rotate') {
        const result = await agencyWebhooksApi.rotateSecret(endpoint.id, endpoint.version)
        if (result.ok) {
          setReveal({ heading: 'Secret rotated', endpointName: endpoint.name, secret: result.secret })
          toast.success('Secret rotated')
        } else {
          setRowMessage({ id: endpoint.id, text: result.message })
          toast.error(result.message)
        }
      } else {
        const to = action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'revoked'
        const result = await agencyWebhooksApi.setStatus(endpoint.id, to, endpoint.version)
        if (result.ok) toast.success(action === 'revoke' ? 'Endpoint revoked' : action === 'pause' ? 'Endpoint paused' : 'Endpoint resumed')
        else {
          setRowMessage({ id: endpoint.id, text: result.message })
          toast.error(result.message)
        }
      }
      setPending(null)
      await fetchAll()
    } catch (err) {
      logger.error('[AgencyWebhooksPage] action failed:', action, err)
      const limit = action === 'rotate' || action === 'resume' ? subscriptionInfoFromError(err) : null
      if (limit) {
        setPending(null)
        setLimitInfo(limit)
        return
      }
      const message = toUserFacingErrorMessage(err, action === 'rotate' ? 'Failed to rotate the secret' : 'Failed to change the endpoint')
      setRowMessage({ id: endpoint.id, text: message })
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const handleSaveEdit = async (endpoint: EndpointRow) => {
    if (!editing) return
    const address = editing.url.trim()
    const problem = webhookUrlProblem(address)
    if (problem) return setRowMessage({ id: endpoint.id, text: URL_PROBLEM_MESSAGES[problem] })
    if (editing.events.length === 0) return setRowMessage({ id: endpoint.id, text: 'Choose at least one LR change to send.' })
    setBusy(`edit:${endpoint.id}`)
    setRowMessage(null)
    try {
      const result = await agencyWebhooksApi.updateEndpoint(endpoint.id, address, editing.events, endpoint.version)
      if (result.ok) {
        toast.success('Endpoint saved')
        setEditing(null)
        await fetchAll()
      } else {
        setRowMessage({ id: endpoint.id, text: result.message })
        toast.error(result.message)
      }
    } catch (err) {
      logger.error('[AgencyWebhooksPage] update failed:', err)
      const message = toUserFacingErrorMessage(err, 'Failed to save the endpoint')
      setRowMessage({ id: endpoint.id, text: message })
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const handleSendTest = async (endpoint: EndpointRow) => {
    setBusy(`test:${endpoint.id}`)
    setRowMessage(null)
    setLimitInfo(null)
    try {
      const result = await agencyWebhooksApi.sendTest(endpoint.id)
      if (result.ok) {
        if (!dispatchOn) toast.success('Test event saved. Sending starts after launch.')
        else toast.success(result.replay ? 'A test event is already waiting to be sent' : 'Test event queued')
        if (deliveriesFor === endpoint.id) await fetchDeliveries(endpoint.id)
      } else {
        setRowMessage({ id: endpoint.id, text: result.message })
        toast.error(result.message)
      }
    } catch (err) {
      logger.error('[AgencyWebhooksPage] send test failed:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) {
        setLimitInfo(limit)
        return
      }
      const message = toUserFacingErrorMessage(err, 'Failed to queue a test event')
      setRowMessage({ id: endpoint.id, text: message })
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const toggleDeliveries = (id: string) => {
    if (deliveriesFor === id) {
      deliveriesSeq.current += 1
      setDeliveriesFor(null)
      setDeliveriesLoading(false)
      return
    }
    setDeliveriesFor(id)
    setDeliveries([])
    fetchDeliveries(id)
  }

  const handleCopy = async (secret: string) => {
    try {
      await navigator.clipboard.writeText(secret)
      toast.success('Secret copied')
    } catch {
      // Deliberately not logging the error object: keep the secret out of every log path.
      toast.error('Could not copy. Select the secret and copy it by hand.')
    }
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="webhooks-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading webhooks…</span>
      </div>
    )
  }

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="webhooks-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto text-amber-700" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">You do not have access to webhooks</h1>
          <p className="mt-1 text-sm text-slate-700">Ask the agency owner for dispatcher access.</p>
        </div>
      </div>
    )
  }

  const btn = `flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <div className="space-y-1">
        <Link to="/agency/erp" className={`inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-indigo-700 ${FOCUS_RING}`}>
          <ArrowLeft size={16} aria-hidden="true" /> ERP connections
        </Link>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Webhooks</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Tell a client&apos;s system the moment an LR is created, picked up, in transit or delivered. Each message is signed so the receiver can
          check it came from you.
        </p>
      </div>

      {!dispatchOn && (
        <div
          role="status"
          data-testid="webhooks-dispatch-off"
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <p className="font-semibold">Sending starts after launch</p>
          <p className="mt-1">
            You can add endpoints and send test events now. They are saved and show as Waiting, but nothing is sent to your
            address until sending is switched on at launch.
          </p>
        </div>
      )}

      {limitInfo && <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              fetchAll()
            }}
            className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}
          >
            Retry
          </button>
        </div>
      )}

      {reveal && (
        <div
          ref={revealRef}
          tabIndex={-1}
          role="alertdialog"
          aria-labelledby="webhooks-reveal-title"
          aria-describedby="webhooks-reveal-warning"
          data-testid="webhooks-secret-panel"
          className={`space-y-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 ${FOCUS_RING}`}
        >
          <h2 id="webhooks-reveal-title" className="flex items-center gap-2 text-base font-bold text-slate-900">
            <KeyRound size={18} aria-hidden="true" />
            {reveal.heading}: {reveal.endpointName}
          </h2>
          <p id="webhooks-reveal-warning" className="text-sm font-semibold text-amber-900">
            Copy this signing secret now and give it to whoever runs the receiving system. It will not be shown again. If it is lost, rotate the
            secret to get a new one.
          </p>
          <pre data-testid="webhooks-secret-value" className="whitespace-pre-wrap break-all rounded-lg border border-amber-300 bg-white p-3 text-sm text-slate-900">
            {reveal.secret}
          </pre>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => handleCopy(reveal.secret)}
              className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white ${FOCUS_RING}`}
            >
              <Copy size={16} aria-hidden="true" /> Copy secret
            </button>
            <button
              type="button"
              onClick={() => setReveal(null)}
              className={`min-h-[44px] rounded-xl border border-slate-400 bg-white px-4 text-sm font-semibold text-slate-900 ${FOCUS_RING}`}
            >
              I have saved it, dismiss
            </button>
          </div>
        </div>
      )}

      <section aria-labelledby="webhooks-create" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3" data-testid="webhooks-create">
        <h2 id="webhooks-create" className="text-base font-bold text-slate-900">New endpoint</h2>
        {atLimit ? (
          <p data-testid="webhooks-at-limit" className="text-sm text-slate-700">
            You have {MAX_LIVE_ENDPOINTS} endpoints, the most allowed. Revoke one you no longer use to add another.
          </p>
        ) : (
          <form onSubmit={handleCreate} noValidate className="grid gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="webhooks-name" className="block text-sm font-medium text-slate-900">Name</label>
              <input
                id="webhooks-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={MAX_NAME}
                autoComplete="off"
                placeholder="For example: Acme Steel SAP"
                className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 ${FOCUS_RING}`}
              />
            </div>
            <div>
              <label htmlFor="webhooks-url" className="block text-sm font-medium text-slate-900">Address (https)</label>
              <input
                id="webhooks-url"
                type="url"
                inputMode="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                maxLength={500}
                autoComplete="off"
                placeholder="https://hooks.yourclient.com/truckopti"
                className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 ${FOCUS_RING}`}
              />
            </div>
            <div className="md:col-span-2">
              <EventChecks idPrefix="webhooks-new" value={events} onChange={setEvents} />
            </div>
            {formError && (
              <p role="alert" className="md:col-span-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{formError}</p>
            )}
            {revealOpen && <p className="md:col-span-2 text-sm text-amber-900">Dismiss the secret above before adding another endpoint.</p>}
            <div className="md:col-span-2">
              <button
                id="webhooks-create-submit"
                type="submit"
                disabled={busy !== null || revealOpen || !allowed}
                title={gate.erpTitle}
                className={`flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto ${FOCUS_RING}`}
              >
                <Webhook size={16} aria-hidden="true" />
                {busy === 'create' ? 'Adding…' : 'Add endpoint'}
              </button>
            </div>
          </form>
        )}
      </section>

      <section aria-labelledby="webhooks-list" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3" data-testid="webhooks-list">
        <h2 id="webhooks-list" className="text-base font-bold text-slate-900">Endpoints</h2>
        {endpoints.length === 0 ? (
          <p data-testid="webhooks-empty" className="text-sm text-slate-700">No endpoint yet. Add one above to start sending LR changes.</p>
        ) : (
          <ul aria-labelledby="webhooks-list" className="space-y-3">
            {endpoints.map((ep) => {
              const isPending = pending?.id === ep.id ? pending.action : null
              const revoked = ep.status === 'revoked'
              const chip = statusChip(ep)
              const isEditing = editing?.id === ep.id
              return (
                <li key={ep.id} data-testid={`webhooks-endpoint-${ep.id}`} className="space-y-3 rounded-xl border border-slate-200 p-3">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-words">{ep.name}</p>
                      <p className="text-xs text-slate-600 break-all">{ep.url}</p>
                    </div>
                    <Chip tone={chip.tone} label={chip.label} />
                  </div>

                  <dl className="grid gap-1 text-sm text-slate-800 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <dt className="inline text-slate-600">Sends: </dt>
                      <dd className="inline">{describeEvents(ep.events)}</dd>
                    </div>
                    <div>
                      <dt className="inline text-slate-600">Secret ends in: </dt>
                      <dd className="inline font-mono">…{ep.secret_hint}</dd>
                    </div>
                    {ep.failure_streak > 0 && !revoked && (
                      <div data-testid={`webhooks-streak-${ep.id}`}>
                        <dt className="inline text-slate-600">Deliveries failed in a row: </dt>
                        <dd className="inline">{ep.failure_streak}</dd>
                      </div>
                    )}
                  </dl>
                  {ep.paused_reason === 'failing' && ep.status === 'paused' && (
                    <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                      Sending stopped because 5 deliveries in a row failed after every retry. Fix the receiving system, then resume and send a test.
                    </p>
                  )}

                  {!revoked && !isEditing && (
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap" role="group" aria-label={`Actions for ${ep.name}`}>
                      <button
                        type="button"
                        id={`webhooks-action-${ep.id}-test`}
                        onClick={() => handleSendTest(ep)}
                        disabled={busy !== null || ep.status !== 'active' || !allowed}
                        title={ep.status !== 'active' ? 'Resume the endpoint first' : gate.erpTitle}
                        aria-label={`Send a test event to ${ep.name}`}
                        className={btn}
                      >
                        <Send size={16} aria-hidden="true" /> {busy === `test:${ep.id}` ? 'Sending…' : 'Send test'}
                      </button>
                      {ep.status === 'active' ? (
                        <button type="button" id={`webhooks-action-${ep.id}-pause`} onClick={() => setPending({ id: ep.id, action: 'pause' })} disabled={busy !== null} aria-label={`Pause ${ep.name}`} className={btn}>
                          <PauseCircle size={16} aria-hidden="true" /> Pause
                        </button>
                      ) : (
                        <button
                          type="button"
                          id={`webhooks-action-${ep.id}-resume`}
                          onClick={() => setPending({ id: ep.id, action: 'resume' })}
                          disabled={busy !== null || !allowed}
                          title={gate.erpTitle}
                          aria-label={`Resume ${ep.name}`}
                          className={btn}
                        >
                          <PlayCircle size={16} aria-hidden="true" /> Resume
                        </button>
                      )}
                      <button
                        type="button"
                        id={`webhooks-action-${ep.id}-edit`}
                        onClick={() => {
                          setRowMessage(null)
                          setEditing({ id: ep.id, url: ep.url, events: [...ep.events] })
                        }}
                        disabled={busy !== null}
                        aria-label={`Edit ${ep.name}`}
                        className={btn}
                      >
                        <Pencil size={16} aria-hidden="true" /> Edit
                      </button>
                      <button
                        type="button"
                        id={`webhooks-action-${ep.id}-rotate`}
                        onClick={() => setPending({ id: ep.id, action: 'rotate' })}
                        disabled={busy !== null || revealOpen || !allowed}
                        title={gate.erpTitle}
                        aria-label={`Rotate secret for ${ep.name}`}
                        className={btn}
                      >
                        <KeyRound size={16} aria-hidden="true" /> Rotate secret
                      </button>
                      <button
                        type="button"
                        id={`webhooks-action-${ep.id}-revoke`}
                        onClick={() => setPending({ id: ep.id, action: 'revoke' })}
                        disabled={busy !== null}
                        aria-label={`Revoke ${ep.name}`}
                        className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-red-300 px-4 text-sm font-semibold text-red-800 disabled:opacity-60 ${FOCUS_RING}`}
                      >
                        <ShieldOff size={16} aria-hidden="true" /> Revoke
                      </button>
                    </div>
                  )}
                  {revoked && <p className="text-sm text-slate-700">This endpoint was revoked. Nothing more is sent to it.</p>}

                  {isEditing && editing && (
                    <div data-testid={`webhooks-edit-${ep.id}`} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div>
                        <label htmlFor={`webhooks-edit-url-${ep.id}`} className="block text-sm font-medium text-slate-900">Address (https)</label>
                        <input
                          id={`webhooks-edit-url-${ep.id}`}
                          type="url"
                          inputMode="url"
                          value={editing.url}
                          onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                          maxLength={500}
                          autoComplete="off"
                          className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 ${FOCUS_RING}`}
                        />
                      </div>
                      <EventChecks idPrefix={`webhooks-edit-${ep.id}`} value={editing.events} onChange={(next) => setEditing({ ...editing, events: next })} />
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(ep)}
                          disabled={busy !== null}
                          className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
                        >
                          {busy === `edit:${ep.id}` ? 'Saving…' : 'Save'}
                        </button>
                        <button type="button" onClick={() => setEditing(null)} disabled={busy !== null} className={btn}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {isPending && (
                    <div
                      ref={confirmRef}
                      role="alertdialog"
                      aria-label={`Confirm ${ACTION_COPY[isPending].button} for ${ep.name}`}
                      data-testid={`webhooks-confirm-${ep.id}`}
                      className={`space-y-2 rounded-xl border p-3 ${isPending === 'revoke' ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-slate-50'}`}
                    >
                      <p className="text-sm text-slate-900">{ACTION_COPY[isPending].warning}</p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          onClick={() => handleConfirm(ep, isPending)}
                          disabled={busy !== null}
                          className={`min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-60 ${isPending === 'revoke' ? 'bg-red-700' : 'bg-indigo-600'} ${FOCUS_RING}`}
                        >
                          {busy === `${isPending}:${ep.id}` ? ACTION_COPY[isPending].busy : ACTION_COPY[isPending].confirm}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPending(null)
                            document.getElementById(`webhooks-action-${ep.id}-${isPending}`)?.focus()
                          }}
                          disabled={busy !== null}
                          className={btn}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {rowMessage?.id === ep.id && (
                    <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{rowMessage.text}</p>
                  )}

                  <button
                    type="button"
                    onClick={() => toggleDeliveries(ep.id)}
                    aria-expanded={deliveriesFor === ep.id}
                    aria-label={`${deliveriesFor === ep.id ? 'Hide' : 'Show'} recent deliveries for ${ep.name}`}
                    className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
                  >
                    {deliveriesFor === ep.id ? 'Hide deliveries' : 'Recent deliveries'}
                  </button>

                  {deliveriesFor === ep.id && (
                    <div data-testid={`webhooks-deliveries-${ep.id}`} className="rounded-xl border border-slate-200 p-3">
                      {deliveriesError && (
                        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-red-800">
                          <span>{deliveriesError}</span>
                          <button type="button" onClick={() => fetchDeliveries(ep.id)} className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}>
                            Retry
                          </button>
                        </div>
                      )}
                      {deliveriesLoading ? (
                        <div role="status" aria-busy="true" className="py-2 text-center">
                          <RefreshCw className="mx-auto animate-spin text-indigo-600" size={20} aria-hidden="true" />
                          <span className="sr-only">Loading deliveries…</span>
                        </div>
                      ) : deliveries.length === 0 && !deliveriesError ? (
                        <p className="text-sm text-slate-700">Nothing sent yet. Deliveries appear here when an LR changes or you send a test.</p>
                      ) : deliveries.length > 0 ? (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-sm">
                            <caption className="sr-only">Recent deliveries for {ep.name}</caption>
                            <thead>
                              <tr className="border-b border-slate-200 text-xs text-slate-600">
                                <th scope="col" className="py-2 pr-3 font-semibold">Queued</th>
                                <th scope="col" className="py-2 pr-3 font-semibold">Event</th>
                                <th scope="col" className="py-2 pr-3 font-semibold">LR</th>
                                <th scope="col" className="py-2 pr-3 font-semibold">Result</th>
                                <th scope="col" className="py-2 font-semibold">Details</th>
                              </tr>
                            </thead>
                            <tbody>
                              {deliveries.map((d) => {
                                const why = describeDeliveryError(d.last_error, d.last_status_code)
                                const detail =
                                  d.status === 'delivered'
                                    ? `Answered ${d.last_status_code ?? '2xx'}${d.attempts > 1 ? ` after ${d.attempts} tries` : ''}`
                                    : d.status === 'pending'
                                      ? `${why ? `${why}. ` : ''}Next try ${formatWhen(d.next_attempt_at)} (try ${Math.min(d.attempts + 1, MAX_ATTEMPTS)} of ${d.event_type === 'ping' ? 1 : MAX_ATTEMPTS})`
                                      : `${why ?? 'Failed'}${d.event_type === 'ping' ? '' : ` after ${d.attempts} tries`}`
                                return (
                                  <tr key={d.id} data-testid={`webhooks-delivery-${d.id}`} className="border-b border-slate-100 align-top">
                                    <td className="py-2 pr-3 whitespace-nowrap">{formatWhen(d.created_at)}</td>
                                    <td className="py-2 pr-3">{eventLabel(d.event_type)}</td>
                                    <td className="py-2 pr-3 font-mono text-xs">{d.grNumber ?? '—'}</td>
                                    <td className="py-2 pr-3">
                                      <Chip tone={DELIVERY_STYLE[d.status].tone} label={DELIVERY_STYLE[d.status].label} />
                                    </td>
                                    <td className="py-2 text-slate-800">{detail}</td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="webhooks-how" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2" data-testid="webhooks-how">
        <h2 id="webhooks-how" className="text-base font-bold text-slate-900">What the receiver gets</h2>
        <p className="text-sm text-slate-800">Each LR change is sent as one POST request with a JSON body, like this:</p>
        <pre data-testid="webhooks-sample" className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{SAMPLE_PAYLOAD}</pre>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-800">
          <li>Any 2xx answer counts as received. Anything else, no answer within 10 seconds, or a redirect is retried after 1 minute, 5 minutes, 30 minutes, 2, 6, 12 and 24 hours, then given up.</li>
          <li>After 5 failed deliveries in a row the endpoint pauses itself, so a broken address does not pile up retries.</li>
          <li>A retry carries the same TruckOpti-Delivery value, so the receiver can ignore a message it already handled.</li>
          <li>The body has the LR number, its status and the client&apos;s order reference. It never includes notes, people or prices.</li>
        </ul>
        <p className="text-sm text-slate-800">The receiver should check the signature before trusting a message:</p>
        <pre data-testid="webhooks-verify" className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{VERIFY_SNIPPET}</pre>
      </section>
    </div>
  )
}
