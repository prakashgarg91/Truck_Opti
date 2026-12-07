import { supabase } from '../lib/supabase'
import { parseRedispatchReply, type RedispatchResult } from '../lib/redispatch'
import { createNativeAuthDeps, isNativeApp, startNativeGoogleSignIn } from '../lib/nativeAuth'
import { UserFacingError } from '../utils/userFacingError'
import { ProfileAlreadyExistsError, isDuplicateProfileDbError } from '../utils/profileAlreadyExists'
import { isSafeAuthReturnTo } from '../utils/authReturnTo'
import { logger } from '../utils/logger'

const getAuthErrorMessage = (
  error: { code?: string; message?: string } | null | undefined,
  fallback: string
): string => {
  const code = error?.code
  const message = error?.message?.toLowerCase() || ''

  // AUTH-9: a login-only OTP for an email with no account comes back as otp_disabled with this message.
  if (message.includes('signups not allowed for otp')) {
    return 'No account for this email yet. Create an account first.'
  }

  if (code === 'otp_disabled') {
    return 'Email OTP is not enabled for this project. Please use Google sign-in or ask admin to enable OTP signups.'
  }

  if (code === 'email_address_invalid') {
    return 'Please enter a valid deliverable email address.'
  }

  if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' || message.includes('rate limit')) {
    return 'Too many OTP requests. Please wait a minute and try again.'
  }

  if (message.includes('signup is disabled')) {
    return 'Email signup is currently unavailable. Please use Google sign-in or contact support.'
  }

  return fallback
}

const getPasswordAuthErrorMessage = (
  error: { code?: string; message?: string } | null | undefined,
  fallback: string
): string => {
  const code = error?.code
  const message = error?.message?.toLowerCase() || ''

  if (code === 'invalid_credentials' || message.includes('invalid login credentials')) {
    return 'Incorrect login ID, email, or password. Please try again.'
  }

  if (message.includes('email not confirmed')) {
    return 'Please confirm your email before signing in with your password.'
  }

  if (message.includes('user already registered')) {
    return 'An account with this email already exists. Please sign in instead.'
  }

  if (message.includes('password') && message.includes('weak')) {
    return 'Use at least 8 characters with letters and numbers.'
  }

  if (message.includes('same password')) {
    return 'Choose a new password that is different from your current password.'
  }

  return fallback
}

const normalizeEmailAddress = (email: string) => email.trim().toLowerCase()

// Audit P1-2: login-ID lookup goes through this Edge Function (rate-limited, generic not-found),
// not through the anon-callable resolve_login_identifier RPC.
const LOGIN_RESOLVER_FUNCTION = 'resolve-login-identifier'

const resolvePasswordLoginEmail = async (
  identifier: string,
  options?: { allowMissing?: boolean }
): Promise<string | null> => {
  const normalizedIdentifier = identifier.trim()

  if (normalizedIdentifier.includes('@')) {
    return normalizeEmailAddress(normalizedIdentifier)
  }

  const { data, error } = await supabase.functions.invoke<{ email?: unknown }>(
    LOGIN_RESOLVER_FUNCTION,
    { body: { identifier: normalizedIdentifier.toLowerCase() } }
  )

  // 400 means the identifier is not shaped like a login ID. The old RPC returned no row for such
  // input, so it takes the same "not found" path as an unknown ID.
  const failureStatus = error ? (error as { context?: { status?: number } }).context?.status : undefined

  if (error && failureStatus !== 400) {
    if (failureStatus === 429) {
      throw new UserFacingError('Too many sign-in attempts. Please wait a few minutes and try again.')
    }

    throw new UserFacingError(
      getPasswordAuthErrorMessage(error, 'Unable to resolve this login ID right now. Please try again later.')
    )
  }

  const email = !error && data && typeof data.email === 'string' ? data.email : null

  if (!email) {
    if (options?.allowMissing) {
      return null
    }

    throw new UserFacingError('Incorrect login ID, email, or password. Please try again.')
  }

  return normalizeEmailAddress(email)
}

const getSafeAuthFailureMessage = (error: unknown, fallback: string): string => {
  if (error instanceof UserFacingError) {
    return error.message
  }

  const message = error instanceof Error ? error.message : String(error ?? '')
  const lowered = message.toLowerCase()

  if (
    lowered.includes('failed to fetch') ||
    lowered.includes('networkerror') ||
    lowered.includes('network request failed') ||
    lowered.includes('internetdisconnected') ||
    lowered.includes('internet disconnected') ||
    lowered.includes('err_internet_disconnected') ||
    lowered.includes('err_name_not_resolved') ||
    lowered.includes('load failed')
  ) {
    return 'Authentication service is currently unreachable. Please try again shortly or use Google sign-in if available.'
  }

  if (lowered.includes('expired') && (lowered.includes('otp') || lowered.includes('token'))) {
    return 'This verification code has expired. Please request a new one.'
  }

  if (
    (lowered.includes('invalid otp') || lowered.includes('invalid token')) ||
    (lowered.includes('token') && lowered.includes('invalid'))
  ) {
    return 'The verification code is invalid. Please try again.'
  }

  return fallback
}

