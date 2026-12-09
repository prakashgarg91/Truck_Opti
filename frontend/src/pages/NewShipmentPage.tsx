import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Truck, MapPin, Calendar, Scale, FileText, DollarSign, ArrowLeft, Loader2, CheckCircle, ChevronDown, ChevronUp } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { useSubscription } from '../hooks/useSubscription'
import { supabase } from '../lib/supabase'
import { customerShipmentsApi, saleOrdersSupabaseApi } from '../services/supabaseApi'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { generateShipmentId } from '../utils/shipmentId'
import { useVehicleTypes } from '../lib/vehicleLabels'
import { localDateInputMin, weightProblem } from '../lib/bookingChecks'
import { bookingDispatchMessage, type BookingDispatch } from '../lib/redispatch'
import AuthorizeAgencyForm from '../components/AuthorizeAgencyForm'
import { readPackingDraft } from '../lib/packingBooking'
import { readRouteDraft, routeBookingSummary, routeCost, routeDraftMatches, type RouteBookingDraft } from '../lib/routeBooking'
import { useTruckCatalog, type TruckCatalogEntry } from '../lib/truckCatalog'
import { estimatedRoadKm, type GeoPoint } from '../lib/routeOptimizer/distance'
import { loadPincodeTable, placeLocator, type PincodeTable } from '../lib/routeOptimizer/pincodes'
import { formatCurrency } from '../utils/formatters'

interface FormData {
  origin_city: string
  destination_city: string
  vehicle_type: string
  weight_kg: number
  pickup_date: string
  goods_description: string
  estimated_value: number
}

type FreightEstimate = { ok: true; km: number; amount: number; ratePerKm: number } | { ok: false; reason: string }

/**
 * BOOK-2: the freight the form shows and saves: road km times the chosen truck's rate-card rupees per km.
 * A saved route uses its own distance. A missing distance or rate is a reason, never a 0 fare.
 */
export function freightEstimate(
  origin: string,
  destination: string,
  vehicleType: string,
  catalog: readonly TruckCatalogEntry[],
  route: RouteBookingDraft | null,
  locate: (place: string) => GeoPoint | null,
): FreightEstimate {
  let km = route?.km ?? null
  if (km === null) {
    const from = locate(origin)
    const to = locate(destination)
    if (!from || !to) {
      const missing = !from && !to ? 'the pickup and delivery cities are' : !from ? 'the pickup city is' : 'the delivery city is'
      return { ok: false, reason: `Distance unknown: ${missing} not a known city. Use a major city name or include the 6-digit PIN code.` }
    }
    km = estimatedRoadKm(from, to)
  }
  const cost = routeCost(km, vehicleType, catalog)
  if (cost.amount === null || cost.ratePerKm === null) {
    return { ok: false, reason: 'This truck type has no rate card, so no price can be set.' }
  }
  if (cost.amount <= 0) return { ok: false, reason: 'Pickup and delivery are the same place.' }
  return { ok: true, km, amount: cost.amount, ratePerKm: cost.ratePerKm }
}

