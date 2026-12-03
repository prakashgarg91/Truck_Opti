import { useEffect, useSyncExternalStore } from 'react'
import { isSupabaseConfigured, supabase } from './supabase'

/**
 * The one truck catalog every screen reads (roadmap #64).
 *
 * Source of truth: the cloud `public.trucks` table, keyed by `code`, body
 * dimensions in METRES, payload in kg, cost in rupees per km. The built-in list
 * below is the same seed (supabase/migrations/20260212000000_production_setup.sql
 * plus the codes from 20261008000000_agency_fleet_foundation.sql) and is used
 * until the cloud list loads, offline, or when the backend is not configured.
 * A test keeps the two in step, so a model added to the table shows up in every
 * label, picker and payload fallback without a code change.
 */
export interface TruckCatalogEntry {
  readonly code: string
  readonly name: string
  readonly nameHi: string
  readonly lengthM: number
  readonly widthM: number
  readonly heightM: number
  readonly payloadKg: number
  readonly costPerKm: number
}

export const BUILTIN_TRUCK_CATALOG: readonly TruckCatalogEntry[] = [
  { code: 'tata_ace', name: 'Tata Ace', nameHi: 'टाटा एस', lengthM: 2.2, widthM: 1.5, heightM: 1.2, payloadKg: 750, costPerKm: 12 },
  { code: 'tata_407', name: 'Tata 407', nameHi: 'टाटा 407', lengthM: 4.0, widthM: 1.8, heightM: 1.8, payloadKg: 2500, costPerKm: 18 },
  { code: 'eicher_14ft', name: 'Eicher 14ft', nameHi: 'आयशर 14 फुट', lengthM: 4.26, widthM: 1.8, heightM: 1.8, payloadKg: 4000, costPerKm: 22 },
  { code: 'eicher_17ft', name: 'Eicher 17ft', nameHi: 'आयशर 17 फुट', lengthM: 5.18, widthM: 2.1, heightM: 2.1, payloadKg: 6000, costPerKm: 28 },
  { code: 'ashok_19ft', name: 'Ashok Leyland 19ft', nameHi: 'अशोक लीलैंड 19 फुट', lengthM: 5.8, widthM: 2.2, heightM: 2.0, payloadKg: 7000, costPerKm: 30 },
  { code: 'bharatbenz_24ft', name: 'BharatBenz 24ft', nameHi: 'भारत बेंज 24 फुट', lengthM: 7.3, widthM: 2.3, heightM: 2.1, payloadKg: 9000, costPerKm: 35 },
  { code: 'bharatbenz_32ft', name: 'BharatBenz 32ft', nameHi: 'भारत बेंज 32 फुट', lengthM: 9.45, widthM: 2.4, heightM: 2.15, payloadKg: 15000, costPerKm: 45 },
  { code: 'volvo_40ft', name: 'Volvo 40ft Container', nameHi: 'वोल्वो 40 फुट', lengthM: 12.0, widthM: 2.35, heightM: 2.4, payloadKg: 25000, costPerKm: 60 },
]

/** "750 kg" under a tonne, otherwise tonnes with at most one decimal: "2.5T", "15T". */
export function formatPayload(payloadKg: number): string {
  if (!Number.isFinite(payloadKg) || payloadKg <= 0) return 'payload not set'
  if (payloadKg < 1000) return `${Math.round(payloadKg)} kg`
  const tonnes = Math.round(payloadKg / 100) / 10
  return `${tonnes}T`
}

/** The label users see for a catalog entry, for example "Eicher 14ft (4T)". */
export function catalogLabel(entry: TruckCatalogEntry): string {
  return `${entry.name} (${formatPayload(entry.payloadKg)})`
}

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

/**
 * Validates one `public.trucks` row. Postgres NUMERIC can arrive as a string.
 * A row without a code, a name, positive dimensions or a positive payload is
 * dropped rather than guessed.
 */