// ============= TYPES =============
export interface Truck {
  id: string
  name: string
  name_hi: string
  length: number
  width: number
  height: number
  capacity: number
  cost_per_km: number
  available: number
  created_at?: string
  updated_at?: string
}

export interface Carton {
  id: string
  name: string
  length: number
  width: number
  height: number
  weight: number
  fragile: boolean
  stackable: boolean
  created_at?: string
  updated_at?: string
  /** Owner of a saved carton type; null for a built-in reference carton (BOOK-13). */
  created_by?: string | null
}

export interface Customer {
  id: string
  name: string
  phone: string
  email: string | null
  address: string
  city: string
  state?: string
  pincode?: string
  gst_number?: string | null
  /** Column-locked: absent from every list and detail read. Only the creator gets it, via getOwnPan(). */
  pan_number?: string
  created_at?: string
  updated_at?: string
  created_by?: string
}

/**
 * A driver row as the app reads it. The sensitive identity and payout fields are optional because each read
 * selects only the columns its screen needs: see DRIVER_PUBLIC_COLUMNS. The owner profile adds the sensitive columns
 * through driver_own_sensitive_profile() (column-locked for direct reads since migration 20261204040000).
 */
export interface DriverProfile {
  id: string
  user_id: string | null
  full_name: string
  phone: string
  aadhaar_last4?: string | null
  pan_number?: string | null
  date_of_birth: string | null
  vehicle_type: string
  rc_number: string | null
  license_number?: string | null
  vehicle_capacity: number | null
  dl_url: string | null
  rc_url: string | null
  insurance_url: string | null
  selfie_url: string | null
  bank_account?: string | null
  ifsc_code?: string | null
  upi_id?: string | null
  status: 'pending' | 'approved' | 'rejected' | 'suspended'
  rejection_reason: string | null
  approved_by: string | null
  approved_at: string | null
  home_city: string | null
  rating: number | null
  total_trips: number | null
  is_online: boolean
  created_at: string
  updated_at: string
}

export interface Shipment {
  id: string
  shipment_id: string
  customer_id: string | null
  created_by?: string
  truck_id: string | null
  invoice_number?: string | null
  lr_number?: string | null
  origin: string
  destination: string
  status: 'pending' | 'in_transit' | 'delivered' | 'cancelled'
  total_weight: number
  total_volume: number
  estimated_cost: number
  driver_name: string | null
  driver_phone: string | null
  vehicle_number: string | null
  latitude: number | null
  longitude: number | null
  sale_order_id?: string | null
  created_at?: string
  updated_at?: string
}

export interface PaymentHistoryStatusSnapshot {
  status: string
  subscription_id: string | null
  invoice_id: string | null
}

export interface Route {
  id: string
  name: string
  start_location: string
  destinations: string[]
  total_distance: number
  total_time: number
  /** BOOK-28: rate-card estimate in rupees; null when no rate applied. */
  total_cost: number | null
  /** Not estimated for routes priced from the rate card (null); older routes kept their figures. */
  toll_cost: number | null
  fuel_cost: number | null
  status: 'planned' | 'active' | 'completed'
  /** Catalog truck code the route was priced for (20261212091000). */
  vehicle_type?: string | null
  /** Rate-card rupees per km the cost used. */
  cost_rate_per_km?: number | null
  created_by?: string
  created_at?: string
  updated_at?: string
}

export interface PackingResult {
  id: string
  shipment_id: string | null
  truck_id: string
  algorithm: string
  items_packed: number
  total_items: number
  volume_utilization: number
  weight_utilization: number
  packed_boxes: object
  unfit_items: string[]
  created_by?: string
  created_at?: string
}

// ============= TRUCKS API =============
export const trucksSupabaseApi = {
  async getAll(): Promise<Truck[]> {
    const { data, error } = await supabase
      .from('trucks')
      .select('*')
      .order('name')
    if (error) throw error
    return (data as Truck[]) || []
  },

  async getById(id: string): Promise<Truck | null> {
    const { data, error } = await supabase
      .from('trucks')
      .select('*')
      .eq('id', id)
      .single()
    if (error) throw error
    return data as Truck
  },

  async create(truck: Omit<Truck, 'id' | 'created_at' | 'updated_at'>): Promise<Truck> {
    const { data, error } = await supabase
      .from('trucks')
      .insert(truck)
      .select()
      .single()
    if (error) throw error
    return data as Truck
  },

  async update(id: string, truck: Partial<Truck>): Promise<Truck> {
    const { data, error } = await supabase
      .from('trucks')
      .update(truck)
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data as Truck
  },

  async delete(id: string): Promise<void> {
    const { error } = await supabase
      .from('trucks')
      .delete()
      .eq('id', id)
    if (error) throw error
  },

  async getExistingNames(names: string[]): Promise<string[]> {
    const { data, error } = await supabase
      .from('trucks')
      .select('name')
      .in('name', names)

    if (error) {
      throw new UserFacingError('Unable to load truck catalog right now. Please try again.')
    }

    return ((data as Array<{ name: string }>) || []).map((row) => row.name)
  },

  async createMany(trucks: Array<Record<string, unknown>>): Promise<void> {
    const { error } = await supabase
      .from('trucks')
      .insert(trucks)

    if (error) {
      throw new UserFacingError('Unable to add default trucks right now. Please try again.')
    }
  }
}

