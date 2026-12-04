/**
 * WhatsApp click-to-send links (#70 item 2, step 1).
 *
 * Nothing here sends a message. A wa.me link opens WhatsApp with the text filled in, and the
 * agency's staff member taps send. No provider, no templates, no automated sending.
 *
 * The phone rules mirror agency_messaging_phone_e164 in
 * supabase/migrations/20261206030000_messaging_consents.sql. The database is the authority when
 * a consent is recorded; this module only decides whether the link can be built.
 *
 * Message text carries no sensitive identifiers: no PAN, bank account, licence number or Aadhaar.
 * The builders take only the fields listed in their input types, and `assertNoSensitiveText`
 * refuses any text that looks like one of those identifiers.
 */

const E164 = /^\+[1-9][0-9]{7,14}$/
const INDIAN_LOCAL = /^[6-9][0-9]{9}$/
const INDIAN_TRUNK = /^0[6-9][0-9]{9}$/
const INDIAN_CC = /^91[6-9][0-9]{9}$/
const INDIAN_PLUS = /^\+91[6-9][0-9]{9}$/

/** Normalise a typed or stored phone number to E.164. Returns null when it is not a valid number. */
export function normaliseIndianPhone(input: string | null | undefined): string | null {
  const v = String(input ?? '').replace(/[\s\-().]/g, '')
  let e164: string | null = null
  if (v.startsWith('+91')) e164 = INDIAN_PLUS.test(v) ? v : null
  else if (E164.test(v)) e164 = v
  else if (INDIAN_LOCAL.test(v)) e164 = `+91${v}`
  else if (INDIAN_TRUNK.test(v)) e164 = `+91${v.slice(1)}`
  else if (INDIAN_CC.test(v)) e164 = `+${v}`
  else if (INDIAN_PLUS.test(v)) e164 = v
  return e164 && E164.test(e164) ? e164 : null
}

// Identifiers that must never appear in a WhatsApp message built here.
const SENSITIVE_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'PAN', pattern: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/ },
  { label: 'Aadhaar', pattern: /\b[0-9]{4}\s?[0-9]{4}\s?[0-9]{4}\b/ },
  { label: 'bank account', pattern: /\b[0-9]{9,18}\b/ },
  { label: 'licence number', pattern: /\b(?:[A-Z]{2}[-\s]?[0-9]{2}\s?[0-9]{4}\d{6,7}|DL[-\s]?[0-9A-Z]{10,})\b/i },
]

/** Throws when the text contains an identifier that must not be sent by WhatsApp. */
export function assertNoSensitiveText(text: string): void {
  for (const { label, pattern } of SENSITIVE_PATTERNS) {
    if (pattern.test(text)) throw new Error(`WhatsApp message refused: text contains a ${label}.`)
  }
}

const STATUS_LABELS: Record<string, string> = {
  created: 'Booked',
  picked_up: 'Picked up',
  in_transit: 'In transit',
  delivered: 'Delivered',
  receipt_confirmed: 'Receipt confirmed',
  disputed: 'Disputed',
  pending: 'Trip assigned',
  accepted: 'Trip accepted',
}

/** Human label for a consignment or job status. Unknown values read as "Updated". */
export function whatsappStatusLabel(status: string | null | undefined): string {
  return (status && STATUS_LABELS[status]) || 'Updated'
}

export interface TripMessageFacts {
  agencyName?: string
  grNumber?: string
  pickupCity?: string
  dropCity?: string
  status?: string
  /** Public tracking link (/t/<token>). Only the link is added; the token is the link itself. */
  trackingUrl?: string
}

/**
 * Consignment or trip update text. Only the facts above are used. Every line is optional, so a
 * sparse record still produces a short, accurate message.
 */
export function buildTripMessage(facts: TripMessageFacts): string {
  const lines: string[] = []
  const agency = facts.agencyName?.trim()
  lines.push(agency ? `Update from ${agency}.` : 'Update from your transport agency.')
  const parts: string[] = []
  if (facts.grNumber?.trim()) parts.push(`GR ${facts.grNumber.trim()}`)
  if (facts.pickupCity?.trim() || facts.dropCity?.trim()) {
    parts.push(`${facts.pickupCity?.trim() || '?'} to ${facts.dropCity?.trim() || '?'}`)
  }
  if (parts.length) lines.push(parts.join(', ') + '.')
  if (facts.status) lines.push(`Status: ${whatsappStatusLabel(facts.status)}.`)
  if (facts.trackingUrl?.trim()) lines.push(`Track it here: ${facts.trackingUrl.trim()}`)
  const text = lines.join('\n')
  assertNoSensitiveText(lines.filter((l) => !l.startsWith('Track it here:')).join('\n'))
  return text
}

/** Short driver notice for the driver roster. No trip, money or identity data. */
export function buildDriverNoticeMessage(driverName?: string | null): string {
  const name = driverName?.trim()
  const greeting = name ? `Hello ${name},` : 'Hello,'
  const text = `${greeting} this is your transport agency. Please call the dispatcher for your trip details.`
  assertNoSensitiveText(text)
  return text
}

/** wa.me click-to-send link. Throws for an invalid number, so a bad link is never rendered. */
export function buildWaLink(phone: string, message: string): string {
  const e164 = normaliseIndianPhone(phone)
  if (!e164) throw new Error('Phone number is not valid for WhatsApp.')
  const digits = e164.slice(1)
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`
}
