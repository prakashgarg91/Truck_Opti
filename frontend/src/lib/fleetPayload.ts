import { catalogPayloadKg } from './truckCatalog'

/**
 * Truck payload (kg) entry for the Fleet page (OPS-1). Load planning leaves out a truck without a payload,
 * so Add Truck requires one and Edit payload corrects it. The server applies the same bounds
 * (supabase/migrations/20261210050000_fleet_payload_edit.sql).
 */

/** Upper bound for one truck's rated payload: well above the heaviest multi-axle Indian goods vehicle. */
export const PAYLOAD_MAX_KG = 60000

export type PayloadValidation = { ok: true; value: number } | { ok: false; message: string }

export function validatePayloadKg(input: string): PayloadValidation {
  const text = input.trim().replace(/,/g, '')
  if (text === '') return { ok: false, message: 'Payload (kg) is required' }
  if (!/^-?\d+(\.\d+)?$/.test(text)) return { ok: false, message: 'Enter the payload in kg, as a number' }
  const value = Number(text)
  if (!Number.isFinite(value)) return { ok: false, message: 'Enter the payload in kg, as a number' }
  if (value <= 0) return { ok: false, message: 'Payload must be more than 0 kg' }
  if (value > PAYLOAD_MAX_KG) {
    return { ok: false, message: 'Payload cannot be more than 60,000 kg. Check the rated payload in the RC book.' }
  }
  if (/\.\d{3,}$/.test(text)) return { ok: false, message: 'Use at most 2 decimal places' }
  return { ok: true, value }
}

/**
 * The payload field's value after the model changes: the picked model's catalog payload while the user has
 * not typed their own, otherwise what they typed.
 */
export function payloadPrefill(vehicleType: string, current: string, touched: boolean): string {
  if (touched) return current
  const catalog = catalogPayloadKg(vehicleType)
  return catalog != null && catalog > 0 ? String(catalog) : current
}