// ============= CARTONS API =============
// Carton types (BOOK-13): RLS returns the built-in reference rows (created_by NULL) and the caller's
// own rows; created_by defaults to the caller on insert and only the owner can change or delete a row.
const CARTON_SELECT = 'id, name, length, width, height, weight, fragile, stackable, created_by, created_at, updated_at' as const
type CartonFields = Pick<Carton, 'name' | 'length' | 'width' | 'height' | 'weight' | 'fragile' | 'stackable'>

function cartonFields(carton: Partial<Carton>): Partial<CartonFields> {
  const out: Partial<CartonFields> = {}
  if (carton.name !== undefined) out.name = carton.name.trim()
  if (carton.length !== undefined) out.length = carton.length
  if (carton.width !== undefined) out.width = carton.width
  if (carton.height !== undefined) out.height = carton.height
  if (carton.weight !== undefined) out.weight = carton.weight
  if (carton.fragile !== undefined) out.fragile = carton.fragile
  if (carton.stackable !== undefined) out.stackable = carton.stackable
  return out
}

function mapCloudCarton(row: Record<string, unknown>): Carton {
  return {
    id: String(row.id),
    name: String(row.name),
    length: Number(row.length),
    width: Number(row.width),
    height: Number(row.height),
    weight: Number(row.weight),
    fragile: row.fragile === true,
    stackable: row.stackable !== false,
    created_by: (row.created_by as string | null) ?? null,
    created_at: row.created_at as string | undefined,
    updated_at: row.updated_at as string | undefined,
  }
}

export const cartonsSupabaseApi = {
  async getAll(): Promise<Carton[]> {
    const { data, error } = await supabase
      .from('cartons')
      .select(CARTON_SELECT)
      .order('name')
    if (error) throw error
    return ((data ?? []) as Record<string, unknown>[]).map(mapCloudCarton)
  },

  async getById(id: string): Promise<Carton | null> {
    const { data, error } = await supabase
      .from('cartons')
      .select(CARTON_SELECT)
      .eq('id', id)
      .maybeSingle()
    if (error) throw error
    return data ? mapCloudCarton(data as Record<string, unknown>) : null
  },

  async create(carton: Omit<Carton, 'id' | 'created_at' | 'updated_at'>): Promise<Carton> {
    const { data, error } = await supabase
      .from('cartons')
      .insert(cartonFields(carton) as CartonFields)
      .select(CARTON_SELECT)
      .single()
    if (error) throw error
    return mapCloudCarton(data as Record<string, unknown>)
  },

  async update(id: string, carton: Partial<Carton>): Promise<Carton> {
    const { data, error } = await supabase
      .from('cartons')
      .update(cartonFields(carton))
      .eq('id', id)
      .select(CARTON_SELECT)
      .single()
    if (error) throw error
    return mapCloudCarton(data as Record<string, unknown>)
  },

  async delete(id: string): Promise<void> {
    const { error } = await supabase
      .from('cartons')
      .delete()
      .eq('id', id)
    if (error) throw error
  }
}

// ============= CUSTOMERS API =============
// Explicit column list. customers.pan_number is column-locked (migration 20261204040000): authenticated
// callers cannot SELECT it, so no read here uses select('*') or RETURNING *. The creator reads one PAN
// through customer_own_sensitive_pan() when the edit form opens.
const CUSTOMER_PUBLIC_SELECT = 'id, name, phone, email, address, city, state, pincode, gst_number, created_by, created_at, updated_at' as const

export const customersSupabaseApi = {
  async getAll(): Promise<Customer[]> {
    const { data, error } = await supabase
      .from('customers')
      .select(CUSTOMER_PUBLIC_SELECT)
      .order('name')
    if (error) throw error
    return (data as unknown as Customer[]) || []
  },

  async getById(id: string): Promise<Customer | null> {
    const { data, error } = await supabase
      .from('customers')
      .select(CUSTOMER_PUBLIC_SELECT)
      .eq('id', id)
      .single()
    if (error) throw error
    return data as unknown as Customer
  },

  /** The PAN of a customer the signed-in user created. Null when none is stored or the customer is not theirs. */
  async getOwnPan(id: string): Promise<string | null> {
    const { data, error } = await supabase.rpc('customer_own_sensitive_pan', { p_customer_id: id })
    if (error) throw error
    return typeof data === 'string' ? data : null
  },

  async create(customer: Omit<Customer, 'id' | 'created_at' | 'updated_at'>): Promise<Customer> {
    const { data, error } = await supabase
      .from('customers')
      .insert(customer)
      .select(CUSTOMER_PUBLIC_SELECT)
      .single()
    if (error) throw error
    return data as unknown as Customer
  },

  async update(id: string, customer: Partial<Customer>): Promise<Customer> {
    const { data, error } = await supabase
      .from('customers')
      .update(customer)
      .eq('id', id)
      .select(CUSTOMER_PUBLIC_SELECT)
      .single()
    if (error) throw error
    return data as unknown as Customer
  },

  async delete(id: string): Promise<void> {
    const { error } = await supabase
      .from('customers')
      .delete()
      .eq('id', id)
    if (error) throw error
  },

  async search(query: string): Promise<Customer[]> {
    const { data, error } = await supabase
      .from('customers')
      .select(CUSTOMER_PUBLIC_SELECT)
      .or(`name.ilike.%${query}%,phone.ilike.%${query}%,city.ilike.%${query}%`)
      .order('name')
    if (error) throw error
    return (data as unknown as Customer[]) || []
  }
}