export default function NewShipmentPage() {
  const vehicleTypes = useVehicleTypes()
  useEffect(() => {
    document.title = 'Book shipment - TruckOpti'
  }, [])

  const navigate = useNavigate()
  const location = useLocation()
  // BOOK-9: a booking started from the Packing page arrives with the packed load.
  const [fromPacking] = useState(() => readPackingDraft(location.state))
  // BOOK-28: a booking started from a saved route arrives with its pickup, drop, truck type and distance.
  const [fromRoute] = useState(() => (fromPacking ? null : readRouteDraft(location.state)))
  const truckCatalog = useTruckCatalog()
  const { user } = useAuthStore()
  const { isExpired } = useSubscription()
  const isAdmin = user?.role === 'admin'

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showSuccess, setShowSuccess] = useState(false)
  const [newShipmentId, setNewShipmentId] = useState<string | null>(null)
  const [dispatchOutcome, setDispatchOutcome] = useState<BookingDispatch>({ kind: 'failed' })
  // BOOK-2: PIN codes are priced once their table has loaded. Until then, or if it fails, city names alone are used.
  const [pincodeTable, setPincodeTable] = useState<PincodeTable | null>(null)
  useEffect(() => {
    let cancelled = false
    loadPincodeTable()
      .then((table) => {
        if (!cancelled) setPincodeTable(table)
      })
      .catch((error: unknown) => logger.warn('[NewShipment] PIN code table not loaded:', error))
    return () => {
      cancelled = true
    }
  }, [])

  // E-way bill form state
  const [showEWayBill, setShowEWayBill] = useState(false)
  const [consignorGSTIN, setConsignorGSTIN] = useState('')
  const [consigneeGSTIN, setConsigneeGSTIN] = useState('')
  const [invoiceValue, setInvoiceValue] = useState<number>(0)
  const [hsnCode, setHsnCode] = useState('')
  const [isSubmittingEWayBill, setIsSubmittingEWayBill] = useState(false)


  const [formData, setFormData] = useState<FormData>(() => ({
    origin_city: fromPacking?.origin ?? fromRoute?.origin ?? '',
    destination_city: fromPacking?.destination ?? fromRoute?.destination ?? '',
    vehicle_type: fromPacking?.vehicleType ?? fromRoute?.vehicleType ?? 'eicher_14ft',
    weight_kg: fromPacking ? Math.ceil(fromPacking.weightKg) : 0,
    pickup_date: '',
    goods_description: fromPacking?.goodsDescription ?? '',
    estimated_value: 0,
  }))

  // BOOK-28: the route applies (link, stops, summary) only while the pickup and drop are still the route's.
  const activeRoute =
    fromRoute && routeDraftMatches(fromRoute, formData.origin_city, formData.destination_city) ? fromRoute : null

  // BOOK-2: the freight estimate the form shows and saves. The booking is blocked until it can be made.
  const estimate = freightEstimate(formData.origin_city, formData.destination_city, formData.vehicle_type, truckCatalog, activeRoute, placeLocator(pincodeTable))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user) {
      toast.error('Please login first')
      return
    }

    if (!formData.origin_city.trim() || !formData.destination_city.trim() || !formData.pickup_date || formData.weight_kg <= 0) {
      toast.error('Please fill all required fields')
      return
    }

    // BOOK-15: the load must fit the chosen truck.
    const overweight = weightProblem(formData.weight_kg, formData.vehicle_type)
    if (overweight) {
      toast.error(overweight)
      return
    }

    // BOOK-2: a booking is never sent without a computed freight (no unknown price, never a 0 fare).
    if (!estimate.ok) {
      toast.error(estimate.reason)
      return
    }

    setIsSubmitting(true)

    try {
      const shipmentId = generateShipmentId()

      // Step 1: Insert into shipments table
      const shipmentData = await customerShipmentsApi.createBooking({
        shipment_id: shipmentId,
        customer_id: null,
        created_by: user.id,
        origin: formData.origin_city.trim(),
        destination: formData.destination_city.trim(),
        status: 'pending',
        total_weight: formData.weight_kg,
        // BOOK-2: estimated_cost is the freight (road km times the truck's rate-card rate), never the declared goods value.
        // The form cannot submit without it (freightEstimate), so it is never saved as NULL or 0.
        estimated_cost: estimate.amount,
        vehicle_type: formData.vehicle_type,
        pickup_date: formData.pickup_date,
        goods_description: formData.goods_description.trim(),
        estimated_value: formData.estimated_value,
        // BOOK-9: the packed volume, when the booking came from the packing plan.
        ...(fromPacking && fromPacking.volumeM3 > 0 ? { total_volume: fromPacking.volumeM3 } : {}),
        ...(fromPacking?.saleOrderId ? { sale_order_id: fromPacking.saleOrderId } : {}),
        // BOOK-28: the planned route this booking came from and its stops on the way, so the driver sees them
        // (20261212091000). Dropped once the pickup or drop is edited. The route estimate is not the fare.
        ...(activeRoute ? { route_id: activeRoute.routeId, via_stops: activeRoute.via } : {}),
        // Items did not fit, so this truck carries only part of the sale order: its delivery must not deliver the order.
        ...(fromPacking?.saleOrderId && fromPacking.unfitCount > 0 ? { sale_order_partial: true } : {}),
      })

      // The sale order the packing plan came from is now being shipped (was done by the old Packing booking).
      if (fromPacking?.saleOrderId) {
        try {
          await saleOrdersSupabaseApi.updateStatus(fromPacking.saleOrderId, 'processing')
        } catch (error) {
          logger.warn('[NewShipment] sale order status not updated:', error)
        }
      }

      // Step 2: Call dispatch_job_to_drivers RPC
      const { data: dispatchResult, error: dispatchError } = await supabase.rpc('dispatch_job_to_drivers', {
        p_shipment_id: shipmentData.id as string,
        p_vehicle_type: formData.vehicle_type,
      })

      if (dispatchError) {
        logger.error('Dispatch error:', dispatchError)
        // Shipment created, but dispatch failed: never render an empty
        // success toast for a failed step (TO-139 misleading-success finding).
        toast('Booking created — driver dispatch is temporarily unavailable.', { icon: '⚠️' })
        setDispatchOutcome({ kind: 'failed' })
      } else {
        const notified = Number(dispatchResult)
        if (notified > 0) toast(`Booking created! Notified ${dispatchResult} drivers.`, { icon: '✅' })
        else toast('Booking created. No driver with this truck type is free right now.', { icon: '⚠️' })
        // BOOK-8: the success screen says what really happened, including "no driver free".
        setDispatchOutcome(Number.isFinite(notified) && notified >= 0 ? { kind: 'notified', count: notified } : { kind: 'failed' })
      }

      // Store shipment ID for e-way bill
      setNewShipmentId(shipmentData.id as string)

      // Show success (don't auto-redirect, give time for e-way bill)
      setShowSuccess(true)

    } catch (error) {
      logger.error('Unexpected error:', error)
      toast.error('Something went wrong')
    } finally {
      setIsSubmitting(false)
    }
  }

  const weightIssue = formData.weight_kg > 0 ? weightProblem(formData.weight_kg, formData.vehicle_type) : null

  const updateField = (field: keyof FormData, value: string | number) => {
    setFormData(prev => ({ ...prev, [field]: value }))
  }

  // GSTIN validation helper
  const isValidGSTIN = (g: string): boolean => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(g)

  // Handle e-way bill submission
  const handleEWayBillSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newShipmentId || !user) return

    if (consignorGSTIN && !isValidGSTIN(consignorGSTIN)) {
      toast.error('Invalid Consignor GSTIN format')
      return
    }
    if (consigneeGSTIN && !isValidGSTIN(consigneeGSTIN)) {
      toast.error('Invalid Consignee GSTIN format')
      return
    }

    setIsSubmittingEWayBill(true)

    try {
      await customerShipmentsApi.updateEWayBill(newShipmentId, user.id, {
        consignor_gstin: consignorGSTIN || null,
        consignee_gstin: consigneeGSTIN || null,
        invoice_value: invoiceValue || null,
        hsn_code: hsnCode || null,
      })

      toast.success('E-way bill details saved. No e-way bill has been generated on the NIC portal.')
      setTimeout(() => navigate('/tracking'), 1500)
    } catch (error) {
      logger.error('[NewShipment] eway:', error)
      toast.error('Failed to save e-way bill')
    } finally {
      setIsSubmittingEWayBill(false)
    }
  }

  // Subscription expired check - block expired users
  if (!isAdmin && isExpired) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h2 className="text-2xl font-bold text-red-600 mb-2">
          {'Subscription Expired'}
        </h2>
        <p className="text-gray-600 mb-6">
          {'Upgrade your plan to create new bookings and keep shipment dispatch active.'}
        </p>
        <button
          onClick={() => navigate('/pricing')}
          className="bg-blue-600 text-white px-6 py-3 rounded-lg font-semibold"
        >
          {'View Plans'}
        </button>
      </div>
    )
  }

  if (showSuccess) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 dark:from-green-900 dark:to-emerald-800 flex items-center justify-center p-4">
        <div className="card p-8 text-center max-w-md">
          <CheckCircle className={`w-20 h-20 mx-auto mb-4 ${dispatchOutcome.kind === 'failed' ? 'text-amber-500' : 'text-green-500'}`} />
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">
            {dispatchOutcome.kind === 'failed' ? 'Booking saved, driver not notified' : 'Booking Confirmed!'}
          </h2>
          <p className="text-slate-600 dark:text-slate-400 mb-4">
            {bookingDispatchMessage(dispatchOutcome)}
          </p>

          {/* E-Way Bill Optional Section */}
          <div className="mt-6 border-t border-slate-200 dark:border-slate-600 pt-4">
            <button
              type="button"
              onClick={() => setShowEWayBill(!showEWayBill)}
              className="flex items-center justify-center w-full text-sm font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
            >
              {showEWayBill ? <ChevronUp className="w-4 h-4 mr-1" /> : <ChevronDown className="w-4 h-4 mr-1" />}
              {'E-Way Bill (Optional)'}
            </button>

            {showEWayBill && (
              <form onSubmit={handleEWayBillSubmit} className="mt-4 space-y-3 text-left">
                <div>
                  <label htmlFor="ewb-consignor-gstin" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {'Consignor GSTIN'}
                  </label>
                  <input id="ewb-consignor-gstin"
                    type="text"
                    value={consignorGSTIN}
                    onChange={(e) => setConsignorGSTIN(e.target.value.toUpperCase())}
                    placeholder="e.g., 27AAAPL1234C1Z5"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ewb-consignee-gstin" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {'Consignee GSTIN'}
                  </label>
                  <input id="ewb-consignee-gstin"
                    type="text"
                    value={consigneeGSTIN}
                    onChange={(e) => setConsigneeGSTIN(e.target.value.toUpperCase())}
                    placeholder="e.g., 27AAAPL1234C1Z5"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ewb-invoice-value" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {'Invoice Value (₹)'}
                  </label>
                  <input id="ewb-invoice-value"
                    type="number"
                    value={invoiceValue || ''}
                    onChange={(e) => setInvoiceValue(parseInt(e.target.value) || 0)}
                    placeholder="e.g., 75000"
                    min="1"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="ewb-hsn-code" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {'HSN Code'}
                  </label>
                  <input id="ewb-hsn-code"
                    type="text"
                    value={hsnCode}
                    onChange={(e) => setHsnCode(e.target.value)}
                    placeholder="e.g., 870323"
                    maxLength={6}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSubmittingEWayBill}
                  className="w-full btn btn-primary py-2 text-sm disabled:opacity-50"
                >
                  {isSubmittingEWayBill
                    ? ('Saving...')
                    : ('Save E-Way Bill')}
                </button>
              </form>
            )}

            {!showEWayBill && (
              <button
                onClick={() => navigate('/tracking')}
                className="mt-4 text-sm text-slate-500 hover:text-slate-600"
              >
                {'Skip to tracking'}
              </button>
            )}
          </div>

          {/* Agency Authorization (TO-143-D1 consent grant; BOOK-11: by agency code) */}
          <div className="mt-4 border-t border-slate-200 dark:border-slate-600 pt-4">
            {newShipmentId && <AuthorizeAgencyForm shipmentId={newShipmentId} />}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      {/* Header */}
      <div className="bg-white dark:bg-slate-800 shadow-sm sticky top-0 z-10">
        <div className="max-w-md md:max-w-4xl mx-auto px-4 md:px-6 py-4">
          <div className="flex items-center gap-3">
            <button aria-label="Go back"
              onClick={() => navigate(-1)}
              className="p-2 -ml-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
            >
              <ArrowLeft className="w-5 h-5 text-slate-600 dark:text-slate-300" />
            </button>
            <div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                {'Book a Truck'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {'Book shipment'}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-md md:max-w-4xl mx-auto px-4 md:px-6 py-6">
        <form onSubmit={handleSubmit} className="space-y-5">
          {fromPacking && (
            <div data-testid="ship-from-packing" className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-900 dark:border-indigo-800 dark:bg-indigo-900/20 dark:text-indigo-200">
              <p>
                {`From your packing plan: ${fromPacking.truckName}, ${fromPacking.packedCount} ${fromPacking.packedCount === 1 ? 'package' : 'packages'}, ${Math.ceil(fromPacking.weightKg).toLocaleString('en-IN')} kg.`}
                {!fromPacking.vehicleType && ' Choose the truck type below.'}
              </p>
              {fromPacking.unfitCount > 0 && (
                <p className="mt-1 text-amber-800 dark:text-amber-300">
                  {`${fromPacking.unfitCount} ${fromPacking.unfitCount === 1 ? 'item did' : 'items did'} not fit and ${fromPacking.unfitCount === 1 ? 'is' : 'are'} not in this booking. Book another truck for ${fromPacking.unfitCount === 1 ? 'it' : 'them'}.`}
                </p>
              )}
            </div>
          )}

          {activeRoute && (() => {
            const summary = routeBookingSummary(activeRoute, formData.vehicle_type, truckCatalog)
            return (
              <div data-testid="ship-from-route" className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-900 dark:border-indigo-800 dark:bg-indigo-900/20 dark:text-indigo-200">
                <p>{summary.route}</p>
                {summary.estimate && <p className="mt-1">{summary.estimate}</p>}
              </div>
            )
          })()}

          {/* Origin City */}
          <div>
            <label htmlFor="ship-pickup-city" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <MapPin className="w-4 h-4 inline mr-1" />
              {'Pickup City *'}
            </label>
            <input id="ship-pickup-city"
              type="text"
              value={formData.origin_city}
              onChange={(e) => updateField('origin_city', e.target.value)}
              placeholder={'e.g., Mumbai'}
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              required
            />
          </div>

          {/* Destination City */}
          <div>
            <label htmlFor="ship-delivery-city" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <MapPin className="w-4 h-4 inline mr-1" />
              {'Delivery City *'}
            </label>
            <input id="ship-delivery-city"
              type="text"
              value={formData.destination_city}
              onChange={(e) => updateField('destination_city', e.target.value)}
              placeholder={'e.g., Delhi'}
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              required
            />
          </div>

          {/* Vehicle Type */}
          <div>
            <label htmlFor="ship-truck-type" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <Truck className="w-4 h-4 inline mr-1" />
              {'Vehicle type *'}
            </label>
            <select id="ship-truck-type"
              value={formData.vehicle_type}
              onChange={(e) => updateField('vehicle_type', e.target.value)}
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            >
              {vehicleTypes.map((vt) => (
                <option key={vt.code} value={vt.code}>
                  {vt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Weight */}
          <div>
            <label htmlFor="ship-weight-kg" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <Scale className="w-4 h-4 inline mr-1" />
              {'Weight (kg) *'}
            </label>
            <input id="ship-weight-kg"
              type="number"
              value={formData.weight_kg || ''}
              onChange={(e) => updateField('weight_kg', parseInt(e.target.value) || 0)}
              placeholder={'e.g., 2000'}
              min="1"
              aria-describedby={weightIssue ? 'ship-weight-problem' : undefined}
              aria-invalid={weightIssue ? true : undefined}
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              required
            />
            {weightIssue && (
              <p id="ship-weight-problem" role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">
                {weightIssue}
              </p>
            )}
          </div>

          {/* Pickup Date */}
          <div>
            <label htmlFor="ship-pickup-date" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <Calendar className="w-4 h-4 inline mr-1" />
              {'Pickup Date *'}
            </label>
            <input id="ship-pickup-date"
              type="date"
              value={formData.pickup_date}
              onChange={(e) => updateField('pickup_date', e.target.value)}
              min={localDateInputMin()}
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              required
            />
          </div>

          {/* Goods Description */}
          <div>
            <label htmlFor="ship-goods-description" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <FileText className="w-4 h-4 inline mr-1" />
              {'Goods Description'}
            </label>
            <textarea id="ship-goods-description"
              value={formData.goods_description}
              onChange={(e) => updateField('goods_description', e.target.value)}
              placeholder={'e.g., Electronics, Furniture, etc.'}
              rows={3}
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent resize-none"
            />
          </div>

          {/* Estimated Value */}
          <div>
            <label htmlFor="ship-estimated-value" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              <DollarSign className="w-4 h-4 inline mr-1" />
              {'Estimated Value (₹)'}
            </label>
            <input id="ship-estimated-value"
              type="number"
              value={formData.estimated_value || ''}
              onChange={(e) => updateField('estimated_value', parseInt(e.target.value) || 0)}
              placeholder={'e.g., 50000 (for e-way bill)'}
              min="0"
              className="w-full px-4 py-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            />
            <p className="text-xs text-slate-500 mt-1">
              {'Add the declared goods value only when you need an e-way bill or compliance record.'}
            </p>
          </div>

          {/* BOOK-2: freight estimate, road km times the truck's rate card. The booking is blocked until it can be made. */}
          <div data-testid="ship-freight-estimate" className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-3 text-sm">
            {estimate.ok ? (
              <p className="text-slate-700 dark:text-slate-300">
                {`Estimated freight: about ${Math.round(estimate.km).toLocaleString('en-IN')} km, ${formatCurrency(estimate.amount)} at ${formatCurrency(estimate.ratePerKm)}/km (rate card). Tolls are not included. The price is confirmed after booking.`}
              </p>
            ) : (
              <p className="text-red-600 dark:text-red-400">
                {`${estimate.reason} Booking is blocked until the freight can be estimated.`}
              </p>
            )}
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full btn btn-primary py-4 text-lg font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin mr-2" />
                {'Booking shipment...'}
              </>
            ) : (
              <>
                <Truck className="w-5 h-5 mr-2" />
                {'Book Now'}
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  )
}
