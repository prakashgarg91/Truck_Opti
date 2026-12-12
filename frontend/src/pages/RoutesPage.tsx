import { useState, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLanguageStore } from '../stores/languageStore'
import { useAuthStore } from '../stores/authStore'
import { MapPin, Navigation, Clock, IndianRupee, Plus, X, Search, ChevronRight, Map as MapIcon, TrendingUp, Zap, Eye, Truck } from 'lucide-react'
import { routesSupabaseApi } from '../services/supabaseApi'
import { logger } from '../utils/logger'
import toast from 'react-hot-toast'
import { useSubscription } from '../hooks/useSubscription'
import MapViewWrapper from '../components/MapViewWrapper'
import { formatDistance, formatDuration, formatCurrency } from '../utils/formatters'
import { type RoadMatrix } from '../lib/routeOptimizer/distance'
import { loadPincodeTable, placeLocator, type PincodeTable } from '../lib/routeOptimizer/pincodes'
import { locateStops, orderStops, type OrderStopsResult } from '../lib/routeOptimizer/orderStops'
import { roadProviderFromEnv } from '../lib/routeOptimizer/roadProvider'
import { splitLoads, type SplitLoadsResult } from '../lib/routeOptimizer/splitLoads'
import { agencyLoadPlansApi, type TruckRow } from '../services/agencyLoadPlansApi'
import { useTruckCatalog } from '../lib/truckCatalog'
import { useVehicleTypes } from '../lib/vehicleLabels'
import { routeBookingDraft, routeCost, type RouteCost } from '../lib/routeBooking'

/** Shown beside every km and time figure so the estimate is never mistaken for a live road route. */
const ROUTE_ESTIMATE_NOTE = 'Estimated road distance (straight line x 1.3); live traffic and exact roads are not used'

/** BOOK-28: what a route cost is, shown wherever one is. */
const ROUTE_COST_NOTE = 'Estimate at the rate-card rate per km for the truck type. Tolls are not included. The booking price is confirmed later.'

/** The route's estimated cost, or a plain "not priced" when no rate-card rate applied. */
function costText(amount: number | string | null | undefined): string {
  const n = typeof amount === 'string' ? Number(amount) : amount
  return typeof n === 'number' && Number.isFinite(n) ? formatCurrency(n) : 'Not priced'
}

/** The saved fields for a route cost. Tolls and fuel are not estimated separately. */
function costFields(cost: RouteCost) {
  return {
    total_cost: cost.amount,
    toll_cost: null,
    fuel_cost: null,
    vehicle_type: cost.vehicleType,
    cost_rate_per_km: cost.amount === null ? null : cost.ratePerKm,
  }
}

/** Shown when the distances came from the owner's routing server (see docs/ROAD-ROUTING.md). */
const ROUTE_ROAD_NOTE = 'Road distance from your routing server. Live traffic is not used.'

/** The optimised order shown before saving. Cleared as soon as the form changes. */
interface OptimisedPreview {
  start: string
  returnToStart: boolean
  /** Non-blank destinations exactly as typed. Indices match OrderStopsResult. */
  names: string[]
  /** Which distances the figures use. 'estimate' is the straight-line x 1.3 fallback. */
  source: 'road' | 'estimate'
  result: OrderStopsResult
}

/**
 * A plan split across trucks by weight, shown before saving. Cleared as soon as the form changes.
 * Split plans always use the straight-line estimate (no road matrix), and say so.
 */
interface SplitPreview {
  start: string
  returnToStart: boolean
  /** Display label for every truck that was sent to splitLoads, by truck id. */
  truckLabels: Record<string, string>
  /** Picked trucks with a payload that received no stops. */
  unusedTruckIds: string[]
  result: SplitLoadsResult
  /** Trucks whose route is already saved (after a partial save), so a retry saves only the rest. */
  savedTruckIds: string[]
}

/** The user's fleet as read for split plans. */
interface FleetState {
  status: 'idle' | 'loading' | 'loaded' | 'error'
  trucks: TruckRow[]
}

function truckLabel(truck: TruckRow): string {
  return truck.vehicle_type ? `${truck.rc_number} (${truck.vehicle_type})` : truck.rc_number
}

function hasPayload(truck: TruckRow): boolean {
  return truck.payload_kg !== null && Number.isFinite(truck.payload_kg) && truck.payload_kg > 0
}

function formatKg(value: number): string {
  return `${Math.round(value).toLocaleString('en-IN')} kg`
}

/** Blank or non-numeric input becomes NaN, which splitLoads reports as a missing weight. */
function parseWeight(raw: string | undefined): number {
  const trimmed = (raw ?? '').trim()
  return trimmed === '' ? Number.NaN : Number(trimmed)
}

interface RouteType {
  id: string
  name: string
  start_location: string
  destinations: string[]
  total_distance: number
  total_time: number
  total_cost: number | null
  toll_cost: number | null
  fuel_cost: number | null
  status: string
  vehicle_type?: string | null
  cost_rate_per_km?: number | null
  waypoints?: unknown[]
}