// ============= DRIVERS API =============
// Explicit driver column lists. No driver read uses select('*'): the generic reads leave out bank account, IFSC,
// UPI, PAN, licence number and Aadhaar last 4. Only the owner profile screen reads the payout and licence columns
// (it masks them in the UI). See evidence/launch/p1-5-sensitive-fields-plan.md, step M0.2.
// Literal strings (not joined at runtime) so supabase-js keeps the row type for each query.
const DRIVER_PUBLIC_SELECT = 'id, user_id, full_name, phone, date_of_birth, vehicle_type, rc_number, vehicle_capacity, dl_url, rc_url, insurance_url, selfie_url, status, rejection_reason, approved_by, approved_at, home_city, rating, total_trips, is_online, created_at, updated_at' as const

export const DRIVER_PUBLIC_COLUMNS: readonly string[] = DRIVER_PUBLIC_SELECT.split(', ')

export const driverSupabaseApi = {
  async getById(id: string): Promise<DriverProfile | null> {
    const { data, error } = await supabase
      .from('drivers')
      .select(DRIVER_PUBLIC_SELECT)
      .eq('id', id)
      .maybeSingle()

    if (error) {
      throw new UserFacingError('Unable to load driver details right now. Please try again.')
    }

    return data as DriverProfile | null
  },

  async getByUserId(userId: string): Promise<DriverProfile | null> {
    const { data, error } = await supabase
      .from('drivers')
      .select(DRIVER_PUBLIC_SELECT)
      .eq('user_id', userId)
      .maybeSingle()

    if (error) {
      throw new UserFacingError('Unable to load driver profile right now. Please try again.')
    }

    return data as DriverProfile | null
  },

  /**
   * The signed-in driver's own profile, including the payout, licence and Aadhaar columns the profile screen
   * masks. The sensitive columns are column-locked for direct reads, so they come from driver_own_sensitive_profile(),
   * which returns only the caller's own row.
   */
  async getOwnProfileByUserId(userId: string): Promise<DriverProfile | null> {
    const { data, error } = await supabase
      .from('drivers')
      .select(DRIVER_PUBLIC_SELECT)
      .eq('user_id', userId)
      .maybeSingle()

    if (error) {
      throw new UserFacingError('Unable to load driver profile right now. Please try again.')
    }
    if (!data) return null

    const { data: sensitiveRows, error: sensitiveError } = await supabase.rpc('driver_own_sensitive_profile')
    if (sensitiveError) {
      throw new UserFacingError('Unable to load driver profile right now. Please try again.')
    }
    const sensitive = (Array.isArray(sensitiveRows) ? sensitiveRows[0] : sensitiveRows) as
      | { aadhaar_last4: string | null; pan_number: string | null; license_number: string | null; bank_account: string | null; ifsc_code: string | null; upi_id: string | null }
      | null
      | undefined

    return {
      ...(data as unknown as DriverProfile),
      aadhaar_last4: sensitive?.aadhaar_last4 ?? null,
      pan_number: sensitive?.pan_number ?? null,
      license_number: sensitive?.license_number ?? null,
      bank_account: sensitive?.bank_account ?? null,
      ifsc_code: sensitive?.ifsc_code ?? null,
      upi_id: sensitive?.upi_id ?? null,
    }
  },

  async register(payload: Record<string, unknown>): Promise<void> {
    const { error } = await supabase
      .from('drivers')
      .insert(payload)

    if (error) {
      if (isDuplicateProfileDbError(error)) {
        throw new ProfileAlreadyExistsError('You are already registered as a driver.')
      }
      throw new UserFacingError('Unable to submit your driver application right now. Please try again.')
    }
  },

  async upsertLocation(payload: Record<string, unknown>): Promise<void> {
    const { error } = await supabase
      .from('driver_locations')
      .upsert(payload)

    if (error) {
      throw new UserFacingError('Unable to share driver location right now. Please try again.')
    }
  },

  async approve(id: string, approvedBy: string | null): Promise<DriverProfile> {
    const { data, error } = await supabase
      .from('drivers')
      .update({
        status: 'approved',
        approved_by: approvedBy,
        approved_at: new Date().toISOString(),
        rejection_reason: null,
      })
      .eq('id', id)
      .select(DRIVER_PUBLIC_SELECT)
      .single()

    if (error) {
      throw new UserFacingError('Failed to approve driver. Please try again.')
    }

    return data as DriverProfile
  },

  async reject(id: string, rejectionReason: string): Promise<DriverProfile> {
    const { data, error } = await supabase
      .from('drivers')
      .update({
        status: 'rejected',
        rejection_reason: rejectionReason,
      })
      .eq('id', id)
      .select(DRIVER_PUBLIC_SELECT)
      .single()

    if (error) {
      throw new UserFacingError('Failed to reject driver. Please try again.')
    }

    return data as DriverProfile
  },

  async suspend(id: string): Promise<DriverProfile> {
    const { data, error } = await supabase
      .from('drivers')
      .update({ status: 'suspended' })
      .eq('id', id)
      .select(DRIVER_PUBLIC_SELECT)
      .single()

    if (error) {
      throw new UserFacingError('Failed to suspend driver. Please try again.')
    }

    return data as DriverProfile
  },
}

