import { useState, useEffect, useCallback } from 'react'
import {
  Power, Truck, Star, TrendingUp, Clock,
  CheckCircle2, XCircle, AlertTriangle,
  Wallet, Navigation, Mail, RefreshCw, UserCircle, X, IndianRupee, FileText
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import { driverDashboardApi, driverEarningsApi, driverSupabaseApi, type WithdrawBasis } from '../services/supabaseApi'
import { SUPPORT_EMAIL } from '../config/support'
import { useAuthStore } from '../stores/authStore'
import { useLanguageStore } from '../stores/languageStore'
import { useNavigate } from 'react-router-dom'
import { formatCurrency } from '../utils/formatters'
import { FREIGHT_PENDING_LABEL, formatFreight, freightAmount, shipmentFreight } from '../lib/freight'
import { indiaCalendarDate } from '../lib/indiaDate'
import { UserFacingError, toUserFacingErrorMessage } from '../utils/userFacingError'
import toast from 'react-hot-toast'
import { vehicleTypeLabel } from '../lib/vehicleLabels'
import { useTruckCatalog } from '../lib/truckCatalog'

interface DriverRecord {
  id: string
  full_name: string
  phone: string
  vehicle_type: string
  home_city: string
  status: 'pending' | 'approved' | 'rejected' | 'suspended'
  rating: number
  total_trips: number
  is_online: boolean
  active_job_id: string | null
  created_at: string
}

interface JobOffer {
  id: string
  shipment_id: string
  offered_at: string
  expires_at: string
  status: string
  shipments?: {
    origin: string
    destination: string
    total_weight: number
    estimated_cost: number
  }
}

interface TripHistory {
  id: string
  offered_at: string
  responded_at: string | null
  delivered_at: string | null
  status: string
  estimated_fare: number
  shipments?: {
    origin: string
    destination: string
    estimated_cost: number
  }
}

/** Shared keyboard-focus styling so every interactive control shows a visible ring (05bf2a23 a11y refresh). */
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

/** Status chips pair an icon with the label so status is never color alone (05bf2a23 refresh). */
const TRIP_STATUS_CHIPS: Record<string, { icon: typeof CheckCircle2; classes: string }> = {
  accepted: { icon: CheckCircle2, classes: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  delivered: { icon: CheckCircle2, classes: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  declined: { icon: XCircle, classes: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
  expired: { icon: Clock, classes: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400' },
}

function normalizeShipmentSummary(shipment: Record<string, unknown> | null | undefined) {
  if (!shipment) return undefined

  return {
    origin: typeof shipment.origin === 'string' ? shipment.origin : '—',
    destination: typeof shipment.destination === 'string' ? shipment.destination : '—',
    total_weight: Number(shipment.total_weight ?? 0),
    // A pre-#104 goods value is not freight: shipmentFreight reads it as not yet priced (0 here).
    estimated_cost: shipmentFreight(shipment) ?? 0,
  }
}

function getCountdownFromExpiry(expiresAt: string | null | undefined) {
  if (!expiresAt) return 0

  const remainingMs = new Date(expiresAt).getTime() - Date.now()
  return Math.max(0, Math.ceil(remainingMs / 1000))
}

// OPS-15: agency offers can stay open for 24 hours. Past two minutes the time left reads as hours and
// minutes, and the driver may put the offer aside and come back to it.
const LONG_OFFER_SECONDS = 120

function formatTimeLeft(seconds: number): string {
  if (seconds < LONG_OFFER_SECONDS) return String(seconds)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}

function timeLeftLabel(seconds: number): string {
  if (seconds < LONG_OFFER_SECONDS) return `${seconds} seconds left to respond`
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const minutePart = `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  return hours > 0
    ? `${hours} ${hours === 1 ? 'hour' : 'hours'} ${minutePart} left to respond`
    : `${minutePart} left to respond`
}

/** Readable labels for the trip status chip; never show the raw status code. */
const TRIP_STATUS_LABELS: Record<string, string> = {
  pending: 'Offered',
  accepted: 'Accepted',
  pickup_arrived: 'At pickup',
  in_transit: 'In transit',
  delivery_arrived: 'At destination',
  delivered: 'Delivered',
  declined: 'Declined',
  expired: 'Expired',
  cancelled: 'Cancelled',
}

function tripStatusLabel(status: string): string {
  return TRIP_STATUS_LABELS[status] ?? 'Updated'
}

export default function DriverDashboardPage() {
  // Loads the cloud truck catalog once and re-renders when it arrives, so labels and payloads use it.
  useTruckCatalog()
  useEffect(() => {
    document.title = 'Driver Dashboard - TruckOpti'
  }, [])
  const { user } = useAuthStore()
  // AUTH-7: onboarding status banners follow the driver's language choice.
  const { t } = useLanguageStore()
  const navigate = useNavigate()
  const [driver, setDriver] = useState<DriverRecord | null>(null)
  const [loading, setLoading] = useState(true)
  // 05bf2a23 refresh: a failed profile load is surfaced as its own error state
  // with Retry instead of masquerading as "No Driver Profile Found".
  const [loadError, setLoadError] = useState(false)
  const [togglingOnline, setTogglingOnline] = useState(false)
  const [incomingJob, setIncomingJob] = useState<JobOffer | null>(null)
  const [countdown, setCountdown] = useState(30)
  // OPS-15: the offer the driver chose to decide on later; it stays reachable from the dashboard.
  const [deferredOfferId, setDeferredOfferId] = useState<string | null>(null)
  const [tripHistory, setTripHistory] = useState<TripHistory[]>([])
  const [todayEarnings, setTodayEarnings] = useState(0)
  const [todayTrips, setTodayTrips] = useState(0)
  const [respondingJob, setRespondingJob] = useState(false)
  // What may be withdrawn now, from the server (driver_withdrawable, OPS-10). The database refuses more.
  const [walletBalance, setWalletBalance] = useState(0)
  const [withdrawBasis, setWithdrawBasis] = useState<WithdrawBasis>('trips')
  const [totalEarned, setTotalEarned] = useState(0)
  // The wallet numbers come from the complete balance snapshot (all delivered
  // trips and all payouts), not from the 10-trip recent list. When that read
  // fails the numbers are hidden instead of guessed.
  const [balanceUnavailable, setBalanceUnavailable] = useState(false)
  const [completedTrips, setCompletedTrips] = useState<TripHistory[]>([])
  const [showWithdrawalModal, setShowWithdrawalModal] = useState(false)
  const [withdrawalAmount, setWithdrawalAmount] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const [payoutHistory, setPayoutHistory] = useState<{ id: string, amount: number, status: string, requested_at: string }[]>([])

  const fetchIncomingJob = useCallback(async (jobOfferId: string): Promise<JobOffer | null> => {
    const data = await driverDashboardApi.getIncomingJobById(jobOfferId)
    if (!data) {
      return null
    }

    const shipment = Array.isArray(data.shipments) ? data.shipments[0] : data.shipments
    const row = data

    return {
      id: String(row.id || ''),
      shipment_id: String(row.shipment_id || ''),
      offered_at: String(row.offered_at || ''),
      expires_at: String(row.expires_at || ''),
      status: String(row.status || ''),
      shipments: normalizeShipmentSummary(shipment as Record<string, unknown> | null | undefined),
    }
  }, [])

  const loadPendingOffer = useCallback(async (driverId: string): Promise<JobOffer | null> => {
    const data = await driverDashboardApi.getPendingOffer(driverId)
    if (!data) {
      return null
    }

    const shipment = Array.isArray(data.shipments) ? data.shipments[0] : data.shipments
    const row = data

    return {
      id: String(row.id || ''),
      shipment_id: String(row.shipment_id || ''),
      offered_at: String(row.offered_at || ''),
      expires_at: String(row.expires_at || ''),
      status: String(row.status || ''),
      shipments: normalizeShipmentSummary(shipment as Record<string, unknown> | null | undefined),
    }
  }, [])

  const showIncomingOffer = useCallback((jobOffer: JobOffer | null) => {
    if (!jobOffer) {
      setIncomingJob(null)
      setCountdown(0)
      return
    }

    setIncomingJob(jobOffer)
    setCountdown(getCountdownFromExpiry(jobOffer.expires_at))
  }, [])

  const fetchDriver = useCallback(async () => {
    if (!user?.id) return
    try {
      const data = await driverSupabaseApi.getByUserId(user.id)
      setDriver(data as DriverRecord | null)
      setLoadError(false)
    } catch (_error) {
      setLoadError(true)
      toast.error('Failed to load driver profile')
    }
    setLoading(false)
  }, [user?.id])

  const retryLoad = () => {
    setLoadError(false)
    setLoading(true)
    void fetchDriver()
  }

  const fetchHistory = useCallback(async (driverId: string) => {
    try {
      const data = await driverDashboardApi.getTripHistory(driverId)
      const rawData: TripHistory[] = (data ?? []).map((job: Record<string, unknown>) => {
        const shipment = Array.isArray(job.shipments) ? job.shipments[0] : job.shipments
        const normalizedShipment = normalizeShipmentSummary(shipment as Record<string, unknown> | null | undefined)

        return {
          id: job.id as string,
          offered_at: job.offered_at as string,
          responded_at: (job.responded_at as string | null) ?? null,
          delivered_at: (job.delivered_at as string | null) ?? null,
          status: job.status as string,
          estimated_fare: normalizedShipment?.estimated_cost ?? 0,
          shipments: normalizedShipment
            ? {
              origin: normalizedShipment.origin,
              destination: normalizedShipment.destination,
              estimated_cost: normalizedShipment.estimated_cost,
            }
            : undefined,
        }
      })

      setTripHistory(rawData)

      // Count today's delivered trips (delivered_at only — not offered/responded dates).
      // "Today" is the India calendar day, the same day the driver sees on their clock.
      const today = indiaCalendarDate(new Date())
      const delivered = rawData.filter((j: TripHistory) => j.status === 'delivered')
      const todayDelivered = delivered.filter(
        (j: TripHistory) => !!j.delivered_at && indiaCalendarDate(j.delivered_at) === today
      )
      setTodayTrips(todayDelivered.length)
      setTodayEarnings(todayDelivered.reduce((sum: number, j: TripHistory) => sum + j.estimated_fare, 0))

      setCompletedTrips(delivered.slice(0, 5))

      const payouts = await driverDashboardApi.getPayoutHistory(driverId)
      setPayoutHistory(payouts || [])
    } catch (_error) {
      toast.error('Failed to load trip history')
    }

    // Complete aggregate (no row limits) shared with the Earnings page. The amount
    // to withdraw comes from the server: closed pay for an agency's driver, the
    // customer-quote estimate (labelled as such) for a marketplace driver.
    try {
      const snapshot = await driverEarningsApi.getBalanceSnapshot(driverId)
      setTotalEarned(snapshot.totalDelivered)
      setWalletBalance(snapshot.available)
      setWithdrawBasis(snapshot.basis)
      setBalanceUnavailable(false)
    } catch (_error) {
      setBalanceUnavailable(true)
    }
  }, [])

  const handleWithdrawal = async () => {
    if (!driver?.id) return
    const amount = parseFloat(withdrawalAmount)
    if (isNaN(amount) || amount <= 0) {
      toast.error('Please enter a valid amount')
      return
    }
    if (balanceUnavailable) {
      toast.error('Your amount could not be checked. Please try again later.')
      return
    }
    if (amount > walletBalance) {
      toast.error('Amount exceeds available balance')
      return
    }
    setWithdrawing(true)
    try {
      await driverEarningsApi.requestPayout(driver.id, amount)
      toast.success('Withdrawal request submitted')
      setShowWithdrawalModal(false)
      setWithdrawalAmount('')
      await fetchHistory(driver.id)
    } catch (error) {
      toast.error(toUserFacingErrorMessage(error, 'Failed to submit withdrawal request'))
    } finally {
      setWithdrawing(false)
    }
  }

  useEffect(() => {
    fetchDriver()
  }, [fetchDriver])

  useEffect(() => {
    if (driver?.id) {
      fetchHistory(driver.id)
    }
  }, [driver?.id, fetchHistory])

  // Subscribe to incoming job offers via Supabase Realtime
  useEffect(() => {
    if (!driver?.id || driver.status !== 'approved') return

    const channel = supabase
      .channel(`job_offers_${driver.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'job_offers',
          filter: `driver_id=eq.${driver.id}`,
        },
        (payload) => {
          const job = payload.new as { id?: string; status?: string; expires_at?: string } | null
          if (job?.status === 'pending' && job.id) {
            void fetchIncomingJob(job.id).then((fullJob) => {
              showIncomingOffer(fullJob ?? {
                id: job.id as string,
                shipment_id: '',
                offered_at: '',
                expires_at: job.expires_at || '',
                status: 'pending'
              })
            })
            return
          }

          if (incomingJob && payload.old && 'id' in payload.old && payload.old.id === incomingJob.id) {
            showIncomingOffer(null)
          }
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [driver?.id, driver?.status, fetchIncomingJob, incomingJob, showIncomingOffer])

  useEffect(() => {
    if (!driver?.id || driver.status !== 'approved') return

    const hydratePendingOffer = () => {
      void loadPendingOffer(driver.id).then((jobOffer) => {
        if (jobOffer) {
          showIncomingOffer(jobOffer)
        }
      })
    }

    hydratePendingOffer()
    window.addEventListener('focus', hydratePendingOffer)

    return () => {
      window.removeEventListener('focus', hydratePendingOffer)
    }
  }, [driver?.id, driver?.status, loadPendingOffer, showIncomingOffer])

  // Countdown timer for incoming job
  useEffect(() => {
    if (!incomingJob?.expires_at) return

    const tick = () => {
      const remaining = getCountdownFromExpiry(incomingJob.expires_at)
      setCountdown(remaining)

      if (remaining <= 0) {
        showIncomingOffer(null)
        if (driver?.id) {
          void loadPendingOffer(driver.id).then((jobOffer) => {
            if (jobOffer) {
              showIncomingOffer(jobOffer)
            }
          })
        }
      }
    }

    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [driver?.id, incomingJob?.expires_at, loadPendingOffer, showIncomingOffer])

  const toggleOnline = async () => {
    if (!driver?.id) return
    if (driver.status !== 'approved') {
      toast.error('Your account must be approved before going online')
      return
    }
    setTogglingOnline(true)
    const newOnline = !driver.is_online
    try {
      await driverDashboardApi.setDriverOnlineStatus(driver.id, newOnline)
      setDriver(d => d ? { ...d, is_online: newOnline } : d)
      toast.success(newOnline ? '🟢 You are now Online' : '⚫ You are now Offline')
    } catch (_error) {
      toast.error('Failed to update status')
    }
    setTogglingOnline(false)
  }

  const respondToJob = async (accept: boolean) => {
    if (!incomingJob || !driver?.id) return
    setRespondingJob(true)
    let acceptedJobId: string | null = null
    let offerStillOpen = false
    try {
      // One authorized, atomic server transaction (TO-129): the RPC verifies
      // ownership, pending state, expiry, approval and active-trip conflicts,
      // then writes the offer status and active job together and returns the
      // authoritative state.
      const result = await driverDashboardApi.respondToJobOffer(incomingJob.id, accept)
      toast.success(accept ? '✅ Job Accepted! Navigate to pickup.' : 'Job declined.')
      if (accept) {
        acceptedJobId = result.activeJobId ?? incomingJob.id
      }
    } catch (error) {
      toast.error(toUserFacingErrorMessage(error, 'Failed to respond to job'))
      // Bounded server rejections (expired, taken, no longer pending) end the offer; other failures keep it for retry.
      offerStillOpen = !(error instanceof UserFacingError)
    }
    if (!offerStillOpen) setIncomingJob(null)
    setRespondingJob(false)
    fetchDriver()
    if (driver.id) fetchHistory(driver.id)
    // Reachability of the existing trip route straight from acceptance.
    if (acceptedJobId) {
      navigate(`/driver/trip/${acceptedJobId}`)
    }
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center">
        <h1 className="sr-only">Driver dashboard</h1>
        <RefreshCw className="animate-spin text-blue-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading driver dashboard…</span>
      </div>
    )
  }

  if (!driver) {
    if (loadError) {
      return (
        <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h1 className="sr-only">Driver dashboard</h1>
          <AlertTriangle size={48} className="text-amber-400 mb-4" aria-hidden="true" />
          <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">
            Couldn't load your dashboard
          </h2>
          <p role="alert" className="text-slate-500 dark:text-slate-400 mb-6 text-sm">
            We couldn't reach the server to load your driver profile. Check your connection and try again.
          </p>
          <button
            onClick={retryLoad}
            className={`flex items-center justify-center gap-2 min-h-[44px] px-6 py-3 bg-blue-600 text-white rounded-xl font-semibold ${FOCUS_RING}`}
          >
            <RefreshCw size={18} aria-hidden="true" />
            Retry
          </button>
        </div>
      )
    }
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h1 className="sr-only">Driver dashboard</h1>
        <UserCircle size={64} className="text-slate-300 mb-4" aria-hidden="true" />
        <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">
          No Driver Profile Found
        </h2>
        <p className="text-slate-500 dark:text-slate-400 mb-6 text-sm">
          Register as a driver to access the driver dashboard.
        </p>
        <button
          onClick={() => navigate('/driver/register')}
          className={`min-h-[44px] bg-blue-600 text-white px-6 py-3 rounded-xl font-semibold ${FOCUS_RING}`}
        >
          Register as Driver
        </button>
      </div>
    )
  }

  const statusConfig = {
    pending: { label: t('Verification Pending', 'जांच बाकी है'), color: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
    approved: { label: t('Verified ✓', 'सत्यापित ✓'), color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400' },
    rejected: { label: t('Application Rejected', 'आवेदन अस्वीकार हुआ'), color: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400' },
    suspended: { label: t('Account Suspended', 'खाता निलंबित है'), color: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400' },
  }

  const statusInfo = statusConfig[driver.status]

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      <h1 className="sr-only">Driver dashboard</h1>
      {/* Withdrawal Request Modal */}
      {showWithdrawalModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="withdrawal-dialog-title"
            className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-sm p-6"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 id="withdrawal-dialog-title" className="text-lg font-bold text-slate-800 dark:text-slate-100">
                {'Request Withdrawal'}
              </h3>
              <button
                onClick={() => setShowWithdrawalModal(false)}
                aria-label="Close withdrawal dialog"
                className={`p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl ${FOCUS_RING}`}
              >
                <X size={20} className="text-slate-400" aria-hidden="true" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label htmlFor="driver-withdrawal-amount" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {'Amount (₹)'}
                </label>
                <div className="relative">
                  <IndianRupee size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                  <input
                    id="driver-withdrawal-amount"
                    type="number"
                    inputMode="decimal"
                    value={withdrawalAmount}
                    onChange={(e) => setWithdrawalAmount(e.target.value)}
                    placeholder="0"
                    max={balanceUnavailable ? undefined : walletBalance}
                    className="w-full pl-9 pr-4 py-3 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {'Available:'} {balanceUnavailable ? '—' : formatCurrency(walletBalance)}
                </p>
              </div>
              <button
                onClick={handleWithdrawal}
                disabled={withdrawing || !withdrawalAmount}
                className={`w-full py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-slate-600 text-white font-semibold rounded-xl transition-colors ${FOCUS_RING}`}
              >
                {withdrawing
                  ? ('Submitting...')
                  : ('Submit Request')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incoming Job Offer Modal */}
      {incomingJob && incomingJob.id !== deferredOfferId && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end justify-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="job-offer-dialog-title"
            className="bg-white dark:bg-slate-800 rounded-t-3xl w-full max-w-sm p-6 animate-slide-up"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 id="job-offer-dialog-title" className="text-lg font-bold text-slate-800 dark:text-slate-100">New Job Offer! 🚛</h3>
              <div
                role="timer"
                aria-label={timeLeftLabel(countdown)}
                className={`${countdown < LONG_OFFER_SECONDS ? 'w-12 text-lg' : 'px-3 text-sm'} h-12 rounded-full flex items-center justify-center font-bold ${countdown <= 10 ? 'bg-red-600 text-white' : 'bg-blue-600 text-white'
                  }`}
              >
                {formatTimeLeft(countdown)}
              </div>
            </div>
            <div className="space-y-3 mb-6">
              <div className="flex items-start gap-3">
                <div className="w-2 h-2 rounded-full bg-green-500 mt-2 flex-shrink-0" />
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Pickup</p>
                  <p className="font-medium text-slate-800 dark:text-slate-200 text-sm">
                    {incomingJob.shipments?.origin || 'Pickup Location'}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-2 h-2 rounded-full bg-red-500 mt-2 flex-shrink-0" />
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Drop</p>
                  <p className="font-medium text-slate-800 dark:text-slate-200 text-sm">
                    {incomingJob.shipments?.destination || 'Drop Location'}
                  </p>
                </div>
              </div>
              {incomingJob.shipments && (
                <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                  {incomingJob.shipments.total_weight > 0 && (
                    <>
                      <Truck size={14} />
                      <span>{incomingJob.shipments.total_weight} kg</span>
                    </>
                  )}
                  {freightAmount(incomingJob.shipments.estimated_cost) !== null ? (
                    <>
                      <span className="mx-1">•</span>
                      <Wallet size={14} />
                      <span className="text-green-600 font-semibold">
                        {formatCurrency(incomingJob.shipments.estimated_cost)}
                      </span>
                      <span className="text-xs text-slate-600 dark:text-slate-400"> est.</span>
                    </>
                  ) : (
                    <>
                      <span className="mx-1">•</span>
                      <Wallet size={14} />
                      <span>{FREIGHT_PENDING_LABEL}</span>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="flex gap-3">
              <button
                disabled={respondingJob}
                onClick={() => respondToJob(false)}
                aria-label="Decline job offer"
                className={`flex-1 flex items-center justify-center gap-2 min-h-[48px] py-3 rounded-xl border-2 border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 font-semibold disabled:opacity-50 ${FOCUS_RING}`}
              >
                <XCircle size={18} aria-hidden="true" />
                Decline
              </button>
              <button
                disabled={respondingJob}
                onClick={() => respondToJob(true)}
                aria-label="Accept job offer"
                className={`flex-1 flex items-center justify-center gap-2 min-h-[48px] py-3 rounded-xl bg-green-600 text-white font-semibold disabled:opacity-50 ${FOCUS_RING}`}
              >
                <CheckCircle2 size={18} aria-hidden="true" />
                Accept
              </button>
            </div>
            {countdown >= LONG_OFFER_SECONDS && (
              <button
                type="button"
                onClick={() => setDeferredOfferId(incomingJob.id)}
                className={`mt-3 w-full min-h-[44px] rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 ${FOCUS_RING}`}
              >
                Decide later
              </button>
            )}
          </div>
        </div>
      )}

      <div className="p-4 md:p-8 space-y-4 max-w-2xl md:max-w-5xl mx-auto">
        {incomingJob && incomingJob.id === deferredOfferId && (
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800/50 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold text-slate-800 dark:text-slate-100 text-sm">Job offer waiting</p>
              <p className="text-xs text-slate-600 dark:text-slate-300">{timeLeftLabel(countdown)}</p>
            </div>
            <button
              type="button"
              onClick={() => setDeferredOfferId(null)}
              className={`min-h-[44px] px-4 rounded-xl bg-blue-600 text-white text-sm font-semibold flex-shrink-0 ${FOCUS_RING}`}
            >
              Review offer
            </button>
          </div>
        )}
        {/* Driver Header — name, rating, verified chip, support quick action (05bf2a23 refresh) */}
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm flex items-center gap-3">
          <UserCircle size={40} className="text-blue-500 flex-shrink-0" aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <p className="font-bold text-slate-800 dark:text-slate-100 truncate">{driver.full_name}</p>
              {driver.status === 'approved' && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400 flex-shrink-0">
                  <CheckCircle2 size={12} aria-hidden="true" />
                  Verified
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1">
              <Star size={12} className="text-amber-500" aria-hidden="true" />
              {driver.rating?.toFixed(1) || '—'} rating · {driver.total_trips} trips
            </p>
          </div>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            aria-label={`Email support ${SUPPORT_EMAIL}`}
            className={`p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 ${FOCUS_RING}`}
          >
            <Mail size={18} aria-hidden="true" />
          </a>
        </div>

        {/* Status Banner for non-approved drivers */}
        {driver.status !== 'approved' && (
          <div role="status" className={`rounded-2xl p-4 ${statusInfo.color}`}>
            <div className="flex items-start gap-3">
              <AlertTriangle size={20} className="flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">{statusInfo.label}</p>
                <p className="text-sm mt-1 opacity-80">
                  {driver.status === 'pending'
                    ? t('Your application is under review. Contact support if you need an update.', 'आपका आवेदन जांच में है। जानकारी के लिए सहायता टीम से संपर्क करें।')
                    : driver.status === 'rejected'
                      ? t('Contact support to reapply or resolve issues.', 'दोबारा आवेदन या समस्या हल करने के लिए सहायता टीम से संपर्क करें।')
                      : t('Contact support for more information.', 'ज़्यादा जानकारी के लिए सहायता टीम से संपर्क करें।')}
                </p>
                {(driver.status === 'pending' || driver.status === 'rejected') && (
                  <button
                    type="button"
                    onClick={() => navigate('/driver/kyc')}
                    className={`mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-white/80 dark:bg-slate-800 px-4 text-sm font-semibold ${FOCUS_RING}`}
                  >
                    <FileText size={16} aria-hidden="true" />
                    {t('Upload documents', 'दस्तावेज़ अपलोड करें')}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Online/Offline Toggle */}
        {driver.status === 'approved' && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
                  {driver.is_online ? '🟢 Online' : '⚫ Offline'}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                  {togglingOnline
                    ? 'Updating status…'
                    : driver.is_online
                      ? 'You can receive job offers'
                      : 'Go online to start receiving job offers'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={driver.is_online}
                aria-label={driver.is_online ? 'Go offline' : 'Go online'}
                onClick={toggleOnline}
                disabled={togglingOnline}
                className={`relative w-[76px] h-12 rounded-full transition-colors duration-200 flex-shrink-0 ${driver.is_online ? 'bg-green-500' : 'bg-slate-300 dark:bg-slate-600'
                  } disabled:opacity-60 ${FOCUS_RING}`}
              >
                <Power
                  size={18}
                  aria-hidden="true"
                  className={`absolute top-1/2 -translate-y-1/2 transition-all duration-200 ${driver.is_online ? 'left-[50px] text-white' : 'left-2.5 text-slate-500'
                    }`}
                />
              </button>
            </div>
          </div>
        )}

        {/* Today's Stats */}
        <div className="grid grid-cols-3 md:grid-cols-4 gap-3">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm text-center">
            <Wallet size={20} className="text-green-500 mx-auto mb-1" />
            <p className="text-lg font-bold text-slate-800 dark:text-slate-100">
              {formatCurrency(todayEarnings)}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Today</p>
          </div>
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm text-center">
            <CheckCircle2 size={20} className="text-blue-500 mx-auto mb-1" aria-hidden="true" />
            <p className="text-lg font-bold text-slate-800 dark:text-slate-100">{todayTrips}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Delivered</p>
          </div>
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm text-center">
            <Star size={20} className="text-amber-500 mx-auto mb-1" />
            <p className="text-lg font-bold text-slate-800 dark:text-slate-100">
              {driver.rating?.toFixed(1) || '—'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Rating</p>
          </div>
        </div>

        {/* Wallet Card */}
        {driver.status === 'approved' && (
          <div className="bg-gradient-to-br from-emerald-500 to-emerald-600 rounded-2xl p-5 shadow-lg">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Wallet size={24} className="text-white" />
                <h3 className="text-lg font-bold text-white">Payout estimate</h3>
              </div>
              <button
                onClick={() => setShowWithdrawalModal(true)}
                disabled={!balanceUnavailable && walletBalance <= 0}
                className="px-3 py-1.5 bg-white/20 hover:bg-white/30 text-white text-xs font-semibold rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Request Withdrawal →
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-emerald-100 text-sm">
                  {withdrawBasis === 'payroll' ? 'Available to withdraw' : 'Available to withdraw (estimate)'}
                </p>
                <p className="text-2xl font-bold text-white">{balanceUnavailable ? '—' : formatCurrency(walletBalance)}</p>
              </div>
              <div>
                <p className="text-emerald-100 text-sm">Delivered trips (customer quote)</p>
                <p className="text-2xl font-bold text-white">{balanceUnavailable ? '—' : formatCurrency(totalEarned)}</p>
              </div>
            </div>
            <p className="mt-3 text-xs text-emerald-100">
              {balanceUnavailable
                ? 'Could not load your totals right now.'
                : withdrawBasis === 'payroll'
                  ? 'From your closed pay periods, less payouts already asked for or paid. Delivered trips show the customer quote only.'
                  : 'Based on customer quotes for all your delivered trips. Your agency sets your actual pay.'}
            </p>
          </div>
        )}

        {/* Completed Trips Mini Ledger */}
        {driver.status === 'approved' && completedTrips.length > 0 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-700">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <Wallet size={16} className="text-green-500" />
                Recent delivered trips (customer quote)
              </h3>
            </div>
            <div className="divide-y divide-slate-50 dark:divide-slate-700/50">
              {completedTrips.map((trip) => (
                <div key={trip.id} className="px-4 py-3 flex items-center justify-between">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate">
                      {trip.shipments?.origin
                        ? `${trip.shipments.origin} → ${trip.shipments.destination}`
                        : 'Delivered trip'}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {new Date(trip.offered_at).toLocaleDateString('en-IN', {
                        day: '2-digit', month: 'short'
                      })}
                    </p>
                  </div>
                  <span className="text-sm font-bold text-green-600">
                    {formatFreight(trip.estimated_fare, formatCurrency)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Payout History */}
        {driver.status === 'approved' && payoutHistory.length > 0 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-700">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <IndianRupee size={16} className="text-amber-500" />
                {'Recent payout requests'}
              </h3>
            </div>
            <div className="divide-y divide-slate-50 dark:divide-slate-700/50">
              {payoutHistory.map((payout) => (
                <div key={payout.id} className="px-4 py-3 flex items-center justify-between">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      {formatCurrency(payout.amount)}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {new Date(payout.requested_at).toLocaleDateString('en-IN', {
                        day: '2-digit', month: 'short', year: 'numeric'
                      })}
                    </p>
                  </div>
                  <span className={`text-xs px-2 py-1 rounded-full font-medium ${payout.status === 'pending' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400' :
                    payout.status === 'approved' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' :
                      payout.status === 'paid' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                        'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                    }`}>
                    {payout.status === 'pending' ? ('Pending') :
                      payout.status === 'approved' ? ('Approved') :
                        payout.status === 'paid' ? ('Paid') :
                          ('Rejected')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Driver Vehicle Card */}
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center">
              <Truck size={20} className="text-blue-600 dark:text-blue-400" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                {vehicleTypeLabel(driver.vehicle_type)}
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
                {driver.home_city} • {driver.total_trips} total trips
              </p>
            </div>
            <span className={`text-xs px-2 py-1 rounded-full font-medium flex-shrink-0 ${statusInfo.color
              }`}>
              {statusInfo.label}
            </span>
          </div>
        </div>

        {/* Active Job Card */}
        {driver.active_job_id && driver.status === 'approved' && (
          <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800/40 rounded-2xl p-4">
            <div className="flex items-center justify-between mb-3">
              <span className="font-semibold text-green-800 dark:text-green-300">Active Job</span>
              <span className="text-xs bg-green-200 dark:bg-green-800/40 text-green-800 dark:text-green-300 px-2 py-0.5 rounded-full">
                In Progress
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                className={`flex items-center justify-center gap-2 min-h-[48px] py-2.5 bg-green-600 text-white rounded-xl font-medium text-sm ${FOCUS_RING}`}
                onClick={() => navigate(`/driver/trip/${driver.active_job_id}`)}
              >
                <Navigation size={16} aria-hidden="true" />
                View Trip
              </button>
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                aria-label={`Email support ${SUPPORT_EMAIL}`}
                className={`flex items-center justify-center gap-2 min-h-[48px] py-2.5 bg-blue-600 text-white rounded-xl font-medium text-sm ${FOCUS_RING}`}
              >
                <Mail size={16} aria-hidden="true" />
                Support
              </a>
            </div>
          </div>
        )}

        {/* Online Waiting State */}
        {driver.is_online && !driver.active_job_id && driver.status === 'approved' && (
          <div role="status" className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800/40 rounded-2xl p-5 text-center">
            <div className="flex justify-center mb-3">
              <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center">
                <RefreshCw size={24} className="text-blue-600 dark:text-blue-400 animate-spin" style={{ animationDuration: '3s' }} />
              </div>
            </div>
            <p className="font-semibold text-blue-800 dark:text-blue-300">Looking for jobs...</p>
            <p className="text-sm text-blue-600 dark:text-blue-400 mt-1">
              Job offers appear here while this page is open
            </p>
          </div>
        )}

        {/* Trip History */}
        {tripHistory.length > 0 && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-700">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  <Clock size={16} className="text-slate-400" />
                  Recent Trips
                </h3>
                <span className="text-xs text-slate-600 dark:text-slate-400">{tripHistory.length} trips</span>
              </div>
            </div>
            <div className="divide-y divide-slate-50 dark:divide-slate-700/50">
              {tripHistory.map((trip) => (
                <div key={trip.id} className="px-4 py-3 flex items-center gap-3">
                  <div className={`w-2 h-2 rounded-full flex-shrink-0 ${trip.status === 'accepted' ? 'bg-green-500' :
                    trip.status === 'declined' ? 'bg-red-400' : 'bg-slate-300'
                    }`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate">
                      {trip.shipments?.origin
                        ? `${trip.shipments.origin} → ${trip.shipments.destination}`
                        : 'Trip details unavailable'}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      {new Date(trip.offered_at).toLocaleDateString('en-IN', {
                        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
                      })}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {(() => {
                      const chip = TRIP_STATUS_CHIPS[trip.status] ?? { icon: Clock, classes: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400' }
                      const ChipIcon = chip.icon
                      return (
                        <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${chip.classes}`}>
                          <ChipIcon size={12} aria-hidden="true" />
                          {tripStatusLabel(trip.status)}
                        </span>
                      )
                    })()}
                    <TrendingUp size={14} className="text-slate-300" aria-hidden="true" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Empty state for new drivers */}
        {driver.status === 'approved' && tripHistory.length === 0 && !driver.is_online && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 text-center shadow-sm">
            <Truck size={40} className="text-slate-200 dark:text-slate-600 mx-auto mb-3" />
            <p className="font-semibold text-slate-600 dark:text-slate-400">No trips yet</p>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">Go online to start receiving job offers</p>
          </div>
        )}

        {/* Lifetime Stats */}
        {driver.status === 'approved' && (
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
            <h3 className="font-semibold text-slate-700 dark:text-slate-300 mb-3 flex items-center gap-2">
              <TrendingUp size={16} className="text-blue-500" />
              All-time Stats
            </h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{driver.total_trips}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Total Trips</p>
              </div>
              <div>
                <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">
                  {driver.rating?.toFixed(1) || '—'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Avg Rating</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
