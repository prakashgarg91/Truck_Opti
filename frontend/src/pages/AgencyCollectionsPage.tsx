import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { RefreshCw, ShieldAlert, Wallet } from 'lucide-react'
import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { formatPaise } from '../lib/rupees'
import {
  checkDepositDraft,
  firstOfMonthIst,
  freightTermsLabel,
  sumPaise,
  todayIst,
  varianceLabel,
  COLLECTION_MODE_LABEL,
  type CollectionMode,
} from '../lib/codCollections'
import {
  depositCollections,
  listUndepositedCollections,
  readReconciliation,
  type CollectionRow,
  type ReconciliationRow,
} from '../services/agencyCollectionsApi'

// #70 to-pay / COD: the finance view of COD. Record-only: the page shows what was expected, what staff recorded as
// collected from consignees, and what was handed over to the company. It does not take, hold or move money.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 ${FOCUS_RING}`
const BUTTON = `min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 ${FOCUS_RING}`

function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export default function AgencyCollectionsPage() {
  useEffect(() => {
    document.title = 'Collections - TruckOpti'
  }, [])

  const access = useAgencyAccess()
  const allowed = access.canAct('/agency/collections')
  const today = useMemo(() => todayIst(), [])

  const [from, setFrom] = useState(() => firstOfMonthIst())
  const [to, setTo] = useState(today)
  const [rows, setRows] = useState<ReconciliationRow[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const [undeposited, setUndeposited] = useState<CollectionRow[] | null>(null)
  const [grByConsignment, setGrByConsignment] = useState<Map<string, string>>(new Map())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [depAmount, setDepAmount] = useState('')
  const [depDate, setDepDate] = useState(today)
  const [depReference, setDepReference] = useState('')
  const [depositing, setDepositing] = useState(false)
  const [depError, setDepError] = useState<{ field?: string; text: string } | null>(null)
  const [depDone, setDepDone] = useState<string | null>(null)
  const keyRef = useRef<string | null>(null)

  const selectedPaise = useMemo(
    () => sumPaise((undeposited ?? []).filter((c) => selected.has(c.id)).map((c) => c.amount_paise)),
    [undeposited, selected]
  )

  const totals = useMemo(() => {
    const list = rows ?? []
    return {
      expected: sumPaise(list.map((r) => r.expected_paise)),
      collected: sumPaise(list.map((r) => r.collected_paise)),
      deposited: sumPaise(list.map((r) => r.deposited_paise)),
      variance: list.reduce((s, r) => s + r.variance_paise, 0),
    }
  }, [rows])

  async function loadReconciliation(): Promise<void> {
    setLoading(true)
    setLoadError(null)
    try {
      const result = await readReconciliation(from, to)
      if (!result.ok) {
        setLoadError(result.message)
        setRows(null)
        return
      }
      setRows(result.rows)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Failed to load the reconciliation.')
      setRows(null)
    } finally {
      setLoading(false)
    }
  }

  async function loadUndeposited(): Promise<void> {
    try {
      const { collections, grByConsignment: gr } = await listUndepositedCollections()
      setUndeposited(collections)
      setGrByConsignment(gr)
      setSelected((prev) => new Set([...prev].filter((id) => collections.some((c) => c.id === id))))
    } catch (e) {
      setUndeposited([])
      setDepError({ text: e instanceof Error ? e.message : 'Failed to load the collections to deposit.' })
    }
  }

  useEffect(() => {
    if (!allowed) return
    void loadReconciliation()
    void loadUndeposited()
    // Load once for the default range; the Refresh button reloads on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed])

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const handleDeposit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (depositing) return
    setDepDone(null)
    const check = checkDepositDraft({
      amount: depAmount,
      date: depDate,
      reference: depReference,
      selectedPaise,
      today: todayIst(),
    })
    if (!check.ok) {
      setDepError({ field: check.field, text: check.message })
      return
    }
    setDepositing(true)
    setDepError(null)
    keyRef.current ??= newKey()
    try {
      const result = await depositCollections({
        collectionIds: [...selected],
        depositedPaise: check.depositedPaise,
        depositedOn: check.date,
        reference: check.reference,
        idempotencyKey: keyRef.current,
      })
      if (!result.ok) {
        setDepError({ text: result.message })
        return
      }
      keyRef.current = null
      setDepAmount('')
      setDepReference('')
      setSelected(new Set())
      setDepDone(`Deposit recorded for ${formatPaise(check.depositedPaise)}.`)
      await Promise.all([loadReconciliation(), loadUndeposited()])
    } catch (e) {
      setDepError({ text: e instanceof Error ? e.message : 'Failed to record the deposit.' })
    } finally {
      setDepositing(false)
    }
  }

  if (!allowed) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="collections-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center dark:border-amber-800 dark:bg-amber-950/40">
          <ShieldAlert className="mx-auto text-amber-700 dark:text-amber-300" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-semibold text-slate-900 dark:text-slate-100">Collections are for finance staff</h1>
          <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">Ask the agency owner if you need access to COD collections and deposits.</p>
        </div>
      </div>
    )
  }

  const depositDisabled = depositing || selected.size === 0
  const depAmountId = 'collections-deposit-amount'
  const depDateId = 'collections-deposit-date'
  const depRefId = 'collections-deposit-ref'
  const depErrorId = 'collections-deposit-error'

  return (
    <div className="space-y-6 p-4 md:p-8 max-w-6xl mx-auto">
      <header className="space-y-2">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
          <Wallet size={22} aria-hidden="true" /> Collections and deposits
        </h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          COD is recorded here for your books only. Truck Opti does not hold or move this money. Each figure is what staff have entered.
        </p>
      </header>

      <section aria-labelledby="collections-range" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h2 id="collections-range" className="text-base font-semibold text-slate-900 dark:text-slate-100">LRs created between</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label htmlFor="collections-from" className="block text-sm font-medium text-slate-800 dark:text-slate-200">From</label>
            <input id="collections-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={INPUT} />
          </div>
          <div>
            <label htmlFor="collections-to" className="block text-sm font-medium text-slate-800 dark:text-slate-200">To</label>
            <input id="collections-to" type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className={INPUT} />
          </div>
          <button type="button" onClick={() => void loadReconciliation()} disabled={loading} className={`${BUTTON} flex items-center justify-center gap-2`}>
            <RefreshCw size={16} aria-hidden="true" className={loading ? 'animate-spin' : ''} />
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </section>

      {loadError && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">
          {loadError}
        </p>
      )}

      {loading && rows === null && !loadError && (
        <p role="status" aria-busy="true" className="text-sm text-slate-600 dark:text-slate-400">Loading the reconciliation…</p>
      )}

      {rows !== null && (
        <section aria-labelledby="collections-summary" className="space-y-3">
          <h2 id="collections-summary" className="text-base font-semibold text-slate-900 dark:text-slate-100">Totals for this range</h2>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: 'Expected COD', value: formatPaise(totals.expected) },
              { label: 'Collected, not yet deposited', value: formatPaise(totals.collected) },
              { label: 'Deposited', value: formatPaise(totals.deposited) },
              { label: 'Still outstanding', value: formatPaise(totals.variance) },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
                <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">{s.label}</dt>
                <dd className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{s.value}</dd>
              </div>
            ))}
          </dl>

          {rows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-400">
              No COD LRs in this range. Set COD on an LR from the Consignments page.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
              <table className="min-w-full text-left text-sm">
                <caption className="sr-only">COD reconciliation per LR</caption>
                <thead className="bg-slate-50 text-xs uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <tr>
                    <th scope="col" className="px-3 py-2">LR</th>
                    <th scope="col" className="px-3 py-2">Terms</th>
                    <th scope="col" className="px-3 py-2 text-right">Expected</th>
                    <th scope="col" className="px-3 py-2 text-right">Collected</th>
                    <th scope="col" className="px-3 py-2 text-right">Deposited</th>
                    <th scope="col" className="px-3 py-2">Variance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white dark:divide-slate-700 dark:bg-slate-900">
                  {rows.map((r) => (
                    <tr key={r.consignment_id}>
                      <th scope="row" className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{r.gr_number}</th>
                      <td className="px-3 py-2 text-slate-800 dark:text-slate-200">{freightTermsLabel(r.freight_terms)}</td>
                      <td className="px-3 py-2 text-right text-slate-800 dark:text-slate-200">{formatPaise(r.expected_paise)}</td>
                      <td className="px-3 py-2 text-right text-slate-800 dark:text-slate-200">{formatPaise(r.collected_paise)}</td>
                      <td className="px-3 py-2 text-right text-slate-800 dark:text-slate-200">{formatPaise(r.deposited_paise)}</td>
                      <td className="px-3 py-2 text-slate-800 dark:text-slate-200">{varianceLabel(r.variance_paise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section aria-labelledby="collections-deposit" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h2 id="collections-deposit" className="text-base font-semibold text-slate-900 dark:text-slate-100">Hand over collected cash</h2>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Tick the collections handed over in one go. The amount must equal their total exactly. Each collection can be deposited once.
        </p>

        {depDone && <p role="status" className="text-sm text-green-800 dark:text-green-300">{depDone}</p>}

        {undeposited === null ? (
          <p role="status" className="text-sm text-slate-600 dark:text-slate-400">Loading the collections…</p>
        ) : undeposited.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-400">Nothing is waiting to be handed over.</p>
        ) : (
          <>
            <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label="Collections not yet deposited">
              {undeposited.map((c) => {
                const id = `collection-${c.id}`
                return (
                  <li key={c.id} className="flex items-start gap-3 py-2">
                    <input
                      id={id}
                      type="checkbox"
                      checked={selected.has(c.id)}
                      onChange={() => toggle(c.id)}
                      className="mt-1 h-5 w-5"
                    />
                    <label htmlFor={id} className="flex flex-1 flex-wrap justify-between gap-2 text-sm text-slate-800 dark:text-slate-200">
                      <span>
                        {grByConsignment.get(c.consignment_id) ?? 'LR'} · {c.collected_on} · {COLLECTION_MODE_LABEL[c.mode as CollectionMode] ?? c.mode}
                        {c.reference ? ` · ${c.reference}` : ''}
                      </span>
                      <span className="font-medium">{formatPaise(c.amount_paise)}</span>
                    </label>
                  </li>
                )
              })}
            </ul>

            <form onSubmit={handleDeposit} className="space-y-3" aria-label="Record a deposit of the ticked collections">
              <p className="text-sm text-slate-800 dark:text-slate-200">
                Ticked: {selected.size} · total {formatPaise(selectedPaise)}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor={depAmountId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">Amount handed over, in rupees</label>
                  <input
                    id={depAmountId}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={depAmount}
                    onChange={(e) => setDepAmount(e.target.value)}
                    aria-invalid={depError?.field === 'amount'}
                    aria-describedby={depError ? depErrorId : undefined}
                    className={INPUT}
                  />
                </div>
                <div>
                  <label htmlFor={depDateId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">Date handed over</label>
                  <input
                    id={depDateId}
                    type="date"
                    value={depDate}
                    max={today}
                    onChange={(e) => setDepDate(e.target.value)}
                    aria-invalid={depError?.field === 'date'}
                    aria-describedby={depError ? depErrorId : undefined}
                    className={INPUT}
                  />
                </div>
                <div>
                  <label htmlFor={depRefId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">Reference (optional)</label>
                  <input
                    id={depRefId}
                    type="text"
                    value={depReference}
                    maxLength={80}
                    onChange={(e) => setDepReference(e.target.value)}
                    placeholder="Bank slip or receipt number"
                    aria-invalid={depError?.field === 'reference'}
                    aria-describedby={depError ? depErrorId : undefined}
                    className={INPUT}
                  />
                </div>
              </div>
              {depError && (
                <p id={depErrorId} role="alert" className="text-sm text-red-800 dark:text-red-300">{depError.text}</p>
              )}
              <button type="submit" disabled={depositDisabled} className={`${BUTTON} w-full sm:w-auto`}>
                {depositing ? 'Recording…' : 'Record deposit'}
              </button>
            </form>
          </>
        )}
      </section>
    </div>
  )
}