// ============= PAYMENTS API =============
export const paymentSupabaseApi = {
  async getRazorpayStatusSnapshot(
    userId: string,
    identifiers: { orderId?: string | null; paymentId?: string | null }
  ): Promise<PaymentHistoryStatusSnapshot | null> {
    if (!identifiers.orderId && !identifiers.paymentId) {
      return null
    }

    let query = supabase
      .from('payment_history')
      .select('status, subscription_id, invoice_id')
      .eq('user_id', userId)

    query = identifiers.orderId
      ? query.eq('razorpay_order_id', identifiers.orderId)
      : query.eq('razorpay_payment_id', identifiers.paymentId as string)

    const { data, error } = await query.maybeSingle()

    if (error) {
      throw new UserFacingError('Unable to verify payment status right now. Please check again shortly.')
    }

    return data as PaymentHistoryStatusSnapshot | null
  },
}

// ============= SHIPMENTS API =============
export const shipmentsSupabaseApi = {
  async getAll(filters?: { status?: string }): Promise<Shipment[]> {
    let query = supabase
      .from('shipments')
      .select('*')
      .order('created_at', { ascending: false })

    if (filters?.status) {
      query = query.eq('status', filters.status)
    }

    const { data, error } = await query
    if (error) throw error
    return (data as Shipment[]) || []
  },

  async getById(id: string): Promise<Shipment | null> {
    const { data, error } = await supabase
      .from('shipments')
      .select('*')
      .eq('id', id)
      .single()
    if (error) throw error
    return data as Shipment
  },

  async ensureDocumentNumbers(id: string): Promise<Pick<Shipment, 'invoice_number' | 'lr_number'>> {
    const { data, error } = await supabase
      .rpc('ensure_shipment_document_numbers', { p_shipment_id: id })

    if (error) throw error

    const row = Array.isArray(data) ? data[0] : data
    return {
      invoice_number: row?.invoice_number ?? null,
      lr_number: row?.lr_number ?? null,
    }
  },

  async create(shipment: Omit<Shipment, 'id' | 'created_at' | 'updated_at'>): Promise<Shipment> {
    const { data, error } = await supabase
      .from('shipments')
      .insert(shipment)
      .select()
      .single()
    if (error) throw error
    return data as Shipment
  },

  async updateStatus(id: string, status: Shipment['status']): Promise<Shipment> {
    const { data, error } = await supabase
      .from('shipments')
      .update({ status })
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data as Shipment
  },

  /**
   * Cancel a shipment through the server command (BOOK-4). It also cancels the shipment's pending and
   * accepted driver offers and frees the accepted driver; it refuses once the trip has started.
   */
  async cancel(id: string): Promise<{ ok: boolean; state?: 'cancelled' | 'unchanged'; error?: string }> {
    const { data, error } = await supabase.rpc('cancel_shipment', { p_shipment_id: id })
    if (error) throw new UserFacingError('Could not cancel the shipment')
    const reply = (data ?? {}) as { ok?: boolean; state?: 'cancelled' | 'unchanged'; error?: string }
    return { ok: reply.ok === true, state: reply.state, error: reply.error }
  },

  /**
   * "Find drivers again" (BOOK-8): sends a pending shipment with no driver to the drivers of its truck type once
   * more, at most once per 10 minutes. A failed call reads as 'unavailable', never as success.
   */
  async redispatch(id: string): Promise<RedispatchResult> {
    const { data, error } = await supabase.rpc('redispatch_shipment', { p_shipment_id: id })
    if (error) return { ok: false, error: 'unavailable' }
    return parseRedispatchReply(data)
  },

  async updateLocation(id: string, latitude: number, longitude: number): Promise<Shipment> {
    const { data, error } = await supabase
      .from('shipments')
      .update({ latitude, longitude })
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data as Shipment
  },

  async update(id: string, data: Partial<Shipment>): Promise<Shipment> {
    const { data: result, error } = await supabase
      .from('shipments')
      .update(data)
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return result as Shipment
  },

  async delete(id: string): Promise<void> {
    const { error } = await supabase
      .from('shipments')
      .delete()
      .eq('id', id)
    if (error) throw error
  }
}

// ============= ROUTES API =============
export const routesSupabaseApi = {
  async getAll(): Promise<Route[]> {
    const { data, error } = await supabase
      .from('routes')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) throw error
    return (data as Route[]) || []
  },

  async getById(id: string): Promise<Route | null> {
    const { data, error } = await supabase
      .from('routes')
      .select('*')
      .eq('id', id)
      .single()
    if (error) throw error
    return data as Route
  },

  async create(route: Omit<Route, 'id' | 'created_at' | 'updated_at'>): Promise<Route> {
    const { data, error } = await supabase
      .from('routes')
      .insert(route)
      .select()
      .single()
    if (error) throw error
    return data as Route
  },

  async update(id: string, route: Partial<Route>): Promise<Route> {
    const { data, error } = await supabase
      .from('routes')
      .update(route)
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data as Route
  },

  async delete(id: string): Promise<void> {
    const { error } = await supabase
      .from('routes')
      .delete()
      .eq('id', id)
    if (error) throw error
  }
}