export default function RoutesPage() {
  const { language } = useLanguageStore()
  const { user } = useAuthStore()
  const navigate = useNavigate()
  const truckCatalog = useTruckCatalog()
  const vehicleTypes = useVehicleTypes()
  // BOOK-28: the truck type a single route is priced for (rate card). Split routes use each truck's own type.
  const [routeVehicleType, setRouteVehicleType] = useState('eicher_14ft')
  // Booking goes through the customer booking form, which agency accounts do not use.
  const canBook = user?.role === 'user' || user?.role === 'admin'
  const { checkLimit, showUpgradePrompt } = useSubscription()
  const [routes, setRoutes] = useState<RouteType[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('all')
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [optimizing, setOptimizing] = useState(false)
  // True while split routes are being saved. The form is locked so no edit can clear the record of saved trucks.
  const [splitSaving, setSplitSaving] = useState(false)
  const [selectedRoute, setSelectedRoute] = useState<RouteType | null>(null)
  const [showRouteMap, setShowRouteMap] = useState(false)
  const [returnToStart, setReturnToStart] = useState(false)
  const [preview, setPreview] = useState<OptimisedPreview | null>(null)
  // Split across trucks (opt-in). Weights line up with formData.destinations by index.
  const [splitMode, setSplitMode] = useState(false)
  const [weights, setWeights] = useState<string[]>([''])
  const [fleet, setFleet] = useState<FleetState>({ status: 'idle', trucks: [] })
  const [selectedTruckIds, setSelectedTruckIds] = useState<string[]>([])
  const [splitPreview, setSplitPreview] = useState<SplitPreview | null>(null)
  // Road provider is created once per page session. Null when VITE_ROUTING_BASE_URL is not set.
  const roadProvider = useMemo(() => roadProviderFromEnv(), [])
  // Bumped whenever the preview is cleared, so a slow road request never shows a stale order.
  const previewRequest = useRef(0)
  // PIN code points are loaded only when a route is planned or shown, to keep the page light.
  // Until then (or if loading fails) stops are placed by known city names only.
  const [pincodeTable, setPincodeTable] = useState<PincodeTable | null>(null)
  const locate = useMemo(() => placeLocator(pincodeTable), [pincodeTable])

  const [formData, setFormData] = useState({
    name: '',
    start_location: '',
    destinations: [''],
    total_distance: 0,
    total_time: 0,
    total_cost: 0,
    toll_cost: 0,
    fuel_cost: 0,
    status: 'planned' as 'planned' | 'active' | 'completed'
  })

  useEffect(() => {
    document.title = 'Routes - TruckOpti'
  }, [language])

  useEffect(() => {
    fetchRoutes()
  }, [])

  useEffect(() => {
    if (pincodeTable || (!isModalOpen && !showRouteMap)) return
    let cancelled = false
    loadPincodeTable()
      .then((table) => {
        if (!cancelled) setPincodeTable(table)
      })
      .catch((error) => logger.error('PIN code table failed to load:', error))
    return () => {
      cancelled = true
    }
  }, [isModalOpen, showRouteMap, pincodeTable])

  const fetchRoutes = async () => {
    try {
      setLoading(true)
      const data = await routesSupabaseApi.getAll()
      // Parse destinations from JSON if stored as string
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- routesApi returns untyped DB rows
      const parsedRoutes = data.map((r: any) => ({
        ...r,
        destinations: typeof r.destinations === 'string' ? JSON.parse(r.destinations) : r.destinations || []
      }))
      setRoutes(parsedRoutes)
    } catch (error) {
      logger.error('Failed to fetch routes:', error)
      toast.error('Failed to load routes')
    } finally {
      setLoading(false)
    }
  }

  const clearPreview = () => {
    previewRequest.current++
    setPreview(null)
    setSplitPreview(null)
  }

  const loadFleet = async () => {
    setFleet({ status: 'loading', trucks: [] })
    try {
      const trucks = await agencyLoadPlansApi.listTrucks()
      setFleet({ status: 'loaded', trucks })
      // Picked by default: trucks with a payload that are switched on and not blocked for maintenance.
      setSelectedTruckIds(
        trucks.filter((t) => hasPayload(t) && t.is_available !== false && !t.maintenance_blocked).map((t) => t.id)
      )
    } catch (error) {
      logger.error('Trucks failed to load:', error)
      setFleet({ status: 'error', trucks: [] })
    }
  }

  const handleSplitModeChange = (checked: boolean) => {
    clearPreview()
    setSplitMode(checked)
    if (checked && fleet.status === 'idle') void loadFleet()
  }

  const handleWeightChange = (index: number, value: string) => {
    clearPreview()
    const next = [...weights]
    next[index] = value
    setWeights(next)
  }

  const handleTruckToggle = (truckId: string, checked: boolean) => {
    clearPreview()
    setSelectedTruckIds((ids) => (checked ? [...ids.filter((id) => id !== truckId), truckId] : ids.filter((id) => id !== truckId)))
  }

  const closeModal = () => {
    setIsModalOpen(false)
    clearPreview()
  }

  const handleAddDestination = () => {
    clearPreview()
    setFormData({ ...formData, destinations: [...formData.destinations, ''] })
    setWeights([...formData.destinations.map((_, i) => weights[i] ?? ''), ''])
  }

  const handleRemoveDestination = (index: number) => {
    clearPreview()
    const newDestinations = [...formData.destinations]
    newDestinations.splice(index, 1)
    setFormData({ ...formData, destinations: newDestinations })
    const newWeights = formData.destinations.map((_, i) => weights[i] ?? '')
    newWeights.splice(index, 1)
    setWeights(newWeights)
  }

  const handleDestinationChange = (index: number, value: string) => {
    clearPreview()
    const newDestinations = [...formData.destinations]
    newDestinations[index] = value
    setFormData({ ...formData, destinations: newDestinations })
  }

  const handleOptimize = async () => {
    // Check subscription limit before route optimization
    const allowed = await checkLimit('route_optimizations')
    if (!allowed) {
      showUpgradePrompt('route optimizations')
      return
    }

    const request = ++previewRequest.current
    try {
      setOptimizing(true)
      // Nothing is saved until the user confirms the preview.
      const names = formData.destinations.filter(d => d.trim() !== '')
      // Road distances are tried first when a routing server is configured. Any failure falls back
      // to the straight-line estimate, and the preview says which source was used.
      // Wait for the PIN code table (loaded once per session) so a preview is never built from city
      // names alone and then left saveable after PIN code points arrive. If it cannot load, stops
      // are placed by city names only, as before.
      const table =
        pincodeTable ??
        (await loadPincodeTable().catch((error: unknown) => {
          logger.error('PIN code table failed to load:', error)
          return null
        }))
      if (request !== previewRequest.current) return
      if (table && !pincodeTable) setPincodeTable(table)
      const locateNow = placeLocator(table)
      if (splitMode) {
        // Split plans use the straight-line estimate only; the preview says so.
        const rows = formData.destinations
          .map((name, i) => ({ name, weight: weights[i] }))
          .filter((row) => row.name.trim() !== '')
        const picked = fleet.trucks.filter((t) => selectedTruckIds.includes(t.id))
        const result = splitLoads({
          start: formData.start_location,
          stops: rows.map((row) => ({ name: row.name, weightKg: parseWeight(row.weight) })),
          trucks: picked.map((t) => ({ id: t.id, capacityKg: t.payload_kg })),
          returnToStart,
          locate: locateNow,
        })
        const usedOrIgnored = new Set([
          ...result.routes.map((r) => r.truckId),
          ...result.ignoredTrucks.map((t) => t.truckId),
        ])
        setSplitPreview({
          start: formData.start_location,
          returnToStart,
          truckLabels: Object.fromEntries(picked.map((t) => [t.id, truckLabel(t)])),
          unusedTruckIds: result.startLocated ? picked.filter((t) => !usedOrIgnored.has(t.id)).map((t) => t.id) : [],
          result,
          savedTruckIds: [],
        })
        return
      }
      let road: RoadMatrix | undefined
      let source: OptimisedPreview['source'] = 'estimate'
      const stops = locateStops(formData.start_location, names, locateNow)
      if (roadProvider && stops.startPoint && stops.points.length > 0) {
        const roadResult = await roadProvider.matrix([stops.startPoint, ...stops.points])
        if (roadResult.ok) {
          road = roadResult.matrix
          source = 'road'
        }
      }
      // The form changed while the road request was in flight: drop this result.
      if (request !== previewRequest.current) return
      setPreview({
        start: formData.start_location,
        returnToStart,
        names,
        source,
        result: orderStops({ start: formData.start_location, destinations: names, returnToStart, road, locate: locateNow }),
      })
    } catch (error) {
      logger.error('Optimization failed:', error)
      toast.error('Failed to optimise route. Please try again.')
    } finally {
      setOptimizing(false)
    }
  }

  const handleSaveOptimisedRoute = async () => {
    if (!preview || !preview.result.startLocated || preview.result.order.length === 0) return

    // Check subscription limit again before saving
    const allowed = await checkLimit('route_optimizations')
    if (!allowed) {
      showUpgradePrompt('route optimizations')
      return
    }

    const { start, returnToStart: roundTrip, names, result } = preview
    // Stops that could not be located are kept after the optimised stops so nothing typed is lost.
    // They add no km or time, because the estimate cannot place them.
    const destinations = [
      ...result.order.map(i => names[i]),
      ...result.unlocated.map(i => names[i]),
      ...(roundTrip ? [start] : []),
    ]
    const distance = result.optimisedKm
    const time = result.estimatedHours
    // BOOK-28: priced from the rate card of the chosen truck type, not a fixed per-km constant.
    const cost = routeCost(distance, routeVehicleType, truckCatalog)

    try {
      setOptimizing(true)
      await routesSupabaseApi.create({
        name: formData.name || 'Route to ' + destinations[destinations.length - 1],
        start_location: start,
        destinations,
        total_distance: distance,
        total_time: time,
        ...costFields(cost),
        status: 'planned',
        created_by: user?.id  // Required for RLS policy
      })

      closeModal()
      fetchRoutes()
    } catch (error) {
      logger.error('Optimization failed:', error)
      toast.error('Failed to save route. Please try again.')
    } finally {
      setOptimizing(false)
    }
  }

  const handleSaveSplitRoutes = async () => {
    if (!splitPreview) return
    const alreadySaved = splitPreview.savedTruckIds
    const pending = splitPreview.result.routes.filter((r) => !alreadySaved.includes(r.truckId))
    if (pending.length === 0) return

    // Same subscription check as a single route, once before saving.
    const allowed = await checkLimit('route_optimizations')
    if (!allowed) {
      showUpgradePrompt('route optimizations')
      return
    }

    const { start, returnToStart: roundTrip, truckLabels } = splitPreview
    const total = splitPreview.result.routes.length
    const saved = [...alreadySaved]
    let failedPart = ''
    try {
      setOptimizing(true)
      setSplitSaving(true)
      for (const route of pending) {
        const destinations = [...route.stops, ...(roundTrip ? [start] : [])]
        const distance = route.km
        // BOOK-28: each truck's route is priced from the rate card of that truck's type.
        const truck = fleet.trucks.find((t) => t.id === route.truckId)
        const cost = routeCost(distance, truck?.vehicle_type, truckCatalog)
        failedPart = truckLabels[route.truckId] ?? route.truckId
        await routesSupabaseApi.create({
          name: `${formData.name.trim() || 'Route'} - ${truckLabels[route.truckId] ?? route.truckId}`,
          start_location: start,
          destinations,
          total_distance: distance,
          total_time: route.estimatedHours,
          ...costFields(cost),
          status: 'planned',
          created_by: user?.id  // Required for RLS policy
        })
        saved.push(route.truckId)
      }

      closeModal()
      fetchRoutes()
    } catch (error) {
      logger.error('Saving split routes failed:', error)
      // Keep the preview and remember what was saved, so trying again does not save a route twice.
      setSplitPreview((current) => (current ? { ...current, savedTruckIds: saved } : current))
      if (saved.length > alreadySaved.length) fetchRoutes()
      toast.error(
        saved.length > 0
          ? `Saved ${saved.length} of ${total} routes. Could not save the route for ${failedPart}. Try again to save the rest.`
          : `Could not save the route for ${failedPart}. Please try again.`
      )
    } finally {
      setSplitSaving(false)
      setOptimizing(false)
    }
  }

  const handleViewRouteMap = (route: RouteType) => {
    setSelectedRoute(route)
    setShowRouteMap(true)
  }

  // Generate map markers and routes for the selected route
  const routeMapData = useMemo(() => {
    if (!selectedRoute) return { markers: [], routes: [] }

    const allLocations = [selectedRoute.start_location, ...selectedRoute.destinations]
    const markers = []
    const routePoints: [number, number][] = []

    for (let i = 0; i < allLocations.length; i++) {
      const location = allLocations[i]
      const point = locate(location)
      const coords: [number, number] | null = point ? [point.lat, point.lng] : null

      if (coords) {
        routePoints.push(coords)
        markers.push({
          id: `stop-${i}`,
          position: coords,
          label: location,
          type: i === 0 ? 'start' as const : i === allLocations.length - 1 ? 'end' as const : 'waypoint' as const,
          popupContent: (
            <div className="space-y-1">
              <p className="text-sm text-slate-600">
                {i === 0 ? 'Starting Point' : i === allLocations.length - 1 ? 'Destination' : `Stop ${i}`}
              </p>
              {i > 0 && (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  ~{Math.round(selectedRoute.total_distance / (allLocations.length - 1))} km from previous
                </p>
              )}
            </div>
          )
        })
      }
    }

    return {
      markers,
      routes: routePoints.length > 1 ? [{ points: routePoints, color: '#3b82f6', weight: 4 }] : []
    }
  }, [selectedRoute, locate])

  const fleetWithPayload = fleet.trucks.filter(hasPayload)
  const pickedWithPayload = fleet.trucks.filter((t) => hasPayload(t) && selectedTruckIds.includes(t.id))
  const splitReady = fleet.status === 'loaded' && pickedWithPayload.length > 0
  const splitRoutesToSave = splitPreview
    ? splitPreview.result.routes.filter((r) => !splitPreview.savedTruckIds.includes(r.truckId)).length
    : 0

  const filteredRoutes = filter === 'all'
    ? routes
    : routes.filter(r => r.status === filter)

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-6 pb-8 md:pb-12">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Routes
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">
            Route planning with distance estimates
          </p>
        </div>
        <button
          onClick={() => setIsModalOpen(true)}
          className="bg-primary-600 hover:bg-primary-700 text-white px-4 py-2.5 rounded-xl shadow-lg shadow-primary-600/20 flex items-center gap-2 transition-all"
        >
          <Plus className="w-5 h-5" />
          <span>New Route</span>
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex gap-2 overflow-x-auto pb-2 no-scrollbar">
        {['all', 'active', 'planned', 'completed'].map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-5 py-2 rounded-full text-sm font-semibold whitespace-nowrap transition-all ${filter === f
              ? 'bg-primary-600 text-white shadow-md shadow-primary-600/20'
              : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
              }`}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      {/* Route Map View (when route selected) */}
      {showRouteMap && selectedRoute && (
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-200 dark:border-slate-700 shadow-lg">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white">{selectedRoute.name}</h3>
              <p className="text-sm text-slate-500">
                {selectedRoute.start_location} → {selectedRoute.destinations[selectedRoute.destinations.length - 1]}
              </p>
            </div>
            <button aria-label="Close route map"
              onClick={() => setShowRouteMap(false)}
              className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <MapViewWrapper
            markers={routeMapData.markers}
            routes={routeMapData.routes}
            height="350px"
            zoom={6}
            showFullscreen={true}
          />
          {pincodeTable && (
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{pincodeTable.credit}</p>
          )}

          {/* Distance Labels */}
          <div className="mt-4 flex flex-wrap gap-2">
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 dark:bg-slate-900 rounded-lg text-xs">
              <TrendingUp className="w-3 h-3 text-slate-400" />
              <span className="text-slate-600 dark:text-slate-300">Total: {formatDistance(selectedRoute.total_distance)}</span>
            </div>
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 dark:bg-slate-900 rounded-lg text-xs">
              <Clock className="w-3 h-3 text-slate-400" />
              <span className="text-slate-600 dark:text-slate-300">Est. Time: {formatDuration(selectedRoute.total_time)}</span>
            </div>
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 dark:bg-slate-900 rounded-lg text-xs">
              <IndianRupee className="w-3 h-3 text-slate-400" />
              <span className="text-slate-600 dark:text-slate-300">Cost: {costText(selectedRoute.total_cost)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Route Cards */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-12 space-y-4">
          <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-slate-500">Fetching routes...</p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredRoutes.length === 0 ? (
            <div className="text-center py-12 bg-white dark:bg-slate-800 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700">
              <MapIcon className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-500">No routes found. Create your first optimized route!</p>
            </div>
          ) : (
            filteredRoutes.map((route) => (
              <div key={route.id} className="bg-white dark:bg-slate-800 rounded-2xl p-5 border border-slate-200 dark:border-slate-700 shadow-sm hover:shadow-md transition-all group">
                <div className="flex items-start justify-between mb-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-slate-900 dark:text-white text-lg">
                        {route.name || `Route #${route.id.slice(0, 8)}`}
                      </h3>
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${route.status === 'active' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30' :
                        route.status === 'planned' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30' :
                          'bg-blue-100 text-blue-700 dark:bg-blue-900/30'
                        }`}>
                        {route.status}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 mt-2 text-sm text-slate-500 dark:text-slate-400">
                      <div className="w-2 h-2 rounded-full bg-primary-500" />
                      <span className="font-medium">{route.start_location}</span>
                      <ChevronRight className="w-4 h-4" />
                      <span className="font-medium">{route.destinations[route.destinations.length - 1]}</span>
                    </div>
                    {route.destinations.length > 1 && (
                      <div className="flex items-center gap-1 mt-1 text-xs text-slate-600 dark:text-slate-400">
                        <span>Via: {route.destinations.slice(0, -1).join(', ')}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleViewRouteMap(route)}
                      className="p-2 bg-slate-50 dark:bg-slate-900 rounded-xl hover:bg-primary-50 dark:hover:bg-primary-900/20 transition-colors"
                      title="View on Map"
                    >
                      <Eye className="w-5 h-5 text-primary-500" />
                    </button>
                    <div className="p-2 bg-slate-50 dark:bg-slate-900 rounded-xl group-hover:bg-primary-50 dark:group-hover:bg-primary-900/20 transition-colors">
                      <Navigation className="w-5 h-5 text-primary-500" />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-100 dark:border-slate-700">
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold flex items-center gap-1">
                      <TrendingUp className="w-3 h-3" /> Distance
                    </p>
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200">{formatDistance(route.total_distance)}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Duration
                    </p>
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200">{formatDuration(route.total_time)}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase text-slate-600 dark:text-slate-400 font-bold flex items-center gap-1">
                      <IndianRupee className="w-3 h-3" /> Est. Cost
                    </p>
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200" title={ROUTE_COST_NOTE}>{costText(route.total_cost)}</p>
                    {route.cost_rate_per_km != null && Number(route.cost_rate_per_km) > 0 && (
                      <p className="text-[10px] text-slate-500 dark:text-slate-400">at {formatCurrency(Number(route.cost_rate_per_km))}/km rate card</p>
                    )}
                  </div>
                </div>
                {canBook && routeBookingDraft(route) && (
                  <div className="pt-4 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        const fromRoute = routeBookingDraft(route)
                        if (fromRoute) navigate('/booking/new', { state: { fromRoute } })
                      }}
                      className="min-h-[44px] px-4 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-sm font-semibold flex items-center gap-2"
                    >
                      <Truck className="w-4 h-4" />
                      Book this route
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* New Route Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-800 w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden animate-scale-in max-h-[90vh] flex flex-col">
            <div className="p-6 border-b border-slate-100 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold">Optimize New Route</h2>
                <p className="text-xs text-slate-500">Enter locations to find the best path</p>
              </div>
              <button aria-label="Close route dialog" onClick={closeModal} disabled={splitSaving} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full">
                <X className="w-5 h-5" />
              </button>
            </div>

            <fieldset disabled={splitSaving} className="p-6 space-y-6 overflow-y-auto flex-1 min-w-0 border-0 m-0">
              <div>
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-300 mb-2">Route Name</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl focus:ring-2 focus:ring-primary-500 outline-none"
                  placeholder="e.g. Mumbai to Pune Delivery"
                />
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-300 mb-2 flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-emerald-500" />
                  Starting Point
                </label>
                <div className="relative">
                  <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input
                    type="text"
                    value={formData.start_location}
                    onChange={(e) => {
                      clearPreview()
                      setFormData({ ...formData, start_location: e.target.value })
                    }}
                    className="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl focus:ring-2 focus:ring-primary-500 outline-none"
                    placeholder="City or PIN code, e.g. Okhla 110020"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={returnToStart}
                  onChange={(e) => {
                    clearPreview()
                    setReturnToStart(e.target.checked)
                  }}
                  className="w-4 h-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                Return to starting point
              </label>

              {!splitMode && (
                <div>
                  <label htmlFor="route-vehicle-type" className="block text-sm font-bold text-slate-700 dark:text-slate-300 mb-2">
                    Truck type
                  </label>
                  <select
                    id="route-vehicle-type"
                    value={routeVehicleType}
                    onChange={(e) => setRouteVehicleType(e.target.value)}
                    aria-describedby="route-vehicle-type-help"
                    className="w-full min-h-[44px] px-4 py-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl focus:ring-2 focus:ring-primary-500 outline-none text-sm"
                  >
                    {vehicleTypes.map((v) => (
                      <option key={v.code} value={v.code}>{v.label}</option>
                    ))}
                  </select>
                  <p id="route-vehicle-type-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    The cost uses this truck type's rate card per km. Tolls are not included.
                  </p>
                </div>
              )}

              <div>
                <label className="flex items-center gap-2 min-h-[44px] text-sm text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={splitMode}
                    onChange={(e) => handleSplitModeChange(e.target.checked)}
                    aria-describedby="route-split-help"
                    className="w-4 h-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                  />
                  Split across trucks
                </label>
                <p id="route-split-help" className="text-xs text-slate-500 dark:text-slate-400">
                  Give each stop a weight and pick trucks. Stops are shared out by weight, heaviest first, and each truck gets its own route.
                </p>
              </div>

              <div className="space-y-3">
                <label className="block text-sm font-bold text-slate-700 dark:text-slate-300 mb-2 flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-primary-500" />
                  Destinations
                </label>
                {formData.destinations.map((dest, index) => (
                  <div key={index} className="flex gap-2 animate-fade-in">
                    <div className="relative flex-1">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                      <input
                        type="text"
                        value={dest}
                        onChange={(e) => handleDestinationChange(index, e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-sm"
                        placeholder={`Destination ${index + 1}`}
                      />
                    </div>
                    {splitMode && (
                      <div className="w-28 shrink-0">
                        <label htmlFor={`route-weight-${index}`} className="sr-only">
                          Weight for destination {index + 1} in kg
                        </label>
                        <input
                          id={`route-weight-${index}`}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          value={weights[index] ?? ''}
                          onChange={(e) => handleWeightChange(index, e.target.value)}
                          className="w-full min-h-[44px] px-3 py-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 outline-none text-sm"
                          placeholder="kg"
                        />
                      </div>
                    )}
                    {formData.destinations.length > 1 && (
                      <button aria-label={`Remove destination ${index + 1}`}
                        onClick={() => handleRemoveDestination(index)}
                        className="p-2.5 text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-xl transition-all"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    )}
                  </div>
                ))}
                <button
                  onClick={handleAddDestination}
                  className="w-full py-2.5 border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl text-slate-500 text-sm font-medium hover:border-primary-500 hover:text-primary-500 transition-all flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Add Another Stop
                </button>
                {pincodeTable && (
                  <p className="text-xs text-slate-500 dark:text-slate-400" data-testid="pincode-credit">
                    {pincodeTable.credit}
                  </p>
                )}
              </div>

              {splitMode && (
                <fieldset className="space-y-2">
                  <legend className="block text-sm font-bold text-slate-700 dark:text-slate-300 mb-2">Trucks</legend>
                  {fleet.status === 'loading' && (
                    <p role="status" className="text-sm text-slate-600 dark:text-slate-300">Loading your trucks...</p>
                  )}
                  {fleet.status === 'error' && (
                    <div role="alert" className="flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
                      <span>Could not load your trucks.</span>
                      <button
                        type="button"
                        onClick={() => void loadFleet()}
                        className="min-h-[44px] px-4 border border-slate-200 dark:border-slate-700 rounded-xl font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                      >
                        Try again
                      </button>
                    </div>
                  )}
                  {fleet.status === 'loaded' && fleetWithPayload.length === 0 && (
                    <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
                      {fleet.trucks.length === 0
                        ? 'No trucks found in your fleet. Add trucks with their payload (kg) on the Fleet page to split a plan.'
                        : 'None of your trucks has a payload (kg) recorded, so the plan cannot be split. Add the payload on the Fleet page, then try again.'}
                    </p>
                  )}
                  {fleet.status === 'loaded' &&
                    fleet.trucks.map((truck) => {
                      const notes = [
                        hasPayload(truck) ? `payload ${formatKg(truck.payload_kg as number)}` : 'no payload recorded',
                        ...(truck.is_available === false ? ['switched off'] : []),
                        ...(truck.maintenance_blocked ? ['blocked for maintenance'] : []),
                      ]
                      return (
                        <label
                          key={truck.id}
                          className="flex items-center gap-3 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200"
                        >
                          <input
                            type="checkbox"
                            checked={selectedTruckIds.includes(truck.id)}
                            onChange={(e) => handleTruckToggle(truck.id, e.target.checked)}
                            className="w-4 h-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                          />
                          <span className="flex-1">
                            <span className="font-semibold">{truckLabel(truck)}</span>
                            <span className="block text-xs text-slate-500 dark:text-slate-400">{notes.join(', ')}</span>
                          </span>
                        </label>
                      )
                    })}
                  {fleet.status === 'loaded' && fleetWithPayload.length > 0 && pickedWithPayload.length === 0 && (
                    <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
                      Pick at least one truck with a payload to split the plan.
                    </p>
                  )}
                </fieldset>
              )}
            </fieldset>

            {preview && (
              <div className="px-6 pt-6 space-y-4 shrink-0 max-h-[40vh] overflow-y-auto" aria-live="polite">
                {!preview.result.startLocated ? (
                  <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                    Starting point not recognised. Add its 6-digit PIN code or a major city name, for example "Okhla 110020" or "Mumbai".
                  </p>
                ) : preview.result.order.length === 0 ? (
                  <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                    None of the destinations could be located. Add each stop's 6-digit PIN code or a major city name.
                  </p>
                ) : (
                  <>
                    <div>
                      <p className="text-sm text-slate-600 dark:text-slate-300">
                        Start: <span className="font-semibold">{preview.start}</span>
                      </p>
                      <h3 className="mt-2 text-sm font-bold text-slate-700 dark:text-slate-300">Optimised order</h3>
                      <ol className="mt-1 space-y-1 list-decimal list-inside text-sm text-slate-700 dark:text-slate-200">
                        {preview.result.order.map((i) => (
                          <li key={i}>{preview.names[i]}</li>
                        ))}
                      </ol>
                      {preview.returnToStart && (
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Return to: {preview.start}</p>
                      )}
                    </div>

                    <dl className="grid grid-cols-3 gap-2 text-xs">
                      <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900">
                        <dt className="text-slate-500 dark:text-slate-400">Typed order</dt>
                        <dd className="font-bold text-slate-700 dark:text-slate-200">{formatDistance(preview.result.typedKm)}</dd>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900">
                        <dt className="text-slate-500 dark:text-slate-400">Optimised</dt>
                        <dd className="font-bold text-slate-700 dark:text-slate-200">{formatDistance(preview.result.optimisedKm)}</dd>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900">
                        <dt className="text-slate-500 dark:text-slate-400">Saved</dt>
                        <dd className="font-bold text-emerald-700 dark:text-emerald-400">{formatDistance(preview.result.savedKm)}</dd>
                      </div>
                    </dl>

                    <p className="text-sm text-slate-700 dark:text-slate-200">
                      {preview.result.savedKm > 0
                        ? 'Shorter than the order you typed by ' + formatDistance(preview.result.savedKm) + '.'
                        : 'No shorter order found. The order you typed is already the best estimate.'}
                    </p>
                    <p className="text-sm text-slate-700 dark:text-slate-200 flex items-center gap-2">
                      <Clock className="w-4 h-4 text-slate-400" />
                      Estimated time: {formatDuration(preview.result.estimatedHours)}
                    </p>
                    <p className="text-sm text-slate-700 dark:text-slate-200 flex items-center gap-2" title={ROUTE_COST_NOTE}>
                      <IndianRupee className="w-4 h-4 text-slate-400" />
                      Estimated cost: {costText(routeCost(preview.result.optimisedKm, routeVehicleType, truckCatalog).amount)}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {preview.source === 'road' ? ROUTE_ROAD_NOTE : ROUTE_ESTIMATE_NOTE}
                    </p>

                    {preview.result.unlocated.length > 0 && (
                      <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
                        Could not locate: {preview.result.unlocated.map((i) => preview.names[i]).join(', ')}. They are added at the end of the route and are not included in the km or time.
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            {splitPreview && (
              <div className="px-6 pt-6 space-y-4 shrink-0 max-h-[40vh] overflow-y-auto" aria-live="polite">
                {!splitPreview.result.startLocated ? (
                  <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                    Starting point not recognised. Add its 6-digit PIN code or a major city name, for example "Okhla 110020" or "Mumbai".
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      Start: <span className="font-semibold">{splitPreview.start}</span>
                    </p>
                    {splitPreview.result.routes.length === 0 && (
                      <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                        No stop could be put on a truck. See the reasons below.
                      </p>
                    )}
                    {splitPreview.result.routes.map((route) => {
                      const label = splitPreview.truckLabels[route.truckId] ?? route.truckId
                      const isSaved = splitPreview.savedTruckIds.includes(route.truckId)
                      return (
                        <section
                          key={route.truckId}
                          aria-label={`Route for ${label}`}
                          data-testid="split-truck-route"
                          className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">{label}</h3>
                            {isSaved && (
                              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Saved</span>
                            )}
                          </div>
                          <p className="text-sm text-slate-600 dark:text-slate-300">
                            Load: {formatKg(route.loadKg)} of {formatKg(route.capacityKg)}
                          </p>
                          <ol className="space-y-1 list-decimal list-inside text-sm text-slate-700 dark:text-slate-200">
                            {route.stopIndices.map((stopIndex, k) => (
                              <li key={stopIndex}>{route.stops[k]}</li>
                            ))}
                          </ol>
                          {splitPreview.returnToStart && (
                            <p className="text-sm text-slate-600 dark:text-slate-300">Return to: {splitPreview.start}</p>
                          )}
                          <dl className="grid grid-cols-2 gap-2 text-xs">
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900">
                              <dt className="text-slate-500 dark:text-slate-400">Distance</dt>
                              <dd className="font-bold text-slate-700 dark:text-slate-200">{formatDistance(route.km)}</dd>
                            </div>
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900">
                              <dt className="text-slate-500 dark:text-slate-400">Estimated time</dt>
                              <dd className="font-bold text-slate-700 dark:text-slate-200">{formatDuration(route.estimatedHours)}</dd>
                            </div>
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900 col-span-2" title={ROUTE_COST_NOTE}>
                              <dt className="text-slate-500 dark:text-slate-400">Estimated cost (rate card)</dt>
                              <dd className="font-bold text-slate-700 dark:text-slate-200">
                                {costText(routeCost(route.km, fleet.trucks.find((t) => t.id === route.truckId)?.vehicle_type, truckCatalog).amount)}
                              </dd>
                            </div>
                          </dl>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{ROUTE_ESTIMATE_NOTE}</p>
                        </section>
                      )
                    })}
                  </>
                )}

                {splitPreview.result.unassigned.length > 0 && (
                  <div role="status" className="text-sm text-amber-700 dark:text-amber-300">
                    <h3 className="font-bold">Not on any truck (these stops are not saved)</h3>
                    <ul className="mt-1 space-y-1 list-disc list-inside" data-testid="split-unassigned">
                      {splitPreview.result.unassigned.map((stop) => (
                        <li key={stop.index}>
                          {stop.name}
                          {Number.isFinite(stop.weightKg) ? ` (${formatKg(stop.weightKg)})` : ''}: {stop.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(splitPreview.result.ignoredTrucks.length > 0 || splitPreview.unusedTruckIds.length > 0) && (
                  <div className="text-sm text-slate-600 dark:text-slate-300">
                    <h3 className="font-bold">Trucks not used</h3>
                    <ul className="mt-1 space-y-1 list-disc list-inside" data-testid="split-ignored-trucks">
                      {splitPreview.result.ignoredTrucks.map((truck) => (
                        <li key={truck.truckId}>
                          {splitPreview.truckLabels[truck.truckId] ?? truck.truckId}: {truck.reason}
                        </li>
                      ))}
                      {splitPreview.unusedTruckIds.map((truckId) => (
                        <li key={truckId}>
                          {splitPreview.truckLabels[truckId] ?? truckId}: not needed for these stops
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <div className="p-6 bg-slate-50 dark:bg-slate-900/50 flex gap-3">
              <button
                onClick={closeModal}
                disabled={splitSaving}
                className="flex-1 px-4 py-3 border border-slate-200 dark:border-slate-700 rounded-2xl font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-all"
              >
                Cancel
              </button>
              {splitMode ? (
                splitRoutesToSave > 0 ? (
                  <button
                    onClick={handleSaveSplitRoutes}
                    disabled={optimizing}
                    className="flex-[2] px-4 py-3 bg-primary-600 text-white rounded-2xl font-bold hover:bg-primary-700 shadow-lg shadow-primary-600/20 flex items-center justify-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {optimizing ? (
                      <>
                        <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        Saving...
                      </>
                    ) : splitRoutesToSave === 1 ? (
                      'Save 1 route'
                    ) : (
                      `Save ${splitRoutesToSave} routes`
                    )}
                  </button>
                ) : (
                  <button
                    onClick={handleOptimize}
                    disabled={optimizing || !splitReady || !formData.start_location || formData.destinations.every(d => !d)}
                    className="flex-[2] px-4 py-3 bg-primary-600 text-white rounded-2xl font-bold hover:bg-primary-700 shadow-lg shadow-primary-600/20 flex items-center justify-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {optimizing ? (
                      <>
                        <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        Planning...
                      </>
                    ) : (
                      <>
                        <Zap className="w-5 h-5 fill-current" />
                        Plan routes per truck
                      </>
                    )}
                  </button>
                )
              ) : preview && preview.result.startLocated && preview.result.order.length > 0 ? (
                <button
                  onClick={handleSaveOptimisedRoute}
                  disabled={optimizing}
                  className="flex-[2] px-4 py-3 bg-primary-600 text-white rounded-2xl font-bold hover:bg-primary-700 shadow-lg shadow-primary-600/20 flex items-center justify-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {optimizing ? (
                    <>
                      <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Saving...
                    </>
                  ) : (
                    'Save optimised route'
                  )}
                </button>
              ) : (
                <button
                  onClick={handleOptimize}
                  disabled={optimizing || !formData.start_location || formData.destinations.every(d => !d)}
                  className="flex-[2] px-4 py-3 bg-primary-600 text-white rounded-2xl font-bold hover:bg-primary-700 shadow-lg shadow-primary-600/20 flex items-center justify-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {optimizing ? (
                    <>
                      <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Optimizing...
                    </>
                  ) : (
                    <>
                      <Zap className="w-5 h-5 fill-current" />
                      Generate Best Route
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
