import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EwayExpiryAlertsView } from '../components/consignments/EwayExpiryAlerts'
import { ewayExpiryAlerts } from '../lib/goodsInvoices'
import { CheckCircle2, Copy, FileDown, FilePlus2, Link2, Printer, QrCode, RefreshCw, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { Link } from 'react-router-dom'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import {
  agencyConsignmentsApi,
  type ConsignmentEventRow,
  type ConsignmentRow,
  type GoodsInvoicesByConsignment,
  type OrderRoute,
  type OrderRow,
  setConsignee,
  trackingLinkUrl,
} from '../services/agencyConsignmentsApi'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { SubscriptionLimitPrompt, useBillingGate } from '../components/billing/BillingGate'
import { buildQrPayload, nextProofState, type ProofEvent, type ProofState } from '../lib/grLr'
import GoodsInvoicesPanel from '../components/consignments/GoodsInvoicesPanel'
import CartonsPanel from '../components/consignments/CartonsPanel'
import RecordDeliveryPanel from '../components/consignments/RecordDeliveryPanel'
import { downloadProofPdf } from '../lib/deliveryProof'
import { downloadGrPdf } from '../lib/grPrint'
import { checkConsigneeDraft } from '../lib/consignee'
import ConsigneePanel from '../components/consignments/ConsigneePanel'
import FreightTermsPanel from '../components/consignments/FreightTermsPanel'
import DetentionPanel from '../components/consignments/DetentionPanel'
import PodPhotoPanel from '../components/consignments/PodPhotoPanel'
import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { messagingConsentApi, type MessagingConsentRow } from '../services/messagingConsentApi'

// TO-146 Consignments (GR/LR). Create a GR for a draft or planned order, then
// record pickup, transit, delivery, receipt or a dispute in order. The database
// owns numbering, the transition rules and the version check; the buttons here
// are only the next legal events from nextProofState. The QR token is fetched on
// demand through the qr command (dispatcher or owner only) and shown as a text
// payload; no QR image library is used yet.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const DENIAL_MESSAGES = new Set([
  'Agency approval is required.',
  'Your access scope does not allow this action.',
  'Sign-in is required.',
])