// ============= PACKING RESULTS API =============
export const packingSupabaseApi = {
  async saveResult(result: Omit<PackingResult, 'id' | 'created_at'>): Promise<PackingResult> {
    const { data, error } = await supabase
      .from('packing_results')
      .insert(result)
      .select()
      .single()
    if (error) throw error
    return data as PackingResult
  },

  async getHistory(limit = 10): Promise<PackingResult[]> {
    const { data, error } = await supabase
      .from('packing_results')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw error
    return (data as PackingResult[]) || []
  }
}

// ============= AUTH API (Supabase Auth) =============
export const authSupabaseApi = {
  async signInWithPhone(phone: string, channel: 'sms' | 'whatsapp' = 'sms'): Promise<void> {
    try {
      const { error } = await supabase.auth.signInWithOtp({
        phone,
        options: {
          channel
        }
      })
      if (error) {
        // Provide user-friendly message when phone/SMS provider is not configured
        if (
          error.message?.toLowerCase().includes('provider') ||
          error.message?.toLowerCase().includes('sms') ||
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AuthError may include a 'code' field not in the official type definition
          (error as any).code === 'phone_provider_disabled' ||
          error.message?.toLowerCase().includes('not set up') ||
          error.message?.toLowerCase().includes('phone sign')
        ) {
          throw new UserFacingError(
            'Phone OTP is currently unavailable. This app only re-enables phone OTP after Supabase Phone is configured with Twilio. Please use Email OTP or Google sign-in instead.'
          )
        }
        throw error
      }
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to start phone verification right now. Please try again later or use another sign-in method.'
        )
      )
    }
  },

  async signInWithEmail(email: string): Promise<void> {
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: normalizeEmailAddress(email),
        options: {
          shouldCreateUser: false // Login only - don't create new users
        }
      })
      if (error) throw new UserFacingError(getAuthErrorMessage(error, 'Unable to send email OTP right now. Please try again later or use Google sign-in.'))
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to send email OTP right now. Please try again later or use Google sign-in.'
        )
      )
    }
  },

  async signUpWithEmail(email: string, name?: string): Promise<void> {
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: normalizeEmailAddress(email),
        options: {
          shouldCreateUser: true,
          data: name ? { full_name: name, name } : undefined
        }
      })
      if (error) throw new UserFacingError(getAuthErrorMessage(error, 'Unable to start email signup right now. Please try again later or use Google sign-up.'))
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to start email signup right now. Please try again later or use Google sign-up.'
        )
      )
    }
  },

  async signInWithEmailPassword(identifier: string, password: string) {
    try {
      const email = await resolvePasswordLoginEmail(identifier)

      if (!email) {
        throw new UserFacingError('Incorrect login ID, email, or password. Please try again.')
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      })
      if (error) {
        throw new UserFacingError(
          getPasswordAuthErrorMessage(error, 'Unable to sign in with password right now. Please try again later.')
        )
      }
      return data
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to sign in with password right now. Please try again later.'
        )
      )
    }
  },

  async signUpWithEmailPassword(email: string, password: string, name?: string) {
    try {
      const { data, error } = await supabase.auth.signUp({
        email: normalizeEmailAddress(email),
        password,
        options: {
          data: name ? { full_name: name, name } : undefined,
        },
      })
      if (error) {
        throw new UserFacingError(
          getPasswordAuthErrorMessage(error, 'Unable to create a password account right now. Please try again later.')
        )
      }
      return data
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to create a password account right now. Please try again later.'
        )
      )
    }
  },

  async resetPasswordForEmail(identifier: string): Promise<void> {
    try {
      const email = await resolvePasswordLoginEmail(identifier, { allowMissing: true })

      if (!email) {
        return
      }

      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`
      })
      if (error) {
        throw new UserFacingError(
          getPasswordAuthErrorMessage(error, 'Unable to send a password reset link right now. Please try again later.')
        )
      }
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to send a password reset link right now. Please try again later.'
        )
      )
    }
  },

  async updatePassword(password: string): Promise<void> {
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) {
        throw new UserFacingError(
          getPasswordAuthErrorMessage(error, 'Unable to update your password right now. Please try again later.')
        )
      }
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to update your password right now. Please try again later.'
        )
      )
    }
  },

  async verifyPhoneOtp(phone: string, token: string) {
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        phone,
        token,
        type: 'sms'
      })
      if (error) throw error
      return data
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to verify phone OTP right now. Please request a fresh code or try another sign-in method.'
        )
      )
    }
  },

  async verifyEmailOtp(email: string, token: string) {
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        email,
        token,
        type: 'email'
      })
      if (error) throw error
      return data
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to verify email OTP right now. Please request a fresh code or try Google sign-in.'
        )
      )
    }
  },

  /**
   * Starts the trusted Google OAuth round trip. This SPA client uses the
   * implicit flow (supabase-js default), so Supabase returns the session in
   * the redirect URL fragment handled by AuthCallbackPage. An optional safe
   * return-to path rides along in the redirect target so the callback can
   * restore where the user was heading; unsafe values are dropped here and
   * re-validated again on receipt.
   */
  async signInWithGoogle(returnTo?: string) {
    if (isNativeApp()) {
      // Android app: Google blocks OAuth inside WebViews, so the flow runs in a
      // Custom Tab and returns through the app deep link (see lib/nativeAuth).
      try {
        await startNativeGoogleSignIn(createNativeAuthDeps(supabase), (error) => {
          logger.error('[GoogleSignIn] native callback failed:', error)
        })
        return null
      } catch (error) {
        throw new UserFacingError(
          getSafeAuthFailureMessage(
            error,
            'Unable to start Google sign-in right now. Please try again later.'
          )
        )
      }
    }
    try {
      const callbackUrl = new URL('/auth/callback', window.location.origin)
      if (isSafeAuthReturnTo(returnTo)) {
        callbackUrl.searchParams.set('returnTo', returnTo)
      }
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: callbackUrl.toString()
        }
      })
      if (error) throw error
      return data
    } catch (error) {
      throw new UserFacingError(
        getSafeAuthFailureMessage(
          error,
          'Unable to start Google sign-in right now. Please try again later.'
        )
      )
    }
  },

  async signOut() {
    const { error } = await supabase.auth.signOut()
    if (error) throw error
  },

  async getSession() {
    const { data, error } = await supabase.auth.getSession()
    if (error) throw error
    return data.session
  },

  async getUser() {
    const { data, error } = await supabase.auth.getUser()
    if (error) throw error
    return data.user
  },

  onAuthStateChange(callback: (event: string, session: unknown) => void) {
    return supabase.auth.onAuthStateChange(callback)
  }
}

// ============= PACKING JOBS API =============
export interface PackingJob {
  id?: string
  user_id: string
  truck_id?: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  items: PackingJobItem[]
  volume_utilization: number
  weight_utilization: number
  total_cost: number
  algorithm: string
  optimization_goal: string
  result_data?: object
  created_at?: string
  updated_at?: string
}

export interface PackingJobItem {
  id?: string
  job_id?: string
  name: string
  length: number
  width: number
  height: number
  weight: number
  quantity: number
  fragile: boolean
  stackable: boolean
  category?: string
  position_x?: number
  position_y?: number
  position_z?: number
  rotation?: string
  is_packed?: boolean
}

export const packingJobsSupabaseApi = {
  async createJob(job: Omit<PackingJob, 'id' | 'created_at' | 'updated_at'>): Promise<PackingJob> {
    const { data, error } = await supabase
      .from('packing_jobs')
      .insert(job)
      .select()
      .single()
    if (error) throw error
    return data as PackingJob
  },

  async addJobItems(items: Omit<PackingJobItem, 'id'>[]): Promise<PackingJobItem[]> {
    const { data, error } = await supabase
      .from('packing_items')
      .insert(items)
      .select()
    if (error) throw error
    return data as PackingJobItem[]
  },

  async getUserJobs(limit = 10): Promise<PackingJob[]> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new Error('Not authenticated')

    const { data, error } = await supabase
      .from('packing_jobs')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw error
    return (data as PackingJob[]) || []
  },

  async getJobItems(jobId: string): Promise<PackingJobItem[]> {
    const { data, error } = await supabase
      .from('packing_items')
      .select('*')
      .eq('job_id', jobId)
    if (error) throw error
    return (data as PackingJobItem[]) || []
  },

  async updateJob(id: string, data: Partial<PackingJob>): Promise<PackingJob> {
    const { data: result, error } = await supabase
      .from('packing_jobs')
      .update(data)
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return result as PackingJob
  },

  async deleteJob(id: string): Promise<void> {
    await supabase.from('packing_items').delete().eq('job_id', id)
    const { error } = await supabase
      .from('packing_jobs')
      .delete()
      .eq('id', id)
    if (error) throw error
  }
}

// ============= NOTIFICATIONS API =============
export interface Notification {
  id: string
  user_id: string
  title: string
  message: string
  type: 'info' | 'success' | 'warning' | 'error'
  is_read: boolean
  action_url?: string
  action_label?: string
  created_at: string
  read_at?: string
}

export const notificationsSupabaseApi = {
  async create(notification: { title: string; message: string; type: Notification['type']; action_url?: string; action_label?: string }): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return

    const { error } = await supabase
      .from('notifications')
      .insert({ ...notification, user_id: user.id, is_read: false })
    if (error) throw error
  },

  async getUnreadCount(): Promise<number> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return 0

    const { count, error } = await supabase
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('is_read', false)
    if (error) throw error
    return count || 0
  },

  async getNotifications(limit = 20): Promise<Notification[]> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []

    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw error
    return (data as Notification[]) || []
  },

  async markAsRead(id: string): Promise<void> {
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('id', id)
    if (error) throw error
  },

  async markAllAsRead(): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return

    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('user_id', user.id)
      .eq('is_read', false)
    if (error) throw error
  },

  async clearAll(): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return

    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('user_id', user.id)
    if (error) throw error
  },

  subscribeToNotifications(userId: string, callback: (payload: unknown) => void) {
    return supabase
      .channel(`notifications:${userId}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        callback
      )
      .subscribe()
  },

  unsubscribe(channel: ReturnType<typeof supabase.channel>) {
    supabase.removeChannel(channel)
  }
}

