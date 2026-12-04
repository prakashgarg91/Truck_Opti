import { normaliseIndianPhone } from './whatsappLink'

/**
 * Consignee of an LR (#70 follow-up): the receiving party's name and the WhatsApp phone the agency
 * messages. Pure rules only; the database (20261207030000_consignee_phone.sql) is the authority.
 */

export const CONSIGNEE_NAME_MAX = 120

/** Statuses in which the consignee may still change. Once delivered (or later) the consignee is locked. */
const EDITABLE_STATUSES: ReadonlySet<string> = new Set(['created', 'picked_up', 'in_transit'])

export function consigneeEditable(status: string | null | undefined): boolean {
  return typeof status === 'string' && EDITABLE_STATUSES.has(status)
}

export interface ConsigneeDraft {
  name: string
  phone: string
}

export type ConsigneeDraftCheck =
  | { ok: true; name: string | null; phone: string | null }
  | { ok: false; field: 'name' | 'phone'; message: string }

export const CONSIGNEE_PHONE_MESSAGE = 'Enter a valid Indian mobile number (10 digits), or a number with its country code.'
export const CONSIGNEE_NAME_MESSAGE = `The consignee name can be up to ${CONSIGNEE_NAME_MAX} characters.`

/**
 * Checks a typed consignee before it is sent. An empty phone is allowed (no WhatsApp for this LR);
 * a typed phone must normalise to E.164. The returned phone is the value the server should store.
 */
export function checkConsigneeDraft(draft: ConsigneeDraft): ConsigneeDraftCheck {
  const name = draft.name.trim()
  if (name.length > CONSIGNEE_NAME_MAX) return { ok: false, field: 'name', message: CONSIGNEE_NAME_MESSAGE }
  const typedPhone = draft.phone.trim()
  if (typedPhone === '') return { ok: true, name: name || null, phone: null }
  const phone = normaliseIndianPhone(typedPhone)
  if (phone === null) return { ok: false, field: 'phone', message: CONSIGNEE_PHONE_MESSAGE }
  return { ok: true, name: name || null, phone }
}

/** Display form of a stored E.164 phone: "+91 98200 11122" for Indian numbers, otherwise unchanged. */
export function formatConsigneePhone(e164: string): string {
  const m = /^\+91([6-9][0-9]{4})([0-9]{5})$/.exec(e164)
  return m ? `+91 ${m[1]} ${m[2]}` : e164
}