const STATUS_STYLE: Record<ProofState, { label: string; tone: string }> = {
  created: { label: 'Consignment note created', tone: 'bg-slate-100 text-slate-800 border-slate-300' },
  picked_up: { label: 'Picked up', tone: 'bg-sky-50 text-sky-900 border-sky-200' },
  in_transit: { label: 'In transit', tone: 'bg-indigo-50 text-indigo-900 border-indigo-200' },
  delivered: { label: 'Delivered', tone: 'bg-amber-50 text-amber-900 border-amber-300' },
  receipt_confirmed: { label: 'Receipt confirmed', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  disputed: { label: 'Disputed', tone: 'bg-red-50 text-red-800 border-red-300' },
}

const EVENT_ORDER: ProofEvent[] = ['pickup_scanned', 'transit_started', 'delivery_scanned', 'receipt_signed', 'dispute_raised']

const EVENT_LABELS: Record<ProofEvent, string> = {
  pickup_scanned: 'Mark picked up',
  transit_started: 'Start transit',
  delivery_scanned: 'Record delivery',
  receipt_signed: 'Confirm receipt',
  dispute_raised: 'Raise dispute',
}

const EVENT_HISTORY_LABELS: Record<string, string> = {
  created: 'Consignment note created',
  pickup_scanned: 'Picked up',
  transit_started: 'Transit started',
  delivery_scanned: 'Delivered',
  receipt_signed: 'Receipt confirmed',
  dispute_raised: 'Dispute raised',
}

function nextEvents(status: ProofState): ProofEvent[] {
  return EVENT_ORDER.filter((e) => nextProofState(status, e).ok)
}

function StatusChip({ status }: { status: ProofState }) {
  const { label, tone } = STATUS_STYLE[status]
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${tone}`}>{label}</span>
  )
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

/** "Client · Pickup → Drop" for one order; missing parts are named, never guessed. */
function routeText(route: OrderRoute | undefined): string {
  const client = route?.clientName ?? 'Client unknown'
  const pickup = route && route.pickupLabels.length > 0 ? route.pickupLabels.join(', ') : 'pickup not set'
  const drop = route && route.dropLabels.length > 0 ? route.dropLabels.join(', ') : 'drop not set'
  return `${client} · ${pickup} → ${drop}`
}

export default function AgencyConsignmentsPage() {
  useEffect(() => {
    document.title = 'Consignments - TruckOpti'
  }, [])

  const [orders, setOrders] = useState<OrderRow[]>([])
  const [consignments, setConsignments] = useState<ConsignmentRow[]>([])
  const [routeByOrder, setRouteByOrder] = useState<Map<string, OrderRoute>>(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const gate = useBillingGate()
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)

  // Consignee and WhatsApp (#70 follow-up). Edit: dispatcher or fleet manager. Read: those two plus finance.
  const access = useAgencyAccess()
  const canManageConsignee = access.hasScope(['dispatcher', 'fleet_manager'])
  const canReadConsignee = access.hasScope(['dispatcher', 'fleet_manager', 'finance'])
  // Freight terms and COD (#70): the staff who handle the money may record a collection once delivered.
  const canRecordCollection = access.hasScope(['dispatcher', 'fleet_manager', 'finance'])
  // Delivery photos (#70, 20261208040000): the same three scopes may add and view them (viewers never).
  const canUsePodPhotos = access.hasScope(['dispatcher', 'fleet_manager', 'finance'])
  const [consents, setConsents] = useState<MessagingConsentRow[]>([])
  const [consigneeDrafts, setConsigneeDrafts] = useState<Record<string, { name: string; phone: string }>>({})
  const setConsigneeDraft = (orderId: string, field: 'name' | 'phone', value: string) =>
    setConsigneeDrafts((d) => ({ ...d, [orderId]: { name: d[orderId]?.name ?? '', phone: d[orderId]?.phone ?? '', [field]: value } }))
  // A consignee that could not be saved after its GR was created. The order row stays, with the typed
  // values, until the consignee is saved (or both fields are cleared), so Save can be pressed again.
  const [consigneeRetry, setConsigneeRetry] = useState<Record<string, { consignmentId: string; grNumber: string; version: number }>>({})
  const loadConsents = useCallback(async () => {
    if (!canReadConsignee) return
    try {
      setConsents(await messagingConsentApi.listConsents())
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] consent load failed:', e)
    }
  }, [canReadConsignee])
  useEffect(() => {
    void loadConsents()
  }, [loadConsents])

  // One idempotency key per intent (create for an order, one event at one
  // version). A failed request is retried with the same key; a completed one
  // (success or typed refusal) starts a new intent next time.
  const keys = useRef<Map<string, string>>(new Map())
  const keyFor = (intent: string) => {
    let key = keys.current.get(intent)
    if (!key) {
      key = crypto.randomUUID()
      keys.current.set(intent, key)
    }
    return key
  }

  const [busy, setBusy] = useState<string | null>(null)
  const [formMessage, setFormMessage] = useState<{ id: string; text: string } | null>(null)

  const [openHistory, setOpenHistory] = useState<string | null>(null)
  const [events, setEvents] = useState<ConsignmentEventRow[]>([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [eventsError, setEventsError] = useState<string | null>(null)

  const [disputeFor, setDisputeFor] = useState<string | null>(null)
  const [disputeNote, setDisputeNote] = useState('')
  // Focus: opening the dispute step moves focus into its note; closing it returns focus to the
  // "Raise dispute" button that opened it (the button stays mounted in the same row).
  const lastDisputeFor = useRef<string | null>(null)
  useEffect(() => {
    if (disputeFor) {
      document.getElementById(`dispute-note-${disputeFor}`)?.focus()
    } else if (lastDisputeFor.current) {
      document.getElementById(`dispute-trigger-${lastDisputeFor.current}`)?.focus()
    }
    lastDisputeFor.current = disputeFor
  }, [disputeFor])

  const [deliveryFor, setDeliveryFor] = useState<string | null>(null)
  const [proofBusy, setProofBusy] = useState<string | null>(null)
  const [proofMessage, setProofMessage] = useState<{ id: string; text: string } | null>(null)

  // Printable GR / LR (OPS-11): owner, dispatcher or fleet manager. The QR image needs the dispatcher-only
  // QR token; without it the GR is still printed, and the page says so.
  const [grBusy, setGrBusy] = useState<string | null>(null)
  const [grMessage, setGrMessage] = useState<{ id: string; text: string; kind: 'error' | 'info' } | null>(null)

  const [qr, setQr] = useState<{ id: string; payload: string } | null>(null)
  const [qrBusy, setQrBusy] = useState<string | null>(null)
  const [qrMessage, setQrMessage] = useState<{ id: string; text: string } | null>(null)
  // Public tracking link (#70): fetched on demand, copied, and shown so it can be copied by hand.
  const [trackingLink, setTrackingLink] = useState<{ id: string; url: string } | null>(null)
  const [linkBusy, setLinkBusy] = useState<string | null>(null)
  const [linkMessage, setLinkMessage] = useState<{ id: string; text: string } | null>(null)

  // Goods invoices (#70) load apart from the rest: if they cannot be read the page still works.
  // undefined = loading, null = could not be read.
  const [goods, setGoods] = useState<GoodsInvoicesByConsignment | null | undefined>(undefined)

  const fetchGoods = useCallback(async () => {
    try {
      setGoods(await agencyConsignmentsApi.listGoodsInvoices())
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] invoices load failed:', e)
      setGoods(null)
    }
  }, [])

  const fetchAll = useCallback(async () => {
    void fetchGoods()
    try {
      setError(null)
      const [o, c, r] = await Promise.all([
        agencyConsignmentsApi.listOrders(),
        agencyConsignmentsApi.listConsignments(),
        agencyConsignmentsApi.listOrderRoutes(),
      ])
      setOrders(o)
      setConsignments(c)
      setRouteByOrder(new Map(r.map((route) => [route.orderId, route])))
      setDenied(false)
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] load failed:', e)
      const message = toUserFacingErrorMessage(e, 'Failed to load consignments')
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(message)
    } finally {
      setLoading(false)
    }
  }, [fetchGoods])

  const fetchEvents = useCallback(async (consignmentId: string) => {
    setEventsLoading(true)
    setEventsError(null)
    try {
      setEvents(await agencyConsignmentsApi.listEvents(consignmentId))
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] history load failed:', e)
      setEventsError(toUserFacingErrorMessage(e, 'Failed to load delivery history'))
    } finally {
      setEventsLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  const orderById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders])
  const [grSearch, setGrSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<ProofState | ''>('')
  const visibleConsignments = useMemo(() => {
    const q = grSearch.trim().toLowerCase()
    return consignments.filter((c) => {
      if (statusFilter && c.status !== statusFilter) return false
      if (!q) return true
      const orderRef = orderById.get(c.order_id)?.client_order_ref ?? ''
      return c.gr_number.toLowerCase().includes(q) || orderRef.toLowerCase().includes(q)
    })
  }, [consignments, orderById, grSearch, statusFilter])
  const orderless = useMemo(() => {
    const withGr = new Set(consignments.map((c) => c.order_id))
    return orders.filter((o) => ((o.status === 'draft' || o.status === 'planned') && !withGr.has(o.id)) || o.id in consigneeRetry)
  }, [orders, consignments, consigneeRetry])

  const forgetConsignee = (orderId: string) => {
    const without = <T,>(d: Record<string, T>) => {
      const next = { ...d }
      delete next[orderId]
      return next
    }
    setConsigneeDrafts(without)
    setConsigneeRetry(without)
  }

  /** Saves the consignee of a GR that already exists. On failure the typed values stay and the row offers Save again. */
  const saveConsignee = async (
    order: OrderRow,
    target: { consignmentId: string; grNumber: string; version: number },
    consignee: { name: string | null; phone: string | null },
  ): Promise<boolean> => {
    let failure: string
    try {
      const saved = await setConsignee({
        consignmentId: target.consignmentId,
        name: consignee.name,
        phone: consignee.phone,
        expectedVersion: target.version,
      })
      if (saved.ok) {
        forgetConsignee(order.id)
        return true
      }
      failure = saved.message
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] consignee save failed:', e)
      failure = toUserFacingErrorMessage(e, 'Failed to save the consignee')
    }
    const text = `Consignment note ${target.grNumber} is saved, but the consignee was not: ${failure}`
    setConsigneeRetry((r) => ({ ...r, [order.id]: target }))
    setFormMessage({ id: order.id, text: `${text} Your entries are kept. Press Save consignee to try again.` })
    toast.error(text)
    return false
  }

  const handleCreate = async (order: OrderRow) => {
    const intent = `create:${order.id}`
    // The optional consignee is checked before anything is sent; a bad phone stops the create.
    const draft = consigneeDrafts[order.id] ?? { name: '', phone: '' }
    const consignee = checkConsigneeDraft(draft)
    if (!consignee.ok) {
      setFormMessage({ id: order.id, text: consignee.message })
      return
    }
    const retry = consigneeRetry[order.id]
    if (retry) {
      // The GR exists already: only the consignee is saved again, at the consignment's current version.
      setFormMessage(null)
      if (!consignee.name && !consignee.phone) {
        forgetConsignee(order.id)
        return
      }
      setBusy(intent)
      try {
        const version = consignments.find((c) => c.id === retry.consignmentId)?.version ?? retry.version
        if (await saveConsignee(order, { ...retry, version }, consignee)) toast.success('Consignee saved')
        await fetchAll()
      } finally {
        setBusy(null)
      }
      return
    }
    setBusy(intent)
    setFormMessage(null)
    setLimitInfo(null)
    try {
      const result = await agencyConsignmentsApi.createConsignment(order.id, keyFor(intent))
      keys.current.delete(intent)
      if (result.ok && (consignee.name || consignee.phone)) {
        // The consignment exists now; save the consignee at its first version. A refusal here does not undo the GR.
        await saveConsignee(order, { consignmentId: result.consignmentId, grNumber: result.grNumber, version: result.version }, consignee)
      }
      if (result.ok) toast.success(result.replay ? `Consignment note ${result.grNumber} was already created` : `Consignment note ${result.grNumber} created`)
      else {
        setFormMessage({ id: order.id, text: result.message })
        toast.error(result.message)
      }
      await fetchAll()
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] create failed:', e)
      const limit = subscriptionInfoFromError(e)
      if (limit) {
        setLimitInfo(limit)
        return
      }
      const message = toUserFacingErrorMessage(e, 'Failed to create consignment note')
      setFormMessage({ id: order.id, text: message })
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const handleEvent = async (c: ConsignmentRow, event: ProofEvent, note?: string) => {
    const intent = `event:${c.id}:${event}:${c.version}`
    setBusy(intent)
    setFormMessage(null)
    try {
      const result = await agencyConsignmentsApi.recordEvent({
        consignmentId: c.id,
        event,
        expectedVersion: c.version,
        idempotencyKey: keyFor(intent),
        note: note && note.trim() ? note.trim() : null,
      })
      keys.current.delete(intent)
      if (result.ok) {
        toast.success('Delivery updated')
        setDisputeFor(null)
        setDisputeNote('')
      } else {
        setFormMessage({ id: c.id, text: result.message })
        toast.error(result.message)
      }
      await fetchAll()
      if (openHistory === c.id) await fetchEvents(c.id)
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] event failed:', e)
      const message = toUserFacingErrorMessage(e, 'Failed to update the delivery')
      setFormMessage({ id: c.id, text: message })
      toast.error(message)
    } finally {
      setBusy(null)
    }
  }

  const toggleHistory = (id: string) => {
    if (openHistory === id) {
      setOpenHistory(null)
      return
    }
    setOpenHistory(id)
    setEvents([])
    fetchEvents(id)
  }

  const handleDeliveryRecorded = async (c: ConsignmentRow) => {
    setDeliveryFor(null)
    await fetchAll()
    if (openHistory === c.id) await fetchEvents(c.id)
    document.getElementById(`delivery-trigger-${c.id}`)?.focus()
  }

  const handleProof = async (c: ConsignmentRow) => {
    setProofBusy(c.id)
    setProofMessage(null)
    try {
      const result = await agencyConsignmentsApi.getDeliveryProof(c.id)
      if (result.ok) await downloadProofPdf(result.proof)
      else setProofMessage({ id: c.id, text: result.message })
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] proof of delivery failed:', e)
      setProofMessage({ id: c.id, text: toUserFacingErrorMessage(e, 'Failed to load the proof of delivery') })
    } finally {
      setProofBusy(null)
    }
  }

  const handlePrintGr = async (c: ConsignmentRow) => {
    setGrBusy(c.id)
    setGrMessage(null)
    try {
      const result = await agencyConsignmentsApi.getGrPrint(c.id)
      if (!result.ok) {
        setGrMessage({ id: c.id, text: result.message, kind: 'error' })
        return
      }
      let payload: string | null = null
      try {
        const token = await agencyConsignmentsApi.getQrToken(c.id)
        if (token.ok) payload = buildQrPayload({ grNumber: c.gr_number, consignmentId: c.id, token: token.token })
      } catch (e) {
        logger.error('[AgencyConsignmentsPage] GR QR token failed:', e)
      }
      await downloadGrPdf(result.print, payload)
      if (!payload) setGrMessage({ id: c.id, text: 'GR printed without the QR code. Only a dispatcher can add it.', kind: 'info' })
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] print GR failed:', e)
      setGrMessage({ id: c.id, text: toUserFacingErrorMessage(e, 'Failed to print the GR'), kind: 'error' })
    } finally {
      setGrBusy(null)
    }
  }

  const handleQr = async (c: ConsignmentRow) => {
    setQrBusy(c.id)
    setQrMessage(null)
    try {
      const result = await agencyConsignmentsApi.getQrToken(c.id)
      if (result.ok) setQr({ id: c.id, payload: buildQrPayload({ grNumber: c.gr_number, consignmentId: c.id, token: result.token }) })
      else setQrMessage({ id: c.id, text: result.message })
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] qr failed:', e)
      setQrMessage({ id: c.id, text: toUserFacingErrorMessage(e, 'Failed to load the QR code') })
    } finally {
      setQrBusy(null)
    }
  }

  const handleTrackingLink = async (c: ConsignmentRow) => {
    setLinkBusy(c.id)
    setLinkMessage(null)
    try {
      const result = await agencyConsignmentsApi.getTrackingLinkToken(c.id)
      if (!result.ok) {
        setLinkMessage({ id: c.id, text: result.message })
        return
      }
      const url = trackingLinkUrl(result.token)
      setTrackingLink({ id: c.id, url })
      try {
        await navigator.clipboard.writeText(url)
        toast.success('Tracking link copied')
      } catch (e) {
        logger.error('[AgencyConsignmentsPage] tracking link copy failed:', e)
      }
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] tracking link failed:', e)
      setLinkMessage({ id: c.id, text: toUserFacingErrorMessage(e, 'Failed to load the tracking link') })
    } finally {
      setLinkBusy(null)
    }
  }

  const handleCopy = async (payload: string) => {
    try {
      await navigator.clipboard.writeText(payload)
      toast.success('QR payload copied')
    } catch (e) {
      logger.error('[AgencyConsignmentsPage] copy failed:', e)
      toast.error('Could not copy. Select the text and copy it by hand.')
    }
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="consignments-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading consignments…</span>
      </div>
    )
  }

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="consignments-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto text-amber-700" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">You do not have access to consignments</h1>
          <p className="mt-1 text-sm text-slate-700">Ask the agency owner for dispatcher access.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Consignments</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Create a GR for an order, then record each step of the delivery until the receipt is confirmed.
        </p>
      </div>

      {/* #138: on-road LRs whose e-way bill has expired or expires within 12 hours. */}
      {goods && <EwayExpiryAlertsView alerts={ewayExpiryAlerts(consignments, goods.invoices)} />}

      {limitInfo && <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{error}</span>
          <button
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

      <section aria-labelledby="gr-orders" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3" data-testid="consignments-orders">
        <h2 id="gr-orders" className="text-base font-bold text-slate-900">Orders waiting for a consignment note</h2>
        {orderless.length === 0 ? (
          <p data-testid="consignments-no-orders" className="text-sm text-slate-700">
            No draft or planned orders are waiting. Import orders first, or all of them already have a GR.
          </p>
        ) : (
          <ul aria-labelledby="gr-orders" className="divide-y divide-slate-100">
            {orderless.map((o) => {
              const intent = `create:${o.id}`
              return (
                <li key={o.id} data-testid={`consignments-order-${o.id}`} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 break-words">{o.client_order_ref}</p>
                    <p className="text-xs text-slate-600">
                      {o.status === 'draft' ? 'Draft' : 'Planned'} · {new Date(o.created_at).toLocaleDateString()}
                    </p>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`create-consignee-name-${o.id}`} className="block text-xs font-medium text-slate-800">
                          Consignee name (optional)
                        </label>
                        <input
                          id={`create-consignee-name-${o.id}`}
                          type="text"
                          maxLength={120}
                          value={consigneeDrafts[o.id]?.name ?? ''}
                          onChange={(e) => setConsigneeDraft(o.id, 'name', e.target.value)}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label htmlFor={`create-consignee-phone-${o.id}`} className="block text-xs font-medium text-slate-800">
                          WhatsApp number (optional)
                        </label>
                        <input
                          id={`create-consignee-phone-${o.id}`}
                          type="tel"
                          inputMode="tel"
                          autoComplete="off"
                          placeholder="e.g. 98200 11122"
                          value={consigneeDrafts[o.id]?.phone ?? ''}
                          onChange={(e) => setConsigneeDraft(o.id, 'phone', e.target.value)}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    {formMessage?.id === o.id && (
                      <p role="alert" className="mt-1 text-sm text-red-800">{formMessage.text}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCreate(o)}
                    disabled={busy !== null || !gate.canWrite}
                    title={gate.writeTitle}
                    aria-label={`${o.id in consigneeRetry ? 'Save consignee' : 'Create consignment note'} for ${o.client_order_ref}`}
                    className={`flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto ${FOCUS_RING}`}
                  >
                    <FilePlus2 size={16} aria-hidden="true" />
                    {o.id in consigneeRetry ? (busy === intent ? 'Saving…' : 'Save consignee') : busy === intent ? 'Creating…' : 'Create consignment note'}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="gr-list" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3" data-testid="consignments-list">
        <h2 id="gr-list" className="text-base font-bold text-slate-900">Consignments</h2>
        {consignments.length === 0 ? (
          <p data-testid="consignments-empty" className="text-sm text-slate-700">No GR has been created yet.</p>
        ) : (
          <>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label htmlFor="gr-search" className="block text-xs font-medium text-slate-700">Search by consignment note or order reference</label>
                <input
                  id="gr-search"
                  type="search"
                  value={grSearch}
                  onChange={(e) => setGrSearch(e.target.value)}
                  className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                />
              </div>
              <div>
                <label htmlFor="gr-status-filter" className="block text-xs font-medium text-slate-700">Status</label>
                <select
                  id="gr-status-filter"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as ProofState | '')}
                  className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 sm:w-auto ${FOCUS_RING}`}
                >
                  <option value="">All statuses</option>
                  {(Object.keys(STATUS_STYLE) as ProofState[]).map((s) => (
                    <option key={s} value={s}>{STATUS_STYLE[s].label}</option>
                  ))}
                </select>
              </div>
            </div>
            {visibleConsignments.length === 0 && (
              <p data-testid="consignments-no-match" className="text-sm text-slate-700">No GRs match these filters.</p>
            )}
          <ul aria-labelledby="gr-list" className="space-y-3">
            {visibleConsignments.map((c) => {
              const order = orderById.get(c.order_id)
              const available = nextEvents(c.status)
              const showQr = qr?.id === c.id
              return (
                <li key={c.id} data-testid={`consignment-${c.id}`} className="rounded-xl border border-slate-200 p-3 space-y-3">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 break-all">{c.gr_number}</p>
                      <p className="text-sm text-slate-800 break-words" data-testid={`consignment-route-${c.id}`}>
                        {routeText(routeByOrder.get(c.order_id))}
                      </p>
                      <p className="text-xs text-slate-600 break-words">
                        Order{' '}
                        {order ? (
                          <Link
                            to="/agency/orders/import"
                            data-testid={`consignment-order-link-${c.id}`}
                            className={`font-semibold text-indigo-700 underline rounded ${FOCUS_RING}`}
                          >
                            {order.client_order_ref}
                          </Link>
                        ) : (
                          'unknown'
                        )}{' '}
                        · updated {formatWhen(c.updated_at)}
                      </p>
                    </div>
                    <StatusChip status={c.status} />
                  </div>

                  {available.length > 0 ? (
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap" role="group" aria-label={`Next steps for ${c.gr_number}`}>
                      {available.map((event) =>
                        event === 'dispute_raised' ? (
                          <button
                            key={event}
                            id={`dispute-trigger-${c.id}`}
                            type="button"
                            onClick={() => setDisputeFor(disputeFor === c.id ? null : c.id)}
                            disabled={busy !== null}
                            aria-expanded={disputeFor === c.id}
                            className={`min-h-[44px] rounded-xl border border-red-300 px-4 text-sm font-semibold text-red-800 disabled:opacity-60 ${FOCUS_RING}`}
                          >
                            {EVENT_LABELS[event]}
                          </button>
                        ) : event === 'delivery_scanned' ? (
                          <button
                            key={event}
                            id={`delivery-trigger-${c.id}`}
                            type="button"
                            onClick={() => setDeliveryFor(deliveryFor === c.id ? null : c.id)}
                            disabled={busy !== null}
                            aria-expanded={deliveryFor === c.id}
                            className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
                          >
                            {EVENT_LABELS[event]}
                          </button>
                        ) : (
                          <button
                            key={event}
                            type="button"
                            onClick={() => handleEvent(c, event)}
                            disabled={busy !== null}
                            className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
                          >
                            {busy === `event:${c.id}:${event}:${c.version}` ? 'Saving…' : EVENT_LABELS[event]}
                          </button>
                        )
                      )}
                    </div>
                  ) : (
                    <p className="flex items-center gap-1 text-sm text-slate-700">
                      <CheckCircle2 size={16} aria-hidden="true" />
                      {c.status === 'disputed' ? 'This delivery is disputed. No further steps are available here.' : 'Delivery complete. No further steps.'}
                    </p>
                  )}

                  {deliveryFor === c.id && available.includes('delivery_scanned') && (
                    <RecordDeliveryPanel
                      consignmentId={c.id}
                      grNumber={c.gr_number}
                      version={c.version}
                      onDone={() => handleDeliveryRecorded(c)}
                      onCancel={() => {
                        setDeliveryFor(null)
                        document.getElementById(`delivery-trigger-${c.id}`)?.focus()
                      }}
                    />
                  )}

                  {disputeFor === c.id && available.includes('dispute_raised') && (
                    <div role="alertdialog" aria-label={`Raise a dispute for ${c.gr_number}`} className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3">
                      <label htmlFor={`dispute-note-${c.id}`} className="block text-sm font-medium text-slate-900">
                        What is wrong? <span className="font-normal text-slate-700">(optional, up to 500 characters)</span>
                      </label>
                      <textarea
                        id={`dispute-note-${c.id}`}
                        value={disputeNote}
                        onChange={(e) => setDisputeNote(e.target.value)}
                        maxLength={500}
                        rows={3}
                        className={`w-full rounded-xl border border-slate-300 p-2 text-sm ${FOCUS_RING}`}
                      />
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          onClick={() => handleEvent(c, 'dispute_raised', disputeNote)}
                          disabled={busy !== null}
                          className={`min-h-[44px] rounded-xl bg-red-700 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
                        >
                          {busy === `event:${c.id}:dispute_raised:${c.version}` ? 'Saving…' : 'Confirm dispute'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDisputeFor(null)}
                          disabled={busy !== null}
                          className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
                        >
                          Keep as is
                        </button>
                      </div>
                    </div>
                  )}

                  {formMessage?.id === c.id && (
                    <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{formMessage.text}</p>
                  )}

                  <GoodsInvoicesPanel
                    consignmentId={c.id}
                    grNumber={c.gr_number}
                    status={c.status}
                    revision={goods === undefined ? undefined : goods === null ? null : (goods.revisions.get(c.id) ?? null)}
                    invoices={goods?.invoices.get(c.id) ?? []}
                    onChanged={fetchGoods}
                  />

                  <CartonsPanel consignmentId={c.id} grNumber={c.gr_number} />

                  <ConsigneePanel
                    consignmentId={c.id}
                    grNumber={c.gr_number}
                    status={c.status}
                    version={c.version}
                    pickupLabel={routeByOrder.get(c.order_id)?.pickupLabels[0] ?? null}
                    dropLabel={routeByOrder.get(c.order_id)?.dropLabels[0] ?? null}
                    canRead={canReadConsignee}
                    canManage={canManageConsignee}
                    consents={consents}
                    onConsentChanged={loadConsents}
                    onSaved={fetchAll}
                  />

                  <FreightTermsPanel
                    consignmentId={c.id}
                    grNumber={c.gr_number}
                    status={c.status}
                    version={c.version}
                    freightTerms={c.freight_terms}
                    codAmountPaise={c.cod_amount_paise}
                    canManage={canManageConsignee}
                    canRecord={canRecordCollection}
                    onSaved={fetchAll}
                  />

                  {canReadConsignee && (
                    <DetentionPanel
                      consignmentId={c.id}
                      grNumber={c.gr_number}
                      canManage={canManageConsignee}
                      onSaved={fetchAll}
                    />
                  )}

                  <PodPhotoPanel consignmentId={c.id} grNumber={c.gr_number} canUse={canUsePodPhotos} />

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => toggleHistory(c.id)}
                      aria-expanded={openHistory === c.id}
                      className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
                    >
                      {openHistory === c.id ? 'Hide history' : 'Show history'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQr(c)}
                      disabled={qrBusy !== null}
                      aria-label={`Show QR for ${c.gr_number}`}
                      className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                    >
                      <QrCode size={16} aria-hidden="true" />
                      {qrBusy === c.id ? 'Loading…' : 'Show QR'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTrackingLink(c)}
                      disabled={linkBusy !== null}
                      aria-label={`Copy tracking link for ${c.gr_number}`}
                      data-testid={`consignment-tracking-link-button-${c.id}`}
                      className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                    >
                      <Link2 size={16} aria-hidden="true" />
                      {linkBusy === c.id ? 'Loading…' : 'Copy tracking link'}
                    </button>
                    {canManageConsignee && (
                      <button
                        type="button"
                        onClick={() => handlePrintGr(c)}
                        disabled={grBusy !== null}
                        aria-label={`Print GR for ${c.gr_number}`}
                        data-testid={`consignment-gr-print-button-${c.id}`}
                        className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                      >
                        <Printer size={16} aria-hidden="true" />
                        {grBusy === c.id ? 'Preparing…' : 'Print GR (PDF)'}
                      </button>
                    )}
                    {(c.status === 'delivered' || c.status === 'receipt_confirmed' || c.status === 'disputed') && (
                      <button
                        type="button"
                        onClick={() => handleProof(c)}
                        disabled={proofBusy !== null}
                        aria-label={`Download proof of delivery for ${c.gr_number}`}
                        data-testid={`consignment-proof-button-${c.id}`}
                        className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                      >
                        <FileDown size={16} aria-hidden="true" />
                        {proofBusy === c.id ? 'Preparing…' : 'Proof of delivery (PDF)'}
                      </button>
                    )}
                  </div>

                  {grMessage?.id === c.id && (
                    grMessage.kind === 'error' ? (
                      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{grMessage.text}</p>
                    ) : (
                      <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{grMessage.text}</p>
                    )
                  )}

                  {proofMessage?.id === c.id && (
                    <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{proofMessage.text}</p>
                  )}

                  {linkMessage?.id === c.id && (
                    <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{linkMessage.text}</p>
                  )}

                  {trackingLink?.id === c.id && (
                    <div data-testid={`consignment-tracking-link-${c.id}`} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <label htmlFor={`tracking-link-${c.id}`} className="text-sm font-medium text-slate-900">
                        Tracking link to share with your client
                      </label>
                      <input
                        id={`tracking-link-${c.id}`}
                        readOnly
                        value={trackingLink.url}
                        onFocus={(e) => e.currentTarget.select()}
                        className="w-full rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-900"
                      />
                      <p className="text-xs text-slate-600">Anyone with this link sees the GR number, status and your company name. It shows no addresses, notes or amounts.</p>
                    </div>
                  )}

                  {qrMessage?.id === c.id && (
                    <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{qrMessage.text}</p>
                  )}

                  {showQr && qr && (
                    <div data-testid={`consignment-qr-${c.id}`} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <p className="text-sm font-medium text-slate-900">QR payload</p>
                      <pre className="whitespace-pre-wrap break-all rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-900">{qr.payload}</pre>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <button
                          type="button"
                          onClick={() => handleCopy(qr.payload)}
                          className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
                        >
                          <Copy size={16} aria-hidden="true" /> Copy payload
                        </button>
                        <button
                          type="button"
                          onClick={() => setQr(null)}
                          className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
                        >
                          Hide QR
                        </button>
                      </div>
                      <p className="text-xs text-slate-600">QR image: later</p>
                    </div>
                  )}

                  {openHistory === c.id && (
                    <div data-testid={`consignment-history-${c.id}`} className="rounded-xl border border-slate-200 p-3">
                      {eventsError && (
                        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-red-800">
                          <span>{eventsError}</span>
                          <button onClick={() => fetchEvents(c.id)} className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}>
                            Retry
                          </button>
                        </div>
                      )}
                      {eventsLoading ? (
                        <div role="status" aria-busy="true" className="py-2 text-center">
                          <RefreshCw className="mx-auto animate-spin text-indigo-600" size={20} aria-hidden="true" />
                          <span className="sr-only">Loading history…</span>
                        </div>
                      ) : events.length === 0 && !eventsError ? (
                        <p className="text-sm text-slate-700">No history yet.</p>
                      ) : (
                        <ol aria-label={`Events for ${c.gr_number}`} className="space-y-2">
                          {events.map((ev) => (
                            <li key={ev.id} className="text-sm">
                              <span className="font-medium text-slate-900">{EVENT_HISTORY_LABELS[ev.event] ?? ev.event}</span>
                              <span className="text-slate-600"> · {formatWhen(ev.created_at)}</span>
                              {ev.note && <p className="text-xs text-slate-700 break-words">Note: {ev.note}</p>}
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          </>
        )}
      </section>
    </div>
  )
}
