import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { agencyClientsApi, type AgreementRow } from '../services/agencyOrganizationApi'
import { agencyLoadPlansApi } from '../services/agencyLoadPlansApi'
import { loadPincodeTable, locatePlace, type PincodeTable } from '../lib/routeOptimizer/pincodes'
import { ROAD_FACTOR, type GeoPoint } from '../lib/routeOptimizer/distance'
import { useVehicleTypes, vehicleTypeLabel } from '../lib/vehicleLabels'
import { rupees, todayInIndia, type FreightTariff } from '../lib/loadFreight'
import type { NoActiveLaneReason } from '../lib/pinServiceability'
import {
  PINCODE_HINT,
  estimateDistanceKm,
  freightTariffFromRow,
  isValidPincode,
  quoteFreight,
  serviceability,
  type QuoteFreight,
} from '../lib/agencyQuote'
import { clientPinCoverage, pinServiceability, type ClientPinCoverage, type PinServiceability } from '../lib/pinServiceability'

// Rate quote (roadmap #70 item 4). Agency-side only: no public prices exist, so nothing here is published.
// Read-only: the page writes nothing. Freight comes from the load planner's own pricing (lib/loadFreight).

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const INPUT_CLASS = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 px-3 bg-white dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100 ${FOCUS_RING}`

interface Data {
  clients: AgreementRow[]
  tariffs: FreightTariff[]
  table: PincodeTable
  negotiatedIds: Set<string>
}

interface Form {
  pickupPin: string
  dropPin: string
  pickupName: string
  dropName: string
  vehicleType: string
  agreementId: string
  weight: string
  quotedPrice: string
}

interface Result {
  pickup: GeoPoint | null
  drop: GeoPoint | null
  serviceable: { ok: true } | { ok: false; reason: string }
  distanceKm: number | null
  freight: QuoteFreight | null
  vehicleLabel: string
  pin: PinServiceability
  coverage: ClientPinCoverage[]
}

const EMPTY_FORM: Form = { pickupPin: '', dropPin: '', pickupName: '', dropName: '', vehicleType: '', agreementId: '', weight: '', quotedPrice: '' }

const ROUTE_AND_CLIENT_KEYS: (keyof Form)[] = ['agreementId', 'pickupPin', 'dropPin', 'pickupName', 'dropName']

export default function AgencyQuotePage() {
  const vehicleTypes = useVehicleTypes()
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState<Form>(EMPTY_FORM)
  const [errors, setErrors] = useState<Partial<Record<'pickupPin' | 'dropPin' | 'vehicleType' | 'agreementId' | 'weight', string>>>({})
  const [result, setResult] = useState<Result | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [clients, tariffRows, table, negotiatedIds] = await Promise.all([
        agencyClientsApi.listAgreements(),
        agencyLoadPlansApi.listTariffs(),
        loadPincodeTable(),
        agencyClientsApi.listNegotiatedPriceClientIds(),
      ])
      setData({ clients, tariffs: tariffRows.map(freightTariffFromRow), table, negotiatedIds: new Set(negotiatedIds) })
    } catch (error) {
      logger.error('Failed to load rate quote data', error)
      setLoadError(toUserFacingErrorMessage(error, 'Could not load rates and PIN codes. Try again.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Only active clients that have at least one rate can be quoted.
  const quotable = useMemo(() => {
    if (!data) return []
    const withRates = new Set(data.tariffs.map((t) => t.agreementId))
    return data.clients.filter((c) => c.status === 'active' && withRates.has(c.id))
  }, [data])

  const set = (key: keyof Form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value, ...(ROUTE_AND_CLIENT_KEYS.includes(key) ? { quotedPrice: '' } : {}) }))

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!data) return
    const next: typeof errors = {}
    const pickupPin = form.pickupPin.trim()
    const dropPin = form.dropPin.trim()
    if (!isValidPincode(pickupPin)) next.pickupPin = PINCODE_HINT
    if (!isValidPincode(dropPin)) next.dropPin = PINCODE_HINT
    if (!form.vehicleType) next.vehicleType = 'Choose a vehicle type.'
    const agreementId = form.agreementId || quotable[0]?.id || ''
    if (!agreementId) next.agreementId = 'Choose a client.'
    const weightText = form.weight.trim()
    const weightKg = weightText === '' ? null : Number(weightText)
    if (weightKg !== null && (!Number.isFinite(weightKg) || weightKg <= 0)) next.weight = 'Weight must be a positive number of kg.'
    setErrors(next)
    if (Object.keys(next).length > 0) {
      setResult(null)
      return
    }

    const pickup = locatePlace(pickupPin, data.table)?.point ?? null
    const drop = locatePlace(dropPin, data.table)?.point ?? null
    const asOf = todayInIndia()
    const vehicleLabel = vehicleTypeLabel(form.vehicleType)
    const serviceable = serviceability({
      pickup,
      drop,
      tariffs: data.tariffs,
      agreementId,
      vehicleType: form.vehicleType,
      vehicleLabel,
      asOf,
    })
    const distanceKm = pickup && drop ? estimateDistanceKm(pickup, drop) : null
    const freight =
      serviceable.ok && distanceKm !== null
        ? quoteFreight({
            tariffs: data.tariffs,
            agreementId,
            pickupPin,
            dropPin,
            pickupName: form.pickupName,
            dropName: form.dropName,
            vehicleType: form.vehicleType,
            weightKg,
            distanceKm,
            asOf,
          })
        : null
    // Staff-only PIN check: an active lane carrying both PIN codes, for this client and vehicle.
    const pin = pinServiceability({
      pickupPin,
      dropPin,
      pickupLocated: pickup !== null,
      dropLocated: drop !== null,
      tariffs: data.tariffs,
      agreementId,
      clientName: data.clients.find((c) => c.id === agreementId)?.client_name ?? '',
      vehicleType: form.vehicleType,
      asOf,
    })
    const coverage = clientPinCoverage({ clients: data.clients, tariffs: data.tariffs, pickupPin, dropPin, asOf })
    setResult({ pickup, drop, serviceable, distanceKm, freight, vehicleLabel, pin, coverage })
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="quote-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading rates and PIN codes…</span>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto space-y-6">
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Rate quote</h1>
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void load()}
            className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!data || quotable.length === 0) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto space-y-6">
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Rate quote</h1>
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center space-y-3 dark:border-slate-700 dark:bg-slate-900" data-testid="quote-empty">
          <p className="text-sm text-slate-700 dark:text-slate-300">
            No rates yet. Add a client, then its rate card, and the quote calculator can price a route.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/agency/clients" className={`min-h-[44px] inline-flex items-center rounded-xl bg-indigo-600 px-4 font-semibold text-white ${FOCUS_RING}`}>
              Go to clients
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const negotiated = data.negotiatedIds.has(form.agreementId || quotable[0]?.id || '')

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Rate quote</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Check whether two PIN codes can be served and estimate the freight from the client's rate card. Nothing is saved.
        </p>
      </div>

      <form onSubmit={onSubmit} noValidate className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900" aria-label="Quote inputs">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="quote-pickup-pin" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Pickup PIN code</label>
            <input
              id="quote-pickup-pin"
              name="quote-pickup-pin"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={form.pickupPin}
              onChange={(e) => set('pickupPin')(e.target.value)}
              aria-invalid={errors.pickupPin ? true : undefined}
              aria-describedby={errors.pickupPin ? 'quote-pickup-pin-error' : undefined}
              className={INPUT_CLASS}
            />
            {errors.pickupPin && <p id="quote-pickup-pin-error" className="mt-1 text-xs text-red-800 dark:text-red-300">{errors.pickupPin}</p>}
          </div>
          <div>
            <label htmlFor="quote-drop-pin" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Drop PIN code</label>
            <input
              id="quote-drop-pin"
              name="quote-drop-pin"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={form.dropPin}
              onChange={(e) => set('dropPin')(e.target.value)}
              aria-invalid={errors.dropPin ? true : undefined}
              aria-describedby={errors.dropPin ? 'quote-drop-pin-error' : undefined}
              className={INPUT_CLASS}
            />
            {errors.dropPin && <p id="quote-drop-pin-error" className="mt-1 text-xs text-red-800 dark:text-red-300">{errors.dropPin}</p>}
          </div>
          <div>
            <label htmlFor="quote-vehicle" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Vehicle type</label>
            <select
              id="quote-vehicle"
              name="quote-vehicle"
              value={form.vehicleType}
              onChange={(e) => set('vehicleType')(e.target.value)}
              aria-invalid={errors.vehicleType ? true : undefined}
              aria-describedby={errors.vehicleType ? 'quote-vehicle-error' : undefined}
              className={INPUT_CLASS}
            >
              <option value="">Choose a vehicle type</option>
              {vehicleTypes.map((v) => (
                <option key={v.code} value={v.code}>{v.label}</option>
              ))}
            </select>
            {errors.vehicleType && <p id="quote-vehicle-error" className="mt-1 text-xs text-red-800 dark:text-red-300">{errors.vehicleType}</p>}
          </div>
          <div>
            <label htmlFor="quote-client" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Client rate card</label>
            <select
              id="quote-client"
              name="quote-client"
              value={form.agreementId || quotable[0]?.id || ''}
              onChange={(e) => set('agreementId')(e.target.value)}
              aria-invalid={errors.agreementId ? true : undefined}
              aria-describedby={errors.agreementId ? 'quote-client-error' : undefined}
              className={INPUT_CLASS}
            >
              {quotable.map((c) => (
                <option key={c.id} value={c.id}>{c.client_name}</option>
              ))}
            </select>
            {errors.agreementId && <p id="quote-client-error" className="mt-1 text-xs text-red-800 dark:text-red-300">{errors.agreementId}</p>}
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="quote-weight" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Load weight (kg), optional</label>
            <input
              id="quote-weight"
              name="quote-weight"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={form.weight}
              onChange={(e) => set('weight')(e.target.value)}
              aria-invalid={errors.weight ? true : undefined}
              aria-describedby={errors.weight ? 'quote-weight-error quote-weight-hint' : 'quote-weight-hint'}
              className={INPUT_CLASS}
            />
            <p id="quote-weight-hint" className="mt-1 text-xs text-slate-600 dark:text-slate-400">Needed only when the rate is per tonne.</p>
            {errors.weight && <p id="quote-weight-error" className="mt-1 text-xs text-red-800 dark:text-red-300">{errors.weight}</p>}
          </div>
        </div>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">Fallback place names (optional)</legend>
          <p className="text-xs text-slate-600 dark:text-slate-400">Used only when no rate matches by PIN code. Enter the place name as the rate card writes it.</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="quote-pickup-name" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Pickup place name</label>
              <input id="quote-pickup-name" name="quote-pickup-name" type="text" value={form.pickupName} onChange={(e) => set('pickupName')(e.target.value)} className={INPUT_CLASS} />
            </div>
            <div>
              <label htmlFor="quote-drop-name" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Drop place name</label>
              <input id="quote-drop-name" name="quote-drop-name" type="text" value={form.dropName} onChange={(e) => set('dropName')(e.target.value)} className={INPUT_CLASS} />
            </div>
          </div>
        </fieldset>

        <button type="submit" className={`min-h-[44px] w-full sm:w-auto rounded-xl bg-indigo-600 px-5 font-semibold text-white hover:bg-indigo-700 ${FOCUS_RING}`}>
          Get quote
        </button>
      </form>

      {result && <QuoteResult result={result} quotedPrice={negotiated ? form.quotedPrice : null} onQuotedPriceChange={set('quotedPrice')} />}
    </div>
  )
}

// Optional negotiated price. Empty means no quote; anything that is not a positive number is an error.
function readQuotedPrice(text: string): { amount: number | null; error: string | null } {
  const trimmed = text.trim()
  if (trimmed === '') return { amount: null, error: null }
  const amount = Number(trimmed)
  if (!Number.isFinite(amount) || amount <= 0) return { amount: null, error: 'Quoted price must be a positive number of rupees.' }
  return { amount, error: null }
}

function QuoteResult({ result, quotedPrice, onQuotedPriceChange }: { result: Result; quotedPrice: string | null; onQuotedPriceChange: (value: string) => void }) {
  const { serviceable, distanceKm, freight, vehicleLabel, pin, coverage } = result
  const quoted = quotedPrice === null ? null : readQuotedPrice(quotedPrice)
  return (
    <section aria-labelledby="quote-result-title" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900" data-testid="quote-result">
      <h2 id="quote-result-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">Quote for {vehicleLabel}</h2>
      {serviceable.ok ? (
        <p role="status" className="text-sm font-medium text-emerald-800 dark:text-emerald-300">A rate exists for this route.</p>
      ) : (
        <p role="status" className="text-sm font-medium text-amber-900 dark:text-amber-300">Not serviceable: {serviceable.reason}</p>
      )}
      {distanceKm !== null && (
        <p className="text-sm text-slate-800 dark:text-slate-200">
          Estimated distance: about {distanceKm} km. This is a straight-line distance times {ROAD_FACTOR}, not a road route.
        </p>
      )}
      {serviceable.ok && freight && <FreightLine freight={freight} />}
      {quotedPrice !== null && (
        <div className="space-y-2">
          <label htmlFor="quote-quoted-price" className="block text-sm font-medium text-slate-800 dark:text-slate-200">Quoted price (₹)</label>
          <input
            id="quote-quoted-price"
            name="quote-quoted-price"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={quotedPrice}
            onChange={(e) => onQuotedPriceChange(e.target.value)}
            aria-invalid={quoted?.error ? true : undefined}
            aria-describedby={quoted?.error ? 'quote-quoted-price-error' : undefined}
            className={INPUT_CLASS}
          />
          {quoted?.error && <p id="quote-quoted-price-error" className="mt-1 text-xs text-red-800 dark:text-red-300">{quoted.error}</p>}
          {quoted && quoted.amount !== null && <p className="text-sm font-medium text-slate-800 dark:text-slate-200">Quoted price: {rupees(quoted.amount)}</p>}
        </div>
      )}
      <ServiceabilityBlock pin={pin} vehicleLabel={vehicleLabel} />
      <CoverageList coverage={coverage} />
    </section>
  )
}

function ServiceabilityBlock({ pin, vehicleLabel }: { pin: PinServiceability; vehicleLabel: string }) {
  let message: string
  let tone: string
  switch (pin.kind) {
    case 'serviceable':
      tone = 'text-emerald-800 dark:text-emerald-300'
      message = `Serviceable by an active lane for ${vehicleLabel} on ${pin.clientName}, valid from ${pin.lane.effectiveFrom}${pin.lane.effectiveTo ? ` to ${pin.lane.effectiveTo}` : ''}.`
      break
    case 'pins_unknown':
      tone = 'text-amber-900 dark:text-amber-300'
      message = pin.missing.length === 2
        ? 'PINs unknown: both PIN codes are missing from the PIN code table, so serviceability cannot be confirmed.'
        : `PINs unknown: the ${pin.missing[0]} PIN code is not in the PIN code table, so serviceability cannot be confirmed.`
      break
    case 'no_active_lane':
      tone = 'text-amber-900 dark:text-amber-300'
      message = `PIN codes are known, but there is no active lane for ${vehicleLabel} on ${pin.clientName}. ${NO_LANE_REASON[pin.reason]}`
      break
  }
  return (
    <div className="space-y-1 border-t border-slate-200 pt-3 dark:border-slate-700" data-testid="quote-serviceability">
      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Serviceability</h3>
      <p className={`break-words text-sm font-medium ${tone}`} role="status">{message}</p>
      <p className="text-xs text-slate-600 dark:text-slate-400">Counts only lanes that carry both PIN codes. Lanes written with place names do not count here.</p>
    </div>
  )
}

const NO_LANE_REASON: Record<NoActiveLaneReason, string> = {
  no_lane: "No lane on this client's rate card carries both PIN codes.",
  other_vehicle: 'This client has a lane for these PIN codes, but for a different vehicle.',
  expired: 'The lane for these PIN codes has ended.',
  not_started: 'The lane for these PIN codes starts after today.',
}

function CoverageList({ coverage }: { coverage: ClientPinCoverage[] }) {
  return (
    <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700" data-testid="quote-coverage">
      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Check coverage for all clients</h3>
      {coverage.length === 0 ? (
        <p className="text-sm text-slate-700 dark:text-slate-300">No clients to check.</p>
      ) : (
        <ul className="space-y-2">
          {coverage.map((row) => (
            <li key={row.agreementId} className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <p className="font-medium text-slate-900 dark:text-slate-100 break-words">
                {row.clientName}
                {row.clientStatus !== 'active' && <span className="ml-2 text-xs font-normal text-slate-600 dark:text-slate-400">(client {row.clientStatus})</span>}
              </p>
              {row.status === 'active' ? (
                <p className="text-emerald-800 dark:text-emerald-300">
                  Active lane from {row.activeFrom}, for {row.activeVehicleTypes.map((v) => (v === null ? 'any vehicle' : vehicleTypeLabel(v))).join(', ')}.
                </p>
              ) : row.status === 'inactive_lane' ? (
                <p className="text-amber-900 dark:text-amber-300">Has a lane for these PIN codes, but none is active today.</p>
              ) : (
                <p className="text-slate-700 dark:text-slate-300">No lane for these PIN codes.</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FreightLine({ freight }: { freight: QuoteFreight }) {
  switch (freight.kind) {
    case 'priced':
      return (
        <p className="text-sm text-slate-800 dark:text-slate-200">
          Estimated freight: {rupees(freight.amount)}{' '}
          {freight.basis === 'per_trip' ? '(per trip)' : `(${rupees(freight.rate)} per tonne)`}, from the client's rate card.
        </p>
      )
    case 'per_km':
      return (
        <p className="text-sm text-slate-800 dark:text-slate-200">
          Estimated freight: about {rupees(freight.estimateAmount)} ({rupees(freight.rate)} per km times the estimated distance).
        </p>
      )
    case 'needs_weight':
      return <p className="text-sm text-amber-900 dark:text-amber-300">Enter the load weight to price this per-tonne rate.</p>
    default:
      return <p className="text-sm text-amber-900 dark:text-amber-300">No rate on the client's rate card for this route and vehicle.</p>
  }
}