// ============= ANALYTICS EVENTS API =============
export interface AnalyticsEvent {
  id?: string
  user_id?: string
  event_type: string
  event_data?: object
  session_id?: string
  created_at?: string
}

export const analyticsSupabaseApi = {
  async trackEvent(event: Omit<AnalyticsEvent, 'id' | 'created_at'>): Promise<void> {
    const { error } = await supabase
      .from('analytics_events')
      .insert(event)
    if (error) throw error
  },

  async getWeeklyPackingCounts(): Promise<{ day: string; count: number }[]> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []

    const sevenDaysAgo = new Date()
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)

    const { data, error } = await supabase
      .from('packing_jobs')
      .select('created_at')
      .eq('user_id', user.id)
      .gte('created_at', sevenDaysAgo.toISOString())

    if (error) throw error

    // Group by day
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const counts = days.map(day => ({ day, count: 0 }))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- packingJobs join result doesn't have a generated Supabase type
    data?.forEach((job: any) => {
      const date = new Date(job.created_at)
      const dayIndex = date.getDay()
      counts[dayIndex].count++
    })

    return counts
  },

  async getRecentActivity(limit = 5): Promise<AnalyticsEvent[]> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []

    const { data, error } = await supabase
      .from('analytics_events')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw error
    return (data as AnalyticsEvent[]) || []
  }
}