export function catalogEntryFromRow(row: Record<string, unknown>): TruckCatalogEntry | null {
  const code = typeof row.code === 'string' ? row.code.trim() : ''
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  const lengthM = num(row.length)
  const widthM = num(row.width)
  const heightM = num(row.height)
  const payloadKg = num(row.capacity)
  const cost = num(row.cost_per_km)
  if (!code || !name) return null
  if (![lengthM, widthM, heightM, payloadKg].every((v) => Number.isFinite(v) && v > 0)) return null
  return {
    code,
    name,
    nameHi: typeof row.name_hi === 'string' && row.name_hi.trim() ? row.name_hi.trim() : name,
    lengthM,
    widthM,
    heightM,
    payloadKg,
    costPerKm: Number.isFinite(cost) && cost >= 0 ? cost : 0,
  }
}

/** Sorts small to large by payload, then by name, so pickers read in a sensible order. */
function sorted(entries: readonly TruckCatalogEntry[]): readonly TruckCatalogEntry[] {
  return [...entries].sort((a, b) => a.payloadKg - b.payloadKg || a.name.localeCompare(b.name))
}

let current: readonly TruckCatalogEntry[] = sorted(BUILTIN_TRUCK_CATALOG)
let byCode = new Map(current.map((e) => [e.code, e]))
let loadState: 'idle' | 'loading' | 'loaded' = 'idle'
const listeners = new Set<() => void>()

export function getTruckCatalog(): readonly TruckCatalogEntry[] {
  return current
}

export function catalogEntry(code: string | null | undefined): TruckCatalogEntry | null {
  if (!code) return null
  return byCode.get(code) ?? null
}

/** Rated payload for a catalog code in kg, or null when the code is unknown. */
export function catalogPayloadKg(code: string | null | undefined): number | null {
  return catalogEntry(code)?.payloadKg ?? null
}

/**
 * Replaces the catalog with cloud rows. An empty or wholly invalid list keeps
 * the current catalog, so a failed or blocked read never empties a picker.
 */
export function setTruckCatalog(rows: readonly Record<string, unknown>[]): void {
  const entries = rows.map(catalogEntryFromRow).filter((e): e is TruckCatalogEntry => e !== null)
  if (entries.length === 0) return
  const unique = new Map<string, TruckCatalogEntry>()
  for (const e of entries) unique.set(e.code, e)
  current = sorted([...unique.values()])
  byCode = new Map(current.map((e) => [e.code, e]))
  listeners.forEach((l) => l())
}

/** Test helper: back to the built-in list and not loaded. */
export function resetTruckCatalog(): void {
  current = sorted(BUILTIN_TRUCK_CATALOG)
  byCode = new Map(current.map((e) => [e.code, e]))
  loadState = 'idle'
  listeners.forEach((l) => l())
}

type CatalogReader = () => PromiseLike<{ data: unknown; error: unknown }>

const defaultReader: CatalogReader = () =>
  supabase.from('trucks').select('code,name,name_hi,length,width,height,capacity,cost_per_km')

/**
 * Loads the cloud catalog once per page load. Failure is silent by design: the
 * built-in list stays, and every screen still works.
 */
export async function loadTruckCatalog(read: CatalogReader = defaultReader, force = false): Promise<void> {
  if (!force && loadState !== 'idle') return
  let configured = false
  try {
    configured = read !== defaultReader || isSupabaseConfigured === true
  } catch {
    configured = false
  }
  if (!configured) {
    loadState = 'loaded'
    return
  }
  loadState = 'loading'
  try {
    const { data, error } = await read()
    if (!error && Array.isArray(data)) setTruckCatalog(data as Record<string, unknown>[])
  } catch {
    // keep the built-in list
  } finally {
    loadState = 'loaded'
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The catalog as React state; the first caller starts the cloud read. */
export function useTruckCatalog(): readonly TruckCatalogEntry[] {
  useEffect(() => {
    void loadTruckCatalog()
  }, [])
  return useSyncExternalStore(subscribe, getTruckCatalog, getTruckCatalog)
}
