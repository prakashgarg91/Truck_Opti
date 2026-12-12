// #137 Preventive maintenance: when is each truck's next service due?
//
// A truck may have a service interval in km and/or months, with the odometer and date of its last
// service (20261212120000_truck_service_schedule.sql). The latest odometer comes from fuel fills.
// "Soon" means within SERVICE_SOON_KM km or SERVICE_SOON_DAYS days; whichever limit comes first decides.

export const SERVICE_SOON_KM = 1000
export const SERVICE_SOON_DAYS = 15

export interface ServiceScheduleFields {
  service_interval_km?: number | null
  service_interval_months?: number | null
  last_service_on?: string | null
  last_service_km?: number | null
}

export type ServiceLevel = 'overdue' | 'soon' | 'ok'

export interface ServiceDue {
  level: ServiceLevel
  /** Km left before the km limit (negative once past it); null when there is no km limit or no odometer. */
  kmLeft: number | null
  /** YYYY-MM-DD when the months limit falls; null when there is no months limit. */
  dueOn: string | null
  /** True when a km interval is set but no fuel fill has given an odometer reading yet. */
  odometerUnknown: boolean
}

/** Adds whole months to a YYYY-MM-DD date, keeping the day where it exists (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const total = (m - 1) + months
  const year = y + Math.floor(total / 12)
  const month = ((total % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Math.min(d, lastDay)
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000)
}

/** Today in India as YYYY-MM-DD. */
export function indiaToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** Null when the truck has no schedule at all. */
export function serviceDue(truck: ServiceScheduleFields, latestOdometerKm: number | null, today: string): ServiceDue | null {
  const intervalKm = truck.service_interval_km ?? null
  const intervalMonths = truck.service_interval_months ?? null
  const hasKm = intervalKm != null && truck.last_service_km != null
  const hasMonths = intervalMonths != null && !!truck.last_service_on
  if (!hasKm && !hasMonths) return null

  const kmLeft = hasKm && latestOdometerKm != null ? (truck.last_service_km as number) + (intervalKm as number) - latestOdometerKm : null
  const dueOn = hasMonths ? addMonths(truck.last_service_on as string, intervalMonths as number) : null
  const daysLeft = dueOn ? daysBetween(today, dueOn) : null

  let level: ServiceLevel = 'ok'
  if ((kmLeft != null && kmLeft <= 0) || (daysLeft != null && daysLeft < 0)) level = 'overdue'
  else if ((kmLeft != null && kmLeft <= SERVICE_SOON_KM) || (daysLeft != null && daysLeft <= SERVICE_SOON_DAYS)) level = 'soon'

  return { level, kmLeft, dueOn, odometerUnknown: hasKm && latestOdometerKm == null }
}

/** Highest odometer reading per truck from fuel fills. */
export function latestOdometers(logs: { truck_id: string; odometer_km: number }[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const log of logs) {
    if (!Number.isFinite(log.odometer_km)) continue
    const prev = out.get(log.truck_id)
    if (prev == null || log.odometer_km > prev) out.set(log.truck_id, log.odometer_km)
  }
  return out
}

function formatDay(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

const km = (n: number) => `${Math.abs(Math.round(n)).toLocaleString('en-IN')} km`

/** One plain line for a card or a table cell. */
export function describeServiceDue(due: ServiceDue): string {
  const parts: string[] = []
  if (due.kmLeft != null) parts.push(due.kmLeft <= 0 ? `${km(due.kmLeft)} past the km limit` : `in ${km(due.kmLeft)}`)
  if (due.dueOn) parts.push(due.level === 'overdue' && due.kmLeft != null && due.kmLeft > 0 ? `was due ${formatDay(due.dueOn)}` : `by ${formatDay(due.dueOn)}`)
  const head = due.level === 'overdue' ? 'Service overdue' : due.level === 'soon' ? 'Service due soon' : 'Next service'
  let line = parts.length ? `${head}: ${parts.join(' or ')}` : head
  if (due.odometerUnknown) line += due.dueOn ? ' (no odometer from fuel fills yet)' : ' (add a fuel fill with the odometer to track km)'
  return line
}

export interface ServiceForm {
  intervalKm: string
  intervalMonths: string
  lastServiceOn: string
  lastServiceKm: string
}

export interface ServiceValues {
  intervalKm: number | null
  intervalMonths: number | null
  lastServiceOn: string | null
  lastServiceKm: number | null
}

export function serviceFormFrom(truck: ServiceScheduleFields): ServiceForm {
  return {
    intervalKm: truck.service_interval_km != null ? String(truck.service_interval_km) : '',
    intervalMonths: truck.service_interval_months != null ? String(truck.service_interval_months) : '',
    lastServiceOn: truck.last_service_on ?? '',
    lastServiceKm: truck.last_service_km != null ? String(truck.last_service_km) : '',
  }
}

function wholeNumber(raw: string): number | null | 'bad' {
  const s = raw.replace(/,/g, '').trim()
  if (!s) return null
  if (!/^\d+$/.test(s)) return 'bad'
  return Number(s)
}

/** Same limits as the server, so the form explains a problem before saving. */
export function validateServiceForm(form: ServiceForm, today: string): { ok: true; value: ServiceValues } | { ok: false; message: string } {
  const intervalKm = wholeNumber(form.intervalKm)
  const intervalMonths = wholeNumber(form.intervalMonths)
  const lastServiceKm = wholeNumber(form.lastServiceKm)
  const lastServiceOn = form.lastServiceOn.trim() || null
  if (intervalKm === 'bad' || (intervalKm != null && (intervalKm < 500 || intervalKm > 200000))) {
    return { ok: false, message: 'Service interval must be between 500 and 200000 km.' }
  }
  if (intervalMonths === 'bad' || (intervalMonths != null && (intervalMonths < 1 || intervalMonths > 36))) {
    return { ok: false, message: 'Service interval must be between 1 and 36 months.' }
  }
  if (lastServiceOn && (!/^\d{4}-\d{2}-\d{2}$/.test(lastServiceOn) || lastServiceOn > today || lastServiceOn < '2000-01-01')) {
    return { ok: false, message: 'Last service date cannot be in the future.' }
  }
  if (lastServiceKm === 'bad' || (lastServiceKm != null && lastServiceKm > 5000000)) {
    return { ok: false, message: 'Last service odometer must be between 0 and 5000000 km.' }
  }
  if (intervalKm != null && lastServiceKm == null) return { ok: false, message: 'Enter the odometer at the last service to use a km interval.' }
  if (intervalMonths != null && !lastServiceOn) return { ok: false, message: 'Enter the last service date to use a months interval.' }
  return { ok: true, value: { intervalKm, intervalMonths, lastServiceOn, lastServiceKm } }
}
