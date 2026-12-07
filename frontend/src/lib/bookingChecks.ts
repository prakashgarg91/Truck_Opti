import { catalogLabel, formatPayload, getTruckCatalog, type TruckCatalogEntry } from './truckCatalog'

/**
 * Booking form checks (gap audit BOOK-15, BOOK-22).
 */

export type WeightCheck =
  | { ok: true }
  | { ok: false; payloadKg: number; entry: TruckCatalogEntry; suggestion: TruckCatalogEntry | null }

/**
 * BOOK-15: the load must fit the chosen truck's rated payload. When it does not, the smallest catalog truck that
 * carries it is suggested. An unknown vehicle code has no payload to check against and is not blocked here.
 */
export function checkWeightForVehicle(
  weightKg: number,
  vehicleCode: string,
  catalog: readonly TruckCatalogEntry[] = getTruckCatalog()
): WeightCheck {
  const entry = catalog.find((e) => e.code === vehicleCode)
  if (!entry || !Number.isFinite(weightKg) || weightKg <= entry.payloadKg) return { ok: true }
  const suggestion =
    [...catalog]
      .filter((e) => e.payloadKg >= weightKg)
      .sort((a, b) => a.payloadKg - b.payloadKg || a.name.localeCompare(b.name))[0] ?? null
  return { ok: false, payloadKg: entry.payloadKg, entry, suggestion }
}

/** The plain message for an overweight booking, or null when the weight fits. */
export function weightProblem(
  weightKg: number,
  vehicleCode: string,
  catalog: readonly TruckCatalogEntry[] = getTruckCatalog()
): string | null {
  const check = checkWeightForVehicle(weightKg, vehicleCode, catalog)
  if (check.ok) return null
  const head = `${catalogLabel(check.entry)} carries up to ${formatPayload(check.payloadKg)}.`
  return check.suggestion
    ? `${head} Choose ${catalogLabel(check.suggestion)} or a bigger truck.`
    : `${head} No truck type here carries ${formatPayload(weightKg)}: split the load into more than one booking.`
}

/** BOOK-22: today's date in the device's own time zone, as a date input value (YYYY-MM-DD). */
export function localDateInputMin(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