// ============= SALE ORDER TYPES =============
export interface SaleOrder {
  id: string
  order_number: string
  customer_id: string | null
  customer_name?: string
  status: 'pending' | 'processing' | 'packed' | 'shipped' | 'completed' | 'delivered' | 'cancelled'
  total_items: number
  total_weight: number
  total_volume: number
  delivery_city: string
  created_at?: string
  updated_at?: string
}

export interface SaleOrderItem {
  id: string
  order_id: string
  product_code?: string
  product_name: string
  length: number
  width: number
  height: number
  weight: number
  quantity: number
  created_at?: string
}

// ============= SALE ORDERS API =============
export const saleOrdersSupabaseApi = {
  async getAll(): Promise<SaleOrder[]> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []

    const { data, error } = await supabase
      .from('sale_orders')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
    if (error) throw error
    return (data as SaleOrder[]) || []
  },

  async getById(id: string): Promise<(SaleOrder & { items: SaleOrderItem[] }) | null> {
    const { data: order, error: orderError } = await supabase
      .from('sale_orders')
      .select('*')
      .eq('id', id)
      .single()
    if (orderError) throw orderError

    const { data: items, error: itemsError } = await supabase
      .from('sale_order_items')
      .select('*')
      .eq('order_id', id)
    if (itemsError) throw itemsError

    return { ...order, items: items || [] } as SaleOrder & { items: SaleOrderItem[] }
  },

  async create(order: Omit<SaleOrder, 'id' | 'created_at' | 'updated_at'>, items: Omit<SaleOrderItem, 'id' | 'created_at' | 'order_id'>[]): Promise<SaleOrder> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new Error('Not authenticated')

    // Create order
    const { data: newOrder, error: orderError } = await supabase
      .from('sale_orders')
      .insert({ ...order, user_id: user.id })
      .select()
      .single()
    if (orderError) throw orderError

    // Create items
    if (items.length > 0) {
      const { error: itemsError } = await supabase
        .from('sale_order_items')
        .insert(items.map(item => ({
          ...item,
          order_id: newOrder.id,
          product_code: item.product_name.toUpperCase().replace(/\s+/g, '-').slice(0, 20)
        })))
      if (itemsError) throw itemsError
    }

    return newOrder as SaleOrder
  },

  async updateStatus(id: string, status: SaleOrder['status']): Promise<SaleOrder> {
    const { data, error } = await supabase
      .from('sale_orders')
      .update({ status })
      .eq('id', id)
      .select()
      .single()
    if (error) throw error
    return data as SaleOrder
  },

  async delete(id: string): Promise<void> {
    // Items will be deleted via cascade
    const { error } = await supabase
      .from('sale_orders')
      .delete()
      .eq('id', id)
    if (error) throw error
  },

  async getRecent(limit = 3): Promise<SaleOrder[]> {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []

    const { data, error } = await supabase
      .from('sale_orders')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw error
    return (data as SaleOrder[]) || []
  }
}

// ============= REALTIME SUBSCRIPTIONS =============
export const realtimeSupabase = {
  subscribeToShipments(callback: (payload: unknown) => void) {
    return supabase
      .channel('shipments')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shipments' }, callback)
      .subscribe()
  },

  subscribeToTrucks(callback: (payload: unknown) => void) {
    return supabase
      .channel('trucks')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trucks' }, callback)
      .subscribe()
  },

  unsubscribe(channel: ReturnType<typeof supabase.channel>) {
    supabase.removeChannel(channel)
  }
}

// ============= DOMAIN-SPECIFIC SERVICE EXPORTS =============
// Re-export from specialized service files for convenience
export * from './adminSupabaseApi'
export * from './agencySupabaseApi'
export * from './customerSupabaseApi'
