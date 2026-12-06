import { describe, expect, it } from 'vitest'
import { PAYLOAD_MAX_KG, payloadPrefill, validatePayloadKg } from './fleetPayload'

// OPS-1: every truck needs a payload for load planning. The Add Truck form and the Edit payload action both
// run this validation, and the server applies the same bounds (20261210050000_fleet_payload_edit.sql).

describe('validatePayloadKg', () => {
  it('accepts a positive payload up to the upper bound and returns it as a number', () => {
    expect(validatePayloadKg('4000')).toEqual({ ok: true, value: 4000 })
    expect(validatePayloadKg(' 2500.5 ')).toEqual({ ok: true, value: 2500.5 })
    expect(validatePayloadKg('1')).toEqual({ ok: true, value: 1 })
    expect(validatePayloadKg(String(PAYLOAD_MAX_KG))).toEqual({ ok: true, value: PAYLOAD_MAX_KG })
  })

  it('accepts thousands separators', () => {
    expect(validatePayloadKg('15,000')).toEqual({ ok: true, value: 15000 })
  })

  it('requires a value', () => {
    for (const empty of ['', '   ']) {
      const r = validatePayloadKg(empty)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.message).toBe('Payload (kg) is required')
    }
  })

  it('refuses text, zero, negative and non-finite values', () => {
    for (const bad of ['abc', '4t', '0', '-100', 'Infinity', 'NaN', '1e400']) {
      const r = validatePayloadKg(bad)
      expect(r.ok, bad).toBe(false)
    }
    const zero = validatePayloadKg('0')
    if (!zero.ok) expect(zero.message).toBe('Payload must be more than 0 kg')
    const text = validatePayloadKg('4t')
    if (!text.ok) expect(text.message).toBe('Enter the payload in kg, as a number')
  })

  it('refuses a payload above the realistic upper bound', () => {
    const r = validatePayloadKg(String(PAYLOAD_MAX_KG + 1))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe('Payload cannot be more than 60,000 kg. Check the rated payload in the RC book.')
    expect(PAYLOAD_MAX_KG).toBe(60000)
  })

  it('refuses more than two decimal places', () => {
    const r = validatePayloadKg('100.123')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe('Use at most 2 decimal places')
  })
})

describe('payloadPrefill', () => {
  it('prefills the catalog payload of the picked model while the user has not typed one', () => {
    expect(payloadPrefill('eicher_14ft', '', false)).toBe('4000')
    expect(payloadPrefill('tata_ace', '4000', false)).toBe('750')
  })

  it("keeps the user's own value once they have edited the field", () => {
    expect(payloadPrefill('tata_ace', '3800', true)).toBe('3800')
    expect(payloadPrefill('tata_ace', '', true)).toBe('')
  })

  it('leaves the field as it is for a model without a catalog payload', () => {
    expect(payloadPrefill('unknown_model', '1234', false)).toBe('1234')
    expect(payloadPrefill('unknown_model', '', false)).toBe('')
  })
})
