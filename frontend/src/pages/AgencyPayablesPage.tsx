import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MutableRefObject } from 'react'
import { HandCoins, RefreshCw, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import {
  PAYMENT_MODES,
  agencyPayablesApi,
  type AdvanceRow,
  type BillRow,
  type EmployedDriverName,
  type PaymentMode,
  type PaymentRow,
  type RecoveryRow,
  type VendorRow,
} from '../services/agencyPayablesApi'
import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { SubscriptionLimitPrompt } from '../components/billing/BillingGate'
import { ReverseEntryControl } from '../components/ledger/ReverseEntryControl'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import { formatPaise, rupeesToPaise } from '../lib/rupees'
import { PAYABLE_AGE_BUCKETS, driverAdvanceSummary, payablesReport, type PayableAgeBucket } from '../lib/reports/payablesReport'

// Issue #71: vendor (truck owner / hired vehicle) payables and driver advances, as a simple agency ledger.
// Finance staff and the owner read and write; the database re-validates every value. The page does not pay
// anyone or move money: it records what is owed and what was paid by the agency from its own account.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 ${FOCUS_RING}`
const PRIMARY_BUTTON = `min-h-[44px] w-full rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 sm:w-auto ${FOCUS_RING}`
const SECONDARY_BUTTON = `min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:text-slate-100 dark:hover:bg-slate-800 ${FOCUS_RING}`
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 space-y-3 dark:border-slate-700 dark:bg-slate-900'
const LABEL = 'block text-sm font-medium text-slate-700 dark:text-slate-200'

type Tab = 'bills' | 'payments' | 'advances'
const TABS: { id: Tab; label: string }[] = [
  { id: 'bills', label: 'Vendors and bills' },
  { id: 'payments', label: 'Payments' },
  { id: 'advances', label: 'Driver advances' },
]

const BUCKET_LABEL: Record<PayableAgeBucket, string> = {
  days0to30: '0 to 30 days',
  days31to60: '31 to 60 days',
  days61to90: '61 to 90 days',
  days90plus: 'Over 90 days',
}

const STATUS_LABEL: Record<BillRow['status'], string> = {
  open: 'Open',
  part_paid: 'Part paid',
  paid: 'Paid',
  cancelled: 'Cancelled',
}

const MODE_LABEL: Record<PaymentMode, string> = { cash: 'Cash', bank: 'Bank', upi: 'UPI' }

/** Today's calendar day in India (IST), as YYYY-MM-DD. */
function todayIst(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
}

/**
 * One idempotency key per intent. The same payload retried reuses the key (safe replay); a changed
 * payload gets a new key. A successful save clears the ref so the next entry starts fresh.
 */
function intentKey(ref: MutableRefObject<{ sig: string; key: string } | null>, sig: string): string {
  if (!ref.current || ref.current.sig !== sig) ref.current = { sig, key: crypto.randomUUID() }
  return ref.current.key
}

interface Data {
  vendors: VendorRow[]
  bills: BillRow[]
  payments: PaymentRow[]
  advances: AdvanceRow[]
  recoveries: RecoveryRow[]
  drivers: EmployedDriverName[]
}

const EMPTY_DATA: Data = { vendors: [], bills: [], payments: [], advances: [], recoveries: [], drivers: [] }

function RefusalLine({ refusal }: { refusal: string | null }) {
  if (!refusal) return null
  return (
    <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
      {refusal}
    </p>
  )
}

export default function AgencyPayablesPage() {
  useEffect(() => {
    document.title = 'Payables - TruckOpti'
  }, [])

  const access = useAgencyAccess()
  const allowed = access.canAct('/agency/payables')

  const [data, setData] = useState<Data>(EMPTY_DATA)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('bills')
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ bills: null, payments: null, advances: null })
  const asOf = useMemo(() => todayIst(), [])

  // Vendor form
  const [editingVendor, setEditingVendor] = useState<VendorRow | null>(null)
  const [vName, setVName] = useState('')
  const [vPhone, setVPhone] = useState('')
  const [vNotes, setVNotes] = useState('')
  const [savingVendor, setSavingVendor] = useState(false)
  const [vendorRefusal, setVendorRefusal] = useState<string | null>(null)

  // Bill form
  const [bVendor, setBVendor] = useState('')
  const [bNo, setBNo] = useState('')
  const [bDate, setBDate] = useState(todayIst)
  const [bAmount, setBAmount] = useState('')
  const [bNotes, setBNotes] = useState('')
  const [savingBill, setSavingBill] = useState(false)
  const [billRefusal, setBillRefusal] = useState<string | null>(null)
  const billKey = useRef<{ sig: string; key: string } | null>(null)
  const [confirmCancelBill, setConfirmCancelBill] = useState<string | null>(null)

  // Payment form
  const [pBill, setPBill] = useState('')
  const [pAmount, setPAmount] = useState('')
  const [pDate, setPDate] = useState(todayIst)
  const [pMode, setPMode] = useState<PaymentMode>('bank')
  const [pRef, setPRef] = useState('')
  const [savingPayment, setSavingPayment] = useState(false)
  const [paymentRefusal, setPaymentRefusal] = useState<string | null>(null)
  const paymentKey = useRef<{ sig: string; key: string } | null>(null)

  // Advance form
  const [aDriver, setADriver] = useState('')
  const [aAmount, setAAmount] = useState('')
  const [aDate, setADate] = useState(todayIst)
  const [aReason, setAReason] = useState('')
  const [savingAdvance, setSavingAdvance] = useState(false)
  const [advanceRefusal, setAdvanceRefusal] = useState<string | null>(null)
  const advanceKey = useRef<{ sig: string; key: string } | null>(null)

  // Recovery form
  const [rAdvance, setRAdvance] = useState('')
  const [rAmount, setRAmount] = useState('')
  const [rDate, setRDate] = useState(todayIst)
  const [rNote, setRNote] = useState('')
  const [savingRecovery, setSavingRecovery] = useState(false)
  const [recoveryRefusal, setRecoveryRefusal] = useState<string | null>(null)
  const recoveryKey = useRef<{ sig: string; key: string } | null>(null)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  // Set when the database refuses a write under the subscription guard (SB002): shows the plain prompt.
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)

  /** A subscription refusal shows the prompt (returns null); anything else returns the plain message. */
  const commandFailed = (e: unknown, fallback: string): string | null => {
    const limit = subscriptionInfoFromError(e)
    if (limit) {
      setLimitInfo(limit)
      return null
    }
    return toUserFacingErrorMessage(e, fallback)
  }

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [vendors, bills, payments, advances, recoveries, drivers] = await Promise.all([
        agencyPayablesApi.listVendors(),
        agencyPayablesApi.listBills(),
        agencyPayablesApi.listPayments(),
        agencyPayablesApi.listAdvances(),
        agencyPayablesApi.listRecoveries(),
        agencyPayablesApi.listEmployedDrivers(),
      ])
      setData({ vendors, bills, payments, advances, recoveries, drivers })
    } catch (e) {
      logger.error('[AgencyPayablesPage] load failed:', e)
      setLoadError(toUserFacingErrorMessage(e, 'Failed to load payables. Try again.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (allowed) void load()
    else setLoading(false)
  }, [allowed, load])

  const vendorName = useMemo(() => new Map(data.vendors.map((v) => [v.id, v.name])), [data.vendors])
  const billById = useMemo(() => new Map(data.bills.map((b) => [b.id, b])), [data.bills])
  const driverName = useMemo(() => new Map(data.drivers.map((d) => [d.driverId, d.fullName])), [data.drivers])
  const report = useMemo(() => payablesReport({ asOf, bills: data.bills, vendors: data.vendors }), [asOf, data.bills, data.vendors])
  const advanceTotals = useMemo(() => driverAdvanceSummary(data.advances), [data.advances])
  const payableBills = useMemo(() => data.bills.filter((b) => b.status === 'open' || b.status === 'part_paid'), [data.bills])
  const openAdvances = useMemo(() => data.advances.filter((a) => a.status === 'open'), [data.advances])
  // MONEY-4: a reversed entry and its reversal row cancel out. Only payments that still count block a bill cancel.
  const reversedPaymentIds = useMemo(
    () => new Set(data.payments.flatMap((p) => (p.reverses_payment_id ? [p.reverses_payment_id] : []))),
    [data.payments]
  )
  const reversedRecoveryIds = useMemo(
    () => new Set(data.recoveries.flatMap((r) => (r.reverses_recovery_id ? [r.reverses_recovery_id] : []))),
    [data.recoveries]
  )
  const advanceById = useMemo(() => new Map(data.advances.map((a) => [a.id, a])), [data.advances])
  const paymentsByBill = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of data.payments) {
      if (p.reverses_payment_id || reversedPaymentIds.has(p.id)) continue
      m.set(p.bill_id, (m.get(p.bill_id) ?? 0) + 1)
    }
    return m
  }, [data.payments, reversedPaymentIds])

  const resetVendorForm = () => {
    setEditingVendor(null)
    setVName('')
    setVPhone('')
    setVNotes('')
    setVendorRefusal(null)
  }

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') next = (index + TABS.length - 1) % TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TABS.length - 1
    if (next === null) return
    event.preventDefault()
    setTab(TABS[next].id)
    tabRefs.current[TABS[next].id]?.focus()
  }

  // ---- writes -------------------------------------------------------------------------------

  const submitVendor = async () => {
    setSavingVendor(true)
    setVendorRefusal(null)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.saveVendor({
        vendorId: editingVendor?.id ?? null,
        name: vName,
        phone: vPhone,
        notes: vNotes,
        expectedVersion: editingVendor ? editingVendor.version : null,
      })
      if (!result.ok) {
        setVendorRefusal(result.message)
        return
      }
      toast.success(editingVendor ? 'Vendor updated' : 'Vendor added')
      resetVendorForm()
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] vendor save failed:', e)
      setVendorRefusal(commandFailed(e, 'Failed to save vendor'))
    } finally {
      setSavingVendor(false)
    }
  }

  const submitBill = async () => {
    const amountPaise = rupeesToPaise(bAmount)
    if (!bVendor) return setBillRefusal('Choose the vendor for this bill.')
    if (bNo.trim() === '') return setBillRefusal('Enter the bill number.')
    if (amountPaise === null || amountPaise <= 0) return setBillRefusal('Enter an amount above zero.')
    const sig = JSON.stringify([bVendor, bNo, bDate, amountPaise, bNotes])
    setSavingBill(true)
    setBillRefusal(null)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.createBill({
        vendorId: bVendor,
        jobId: null,
        billNo: bNo,
        billDate: bDate,
        amountPaise,
        notes: bNotes,
        idempotencyKey: intentKey(billKey, sig),
      })
      if (!result.ok) {
        setBillRefusal(result.message)
        return
      }
      billKey.current = null
      toast.success('Bill saved')
      setBNo('')
      setBAmount('')
      setBNotes('')
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] bill save failed:', e)
      setBillRefusal(commandFailed(e, 'Failed to save bill'))
    } finally {
      setSavingBill(false)
    }
  }

  const cancelBill = async (billId: string) => {
    setBusyAction(`cancel-bill-${billId}`)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.cancelBill(billId)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success('Bill cancelled')
      setConfirmCancelBill(null)
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] bill cancel failed:', e)
      const message = commandFailed(e, 'Failed to cancel bill')
      if (message) toast.error(message)
    } finally {
      setBusyAction(null)
    }
  }

  const submitPayment = async () => {
    const amountPaise = rupeesToPaise(pAmount)
    if (!pBill) return setPaymentRefusal('Choose the bill this payment is for.')
    if (amountPaise === null || amountPaise <= 0) return setPaymentRefusal('Enter an amount above zero.')
    const sig = JSON.stringify([pBill, amountPaise, pDate, pMode, pRef])
    setSavingPayment(true)
    setPaymentRefusal(null)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.recordPayment({
        billId: pBill,
        amountPaise,
        paidOn: pDate,
        mode: pMode,
        reference: pRef,
        idempotencyKey: intentKey(paymentKey, sig),
      })
      if (!result.ok) {
        setPaymentRefusal(result.message)
        return
      }
      paymentKey.current = null
      toast.success(result.billStatus === 'paid' ? 'Payment recorded. Bill fully paid.' : 'Payment recorded')
      setPAmount('')
      setPRef('')
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] payment failed:', e)
      setPaymentRefusal(commandFailed(e, 'Failed to record payment'))
    } finally {
      setSavingPayment(false)
    }
  }

  const submitAdvance = async () => {
    const amountPaise = rupeesToPaise(aAmount)
    if (!aDriver) return setAdvanceRefusal('Choose the driver.')
    if (amountPaise === null || amountPaise <= 0) return setAdvanceRefusal('Enter an amount above zero.')
    const sig = JSON.stringify([aDriver, amountPaise, aDate, aReason])
    setSavingAdvance(true)
    setAdvanceRefusal(null)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.giveAdvance({
        driverId: aDriver,
        amountPaise,
        givenOn: aDate,
        reason: aReason,
        idempotencyKey: intentKey(advanceKey, sig),
      })
      if (!result.ok) {
        setAdvanceRefusal(result.message)
        return
      }
      advanceKey.current = null
      toast.success('Advance recorded')
      setAAmount('')
      setAReason('')
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] advance failed:', e)
      setAdvanceRefusal(commandFailed(e, 'Failed to record advance'))
    } finally {
      setSavingAdvance(false)
    }
  }

  const submitRecovery = async () => {
    const amountPaise = rupeesToPaise(rAmount)
    if (!rAdvance) return setRecoveryRefusal('Choose the advance being recovered.')
    if (amountPaise === null || amountPaise <= 0) return setRecoveryRefusal('Enter an amount above zero.')
    const sig = JSON.stringify([rAdvance, amountPaise, rDate, rNote])
    setSavingRecovery(true)
    setRecoveryRefusal(null)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.recoverAdvance({
        advanceId: rAdvance,
        amountPaise,
        recoveredOn: rDate,
        note: rNote,
        idempotencyKey: intentKey(recoveryKey, sig),
      })
      if (!result.ok) {
        setRecoveryRefusal(result.message)
        return
      }
      recoveryKey.current = null
      toast.success(result.advanceStatus === 'recovered' ? 'Advance fully recovered' : 'Recovery recorded')
      setRAmount('')
      setRNote('')
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] recovery failed:', e)
      setRecoveryRefusal(commandFailed(e, 'Failed to record recovery'))
    } finally {
      setSavingRecovery(false)
    }
  }

  const cancelAdvance = async (advanceId: string) => {
    setBusyAction(`cancel-advance-${advanceId}`)
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.cancelAdvance(advanceId)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success('Advance cancelled')
      await load()
    } catch (e) {
      logger.error('[AgencyPayablesPage] advance cancel failed:', e)
      const message = commandFailed(e, 'Failed to cancel advance')
      if (message) toast.error(message)
    } finally {
      setBusyAction(null)
    }
  }

  // MONEY-4: reverse a wrongly recorded payment or recovery. Null means done (or the subscription prompt is shown);
  // a string is the plain refusal to show next to the entry.
  const reversePayment = async (paymentId: string, reason: string, idempotencyKey: string): Promise<string | null> => {
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.reversePayment({ paymentId, reason, idempotencyKey })
      if (!result.ok) return result.message
      toast.success(result.replay ? 'Payment already reversed' : 'Payment reversed')
      await load()
      return null
    } catch (e) {
      logger.error('[AgencyPayablesPage] payment reversal failed:', e)
      return commandFailed(e, 'Failed to reverse payment')
    }
  }

  const reverseRecovery = async (recoveryId: string, reason: string, idempotencyKey: string): Promise<string | null> => {
    setLimitInfo(null)
    try {
      const result = await agencyPayablesApi.reverseRecovery({ recoveryId, reason, idempotencyKey })
      if (!result.ok) return result.message
      toast.success(result.replay ? 'Recovery already reversed' : 'Recovery reversed')
      await load()
      return null
    } catch (e) {
      logger.error('[AgencyPayablesPage] recovery reversal failed:', e)
      return commandFailed(e, 'Failed to reverse recovery')
    }
  }

  // ---- render -------------------------------------------------------------------------------

  if (!allowed) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="payables-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center dark:border-amber-800 dark:bg-amber-950/40">
          <ShieldAlert className="mx-auto text-amber-700 dark:text-amber-300" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900 dark:text-slate-100">You do not have access to payables</h1>
          <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">Payables are for finance staff and the agency owner. {access.deniedTitle}</p>
        </div>
      </div>
    )
  }

  if (loading && data === EMPTY_DATA) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="payables-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading payables…</span>
      </div>
    )
  }

  if (loadError && data === EMPTY_DATA) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="payables-error">
        <div className={CARD}>
          <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">Payables could not load</h1>
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">{loadError}</p>
          <button type="button" onClick={() => void load()} className={SECONDARY_BUTTON}>
            Try again
          </button>
        </div>
      </div>
    )
  }

  const nothingYet = data.vendors.length === 0 && data.bills.length === 0 && data.advances.length === 0

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <header className="flex items-start gap-3">
        <HandCoins className="mt-1 text-indigo-600 dark:text-indigo-300" size={24} aria-hidden="true" />
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Payables and driver advances</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            A simple ledger: what you owe vendors and the advances you have given drivers. TruckOpti does not pay anyone or move money.
            Record here what your agency paid from its own account.
          </p>
        </div>
      </header>

      {limitInfo && <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />}

      {loadError && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200" role="alert">
          Some figures may be out of date. {loadError}{' '}
          <button type="button" onClick={() => void load()} className="font-semibold underline">
            Refresh
          </button>
        </div>
      )}

      <section aria-labelledby="payables-summary" className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className={CARD}>
          <h2 id="payables-summary" className="text-sm font-semibold text-slate-700 dark:text-slate-200">Owed to vendors</h2>
          <p className="text-2xl font-bold text-slate-900 dark:text-slate-100" data-testid="payables-total">
            {formatPaise(report.totals.outstandingPaise)}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400">{report.totals.openBills} open bill(s) as of {asOf}</p>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            {PAYABLE_AGE_BUCKETS.map((b) => (
              <div key={b} className="rounded-xl bg-slate-50 p-2 dark:bg-slate-800">
                <dt className="text-xs text-slate-600 dark:text-slate-400">{BUCKET_LABEL[b]}</dt>
                <dd className="font-semibold text-slate-900 dark:text-slate-100">{formatPaise(report.totals.buckets[b])}</dd>
              </div>
            ))}
          </dl>
          {report.skippedBills > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-300">{report.skippedBills} bill(s) could not be aged and are left out.</p>
          )}
        </div>
        <div className={CARD}>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Driver advances outstanding</h2>
          <p className="text-2xl font-bold text-slate-900 dark:text-slate-100">{formatPaise(advanceTotals.outstandingPaise)}</p>
          <p className="text-xs text-slate-600 dark:text-slate-400">{advanceTotals.openAdvances} open advance(s), not yet recovered</p>
        </div>
        <div className={CARD}>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Payments recorded</h2>
          <p className="text-2xl font-bold text-slate-900 dark:text-slate-100">{data.payments.length}</p>
          <p className="text-xs text-slate-600 dark:text-slate-400">Payments are kept permanently. A wrong payment cannot be edited or removed.</p>
        </div>
      </section>

      <div role="tablist" aria-label="Payables sections" className="flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-900">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el
            }}
            id={`payables-tab-${t.id}`}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            aria-controls={`payables-panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onTabKey(e, i)}
            className={`min-h-[44px] flex-1 whitespace-nowrap rounded-xl px-3 text-sm font-semibold ${FOCUS_RING} ${
              tab === t.id ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-800 dark:text-indigo-300' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'bills' && (
        <div role="tabpanel" id="payables-panel-bills" aria-labelledby="payables-tab-bills" className="space-y-6">
          <section aria-labelledby="vendor-form-title" className={CARD}>
            <h2 id="vendor-form-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
              {editingVendor ? `Edit ${editingVendor.name}` : 'Add a vendor'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">Name, phone and a note only. Do not enter PAN, bank or account numbers here.</p>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault()
                void submitVendor()
              }}
              className="grid grid-cols-1 gap-3 md:grid-cols-3"
            >
              <div>
                <label htmlFor="vendor-name" className={LABEL}>Vendor name</label>
                <input id="vendor-name" className={INPUT} value={vName} onChange={(e) => setVName(e.target.value)} disabled={savingVendor} maxLength={120} autoComplete="off" />
              </div>
              <div>
                <label htmlFor="vendor-phone" className={LABEL}>Phone (optional)</label>
                <input id="vendor-phone" className={INPUT} value={vPhone} onChange={(e) => setVPhone(e.target.value)} disabled={savingVendor} inputMode="tel" maxLength={20} />
              </div>
              <div>
                <label htmlFor="vendor-notes" className={LABEL}>Note (optional)</label>
                <input id="vendor-notes" className={INPUT} value={vNotes} onChange={(e) => setVNotes(e.target.value)} disabled={savingVendor} maxLength={300} />
              </div>
              <div className="md:col-span-3 flex flex-col gap-2 sm:flex-row">
                <button type="submit" className={PRIMARY_BUTTON} disabled={savingVendor}>
                  {savingVendor ? 'Saving…' : editingVendor ? 'Update vendor' : 'Add vendor'}
                </button>
                {editingVendor && (
                  <button type="button" className={SECONDARY_BUTTON} onClick={resetVendorForm} disabled={savingVendor}>
                    Cancel edit
                  </button>
                )}
              </div>
              <div className="md:col-span-3">
                <RefusalLine refusal={vendorRefusal} />
              </div>
            </form>
            {data.vendors.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No vendors yet. Add a truck owner or hired-vehicle owner to start recording bills.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label="Vendors">
                {data.vendors.map((v) => (
                  <li key={v.id} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-medium text-slate-900 dark:text-slate-100">{v.name}</p>
                      <p className="text-xs text-slate-600 dark:text-slate-400">{[v.phone, v.notes].filter(Boolean).join(' · ') || 'No phone or note'}</p>
                    </div>
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      aria-label={`Edit ${v.name}`}
                      onClick={() => {
                        setEditingVendor(v)
                        setVName(v.name)
                        setVPhone(v.phone ?? '')
                        setVNotes(v.notes ?? '')
                        setVendorRefusal(null)
                      }}
                    >
                      Edit
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="bill-form-title" className={CARD}>
            <h2 id="bill-form-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Record a bill</h2>
            {data.vendors.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">Add a vendor first.</p>
            ) : (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void submitBill()
                }}
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
              >
                <div>
                  <label htmlFor="bill-vendor" className={LABEL}>Vendor</label>
                  <select id="bill-vendor" className={INPUT} value={bVendor} onChange={(e) => setBVendor(e.target.value)} disabled={savingBill}>
                    <option value="">Choose a vendor</option>
                    {data.vendors.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="bill-no" className={LABEL}>Bill number</label>
                  <input id="bill-no" className={INPUT} value={bNo} onChange={(e) => setBNo(e.target.value)} disabled={savingBill} maxLength={40} autoComplete="off" />
                </div>
                <div>
                  <label htmlFor="bill-date" className={LABEL}>Bill date</label>
                  <input id="bill-date" type="date" className={INPUT} value={bDate} max={asOf} onChange={(e) => setBDate(e.target.value)} disabled={savingBill} />
                </div>
                <div>
                  <label htmlFor="bill-amount" className={LABEL}>Amount (₹)</label>
                  <input id="bill-amount" className={INPUT} inputMode="decimal" value={bAmount} onChange={(e) => setBAmount(e.target.value)} disabled={savingBill} placeholder="0.00" />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor="bill-notes" className={LABEL}>Note (optional)</label>
                  <input id="bill-notes" className={INPUT} value={bNotes} onChange={(e) => setBNotes(e.target.value)} disabled={savingBill} maxLength={300} />
                </div>
                <div className="md:col-span-2 flex flex-col gap-2">
                  <button type="submit" className={PRIMARY_BUTTON} disabled={savingBill}>
                    {savingBill ? 'Saving…' : 'Save bill'}
                  </button>
                  <RefusalLine refusal={billRefusal} />
                </div>
              </form>
            )}
          </section>

          <section aria-labelledby="bills-title" className={CARD}>
            <h2 id="bills-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Bills</h2>
            {data.bills.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No bills recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label="Bills">
                {data.bills.map((b) => {
                  const balance = Math.max(0, b.amount_paise - b.paid_paise)
                  const canCancel = b.status === 'open' && b.paid_paise === 0 && (paymentsByBill.get(b.id) ?? 0) === 0
                  return (
                    <li key={b.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
                      <div>
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {b.bill_no} · {vendorName.get(b.vendor_id) ?? 'Unknown vendor'}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          Dated {b.bill_date} · {STATUS_LABEL[b.status]} · Total {formatPaise(b.amount_paise)} · Paid {formatPaise(b.paid_paise)} · Balance {formatPaise(balance)}
                        </p>
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        {(b.status === 'open' || b.status === 'part_paid') && (
                          <button
                            type="button"
                            className={SECONDARY_BUTTON}
                            aria-label={`Record payment for bill ${b.bill_no}`}
                            onClick={() => {
                              setPBill(b.id)
                              setPaymentRefusal(null)
                              setTab('payments')
                            }}
                          >
                            Record payment
                          </button>
                        )}
                        {canCancel && confirmCancelBill !== b.id && (
                          <button type="button" className={SECONDARY_BUTTON} aria-label={`Cancel bill ${b.bill_no}`} onClick={() => setConfirmCancelBill(b.id)}>
                            Cancel bill
                          </button>
                        )}
                        {canCancel && confirmCancelBill === b.id && (
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <span className="text-sm text-slate-700 dark:text-slate-200">Cancel this bill? It cannot be reopened.</span>
                            <button type="button" className={PRIMARY_BUTTON} disabled={busyAction === `cancel-bill-${b.id}`} onClick={() => void cancelBill(b.id)}>
                              Yes, cancel bill
                            </button>
                            <button type="button" className={SECONDARY_BUTTON} onClick={() => setConfirmCancelBill(null)}>
                              Keep bill
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === 'payments' && (
        <div role="tabpanel" id="payables-panel-payments" aria-labelledby="payables-tab-payments" className="space-y-6">
          <section aria-labelledby="payment-form-title" className={CARD}>
            <h2 id="payment-form-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Record a payment</h2>
            {payableBills.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No open bills to pay. Record a bill first.</p>
            ) : (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void submitPayment()
                }}
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
              >
                <div className="md:col-span-2">
                  <label htmlFor="pay-bill" className={LABEL}>Bill</label>
                  <select id="pay-bill" className={INPUT} value={pBill} onChange={(e) => setPBill(e.target.value)} disabled={savingPayment}>
                    <option value="">Choose a bill</option>
                    {payableBills.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.bill_no} · {vendorName.get(b.vendor_id) ?? 'Unknown vendor'} · balance {formatPaise(Math.max(0, b.amount_paise - b.paid_paise))}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pay-amount" className={LABEL}>Amount (₹)</label>
                  <input id="pay-amount" className={INPUT} inputMode="decimal" value={pAmount} onChange={(e) => setPAmount(e.target.value)} disabled={savingPayment} placeholder="0.00" />
                </div>
                <div>
                  <label htmlFor="pay-date" className={LABEL}>Paid on</label>
                  <input id="pay-date" type="date" className={INPUT} value={pDate} max={asOf} onChange={(e) => setPDate(e.target.value)} disabled={savingPayment} />
                </div>
                <div>
                  <label htmlFor="pay-mode" className={LABEL}>Mode</label>
                  <select id="pay-mode" className={INPUT} value={pMode} onChange={(e) => setPMode(e.target.value as PaymentMode)} disabled={savingPayment}>
                    {PAYMENT_MODES.map((m) => (
                      <option key={m} value={m}>{MODE_LABEL[m]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pay-ref" className={LABEL}>Reference (optional)</label>
                  <input id="pay-ref" className={INPUT} value={pRef} onChange={(e) => setPRef(e.target.value)} disabled={savingPayment} maxLength={100} placeholder="UTR, cheque or UPI ID" />
                </div>
                <div className="md:col-span-2 flex flex-col gap-2">
                  <button type="submit" className={PRIMARY_BUTTON} disabled={savingPayment}>
                    {savingPayment ? 'Saving…' : 'Record payment'}
                  </button>
                  <RefusalLine refusal={paymentRefusal} />
                </div>
              </form>
            )}
          </section>

          <section aria-labelledby="payments-title" className={CARD}>
            <h2 id="payments-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Payments</h2>
            {data.payments.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No payments recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <caption className="sr-only">Payments against vendor bills</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-400">
                      <th scope="col" className="py-2 pr-3">Paid on</th>
                      <th scope="col" className="py-2 pr-3">Bill</th>
                      <th scope="col" className="py-2 pr-3">Vendor</th>
                      <th scope="col" className="py-2 pr-3">Mode</th>
                      <th scope="col" className="py-2 pr-3">Reference</th>
                      <th scope="col" className="py-2 pr-3 text-right">Amount</th>
                      <th scope="col" className="py-2"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payments.map((p) => {
                      const bill = billById.get(p.bill_id)
                      const isReversal = p.reverses_payment_id !== null
                      const isReversed = reversedPaymentIds.has(p.id)
                      return (
                        <tr key={p.id} className="border-b border-slate-100 align-top dark:border-slate-800">
                          <td className="py-2 pr-3">{p.paid_on}</td>
                          <td className="py-2 pr-3">{bill?.bill_no ?? '—'}</td>
                          <td className="py-2 pr-3">{bill ? vendorName.get(bill.vendor_id) ?? 'Unknown vendor' : '—'}</td>
                          <td className="py-2 pr-3">{MODE_LABEL[p.mode]}</td>
                          <td className="py-2 pr-3">
                            {p.reference ?? '—'}
                            {isReversal && <span className="block text-xs text-slate-700 dark:text-slate-300">Reversal: {p.reversal_reason}</span>}
                          </td>
                          <td className={`py-2 pr-3 text-right font-medium ${isReversed ? 'text-slate-500 line-through' : ''}`}>{formatPaise(p.amount_paise)}</td>
                          <td className="py-2">
                            {isReversed && <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Reversed</span>}
                            {!isReversal && !isReversed && (
                              <ReverseEntryControl
                                entryLabel={`payment of ${formatPaise(p.amount_paise)} on ${p.paid_on}`}
                                idPrefix={p.id}
                                onReverse={(reason, key) => reversePayment(p.id, reason, key)}
                              />
                            )}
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
      )}

      {tab === 'advances' && (
        <div role="tabpanel" id="payables-panel-advances" aria-labelledby="payables-tab-advances" className="space-y-6">
          <section aria-labelledby="advance-form-title" className={CARD}>
            <h2 id="advance-form-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Give a driver advance</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">Only drivers employed by this agency can receive an advance.</p>
            <p data-testid="advance-payroll-note" className="text-xs text-slate-700 dark:text-slate-300">
              Advances here are not deducted at payroll close. Record each advance in one place only: here, or as
              {' '}&ldquo;Advance (already given)&rdquo; on the Payroll page. An advance in both places is recovered twice.
            </p>
            {data.drivers.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No employed drivers yet. Add a driver on the Drivers page first.</p>
            ) : (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void submitAdvance()
                }}
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
              >
                <div>
                  <label htmlFor="adv-driver" className={LABEL}>Driver</label>
                  <select id="adv-driver" className={INPUT} value={aDriver} onChange={(e) => setADriver(e.target.value)} disabled={savingAdvance}>
                    <option value="">Choose a driver</option>
                    {data.drivers.map((d) => (
                      <option key={d.driverId} value={d.driverId}>{d.fullName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="adv-amount" className={LABEL}>Amount (₹)</label>
                  <input id="adv-amount" className={INPUT} inputMode="decimal" value={aAmount} onChange={(e) => setAAmount(e.target.value)} disabled={savingAdvance} placeholder="0.00" />
                </div>
                <div>
                  <label htmlFor="adv-date" className={LABEL}>Given on</label>
                  <input id="adv-date" type="date" className={INPUT} value={aDate} max={asOf} onChange={(e) => setADate(e.target.value)} disabled={savingAdvance} />
                </div>
                <div>
                  <label htmlFor="adv-reason" className={LABEL}>Reason (optional)</label>
                  <input id="adv-reason" className={INPUT} value={aReason} onChange={(e) => setAReason(e.target.value)} disabled={savingAdvance} maxLength={300} />
                </div>
                <div className="md:col-span-2 flex flex-col gap-2">
                  <button type="submit" className={PRIMARY_BUTTON} disabled={savingAdvance}>
                    {savingAdvance ? 'Saving…' : 'Record advance'}
                  </button>
                  <RefusalLine refusal={advanceRefusal} />
                </div>
              </form>
            )}
          </section>

          <section aria-labelledby="recovery-form-title" className={CARD}>
            <h2 id="recovery-form-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Record a recovery</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">Recovery is recorded by hand. Nothing is deducted from payroll automatically.</p>
            {openAdvances.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No open advances to recover.</p>
            ) : (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void submitRecovery()
                }}
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
              >
                <div className="md:col-span-2">
                  <label htmlFor="rec-advance" className={LABEL}>Advance</label>
                  <select id="rec-advance" className={INPUT} value={rAdvance} onChange={(e) => setRAdvance(e.target.value)} disabled={savingRecovery}>
                    <option value="">Choose an advance</option>
                    {openAdvances.map((a) => (
                      <option key={a.id} value={a.id}>
                        {driverName.get(a.driver_id) ?? 'Former driver'} · given {a.given_on} · outstanding {formatPaise(Math.max(0, a.amount_paise - a.recovered_paise))}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="rec-amount" className={LABEL}>Amount recovered (₹)</label>
                  <input id="rec-amount" className={INPUT} inputMode="decimal" value={rAmount} onChange={(e) => setRAmount(e.target.value)} disabled={savingRecovery} placeholder="0.00" />
                </div>
                <div>
                  <label htmlFor="rec-date" className={LABEL}>Recovered on</label>
                  <input id="rec-date" type="date" className={INPUT} value={rDate} max={asOf} onChange={(e) => setRDate(e.target.value)} disabled={savingRecovery} />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor="rec-note" className={LABEL}>Note (optional)</label>
                  <input id="rec-note" className={INPUT} value={rNote} onChange={(e) => setRNote(e.target.value)} disabled={savingRecovery} maxLength={300} />
                </div>
                <div className="md:col-span-2 flex flex-col gap-2">
                  <button type="submit" className={PRIMARY_BUTTON} disabled={savingRecovery}>
                    {savingRecovery ? 'Saving…' : 'Record recovery'}
                  </button>
                  <RefusalLine refusal={recoveryRefusal} />
                </div>
              </form>
            )}
          </section>

          <section aria-labelledby="advances-title" className={CARD}>
            <h2 id="advances-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Driver advances</h2>
            {data.advances.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No advances recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label="Driver advances">
                {data.advances.map((a) => {
                  const recovered = a.recovered_paise
                  const outstanding = Math.max(0, a.amount_paise - recovered)
                  const canCancel = a.status === 'open' && recovered === 0
                  return (
                    <li key={a.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
                      <div>
                        <p className="font-medium text-slate-900 dark:text-slate-100">{driverName.get(a.driver_id) ?? 'Former driver'}</p>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          Given {a.given_on} · {a.reason ?? 'No reason noted'} · Advance {formatPaise(a.amount_paise)} · Recovered {formatPaise(recovered)} · Outstanding {formatPaise(outstanding)} ·{' '}
                          {a.status === 'open' ? 'Open' : a.status === 'recovered' ? 'Recovered' : 'Cancelled'}
                        </p>
                      </div>
                      {canCancel && (
                        <button
                          type="button"
                          className={SECONDARY_BUTTON}
                          aria-label={`Cancel advance given ${a.given_on}`}
                          disabled={busyAction === `cancel-advance-${a.id}`}
                          onClick={() => void cancelAdvance(a.id)}
                        >
                          Cancel advance
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
            {advanceTotals.byDriver.length > 0 && (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Largest outstanding balance: {driverName.get(advanceTotals.byDriver[0].driverId) ?? 'Former driver'} ({formatPaise(advanceTotals.byDriver[0].outstandingPaise)}).
              </p>
            )}
          </section>

          <section aria-labelledby="recoveries-title" className={CARD}>
            <h2 id="recoveries-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Recoveries</h2>
            {data.recoveries.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-400">No recoveries recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label="Advance recoveries">
                {data.recoveries.map((r) => {
                  const advance = advanceById.get(r.advance_id)
                  const isReversal = r.reverses_recovery_id !== null
                  const isReversed = reversedRecoveryIds.has(r.id)
                  return (
                    <li key={r.id} className="flex flex-col gap-2 py-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
                      <div>
                        <p className={`font-medium ${isReversed ? 'text-slate-500 line-through' : 'text-slate-900 dark:text-slate-100'}`}>
                          {formatPaise(r.amount_paise)} · {advance ? driverName.get(advance.driver_id) ?? 'Former driver' : 'Unknown advance'}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          Recovered {r.recovered_on}{advance ? ` · advance given ${advance.given_on}` : ''}{r.note ? ` · ${r.note}` : ''}
                        </p>
                        {isReversal && <p className="text-xs text-slate-700 dark:text-slate-300">Reversal: {r.reversal_reason}</p>}
                      </div>
                      {isReversed && <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Reversed</span>}
                      {!isReversal && !isReversed && (
                        <ReverseEntryControl
                          entryLabel={`recovery of ${formatPaise(r.amount_paise)} on ${r.recovered_on}`}
                          idPrefix={r.id}
                          onReverse={(reason, key) => reverseRecovery(r.id, reason, key)}
                        />
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {nothingYet && tab === 'bills' && (
        <p className="text-center text-sm text-slate-600 dark:text-slate-400">Start by adding a vendor, then record their bills.</p>
      )}
    </div>
  )
}
