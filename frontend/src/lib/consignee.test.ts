import { describe, expect, it } from 'vitest'
import {
  CONSIGNEE_NAME_MAX,
  checkConsigneeDraft,
  consigneeEditable,
  formatConsigneePhone,
} from './consignee'

describe('consigneeEditable', () => {
  it('is open until the goods are delivered', () => {
    for (const status of ['created', 'picked_up', 'in_transit']) expect(consigneeEditable(status)).toBe(true)
  })

  it('is locked from delivery on, and for unknown or missing statuses', () => {
    for (const status of ['delivered', 'receipt_confirmed', 'disputed', 'weird', '']) expect(consigneeEditable(status)).toBe(false)
    expect(consigneeEditable(null)).toBe(false)
    expect(consigneeEditable(undefined)).toBe(false)
  })
})

describe('checkConsigneeDraft', () => {
  it('accepts an empty consignee (no name, no phone)', () => {
    expect(checkConsigneeDraft({ name: '  ', phone: '' })).toEqual({ ok: true, name: null, phone: null })
  })

  it('trims the name and normalises a typed phone to E.164', () => {
    expect(checkConsigneeDraft({ name: '  Ravi Traders ', phone: '98200 11122' })).toEqual({
      ok: true,
      name: 'Ravi Traders',
      phone: '+919820011122',
    })
    expect(checkConsigneeDraft({ name: '', phone: '+91 98200-11122' })).toEqual({ ok: true, name: null, phone: '+919820011122' })
  })

  it('refuses a phone that is not an Indian or E.164 number, naming the phone field', () => {
    const r = checkConsigneeDraft({ name: 'X', phone: '12345' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.field).toBe('phone')
      expect(r.message).toMatch(/valid Indian mobile number/)
    }
  })

  it('refuses a name over the limit, naming the name field', () => {
    const r = checkConsigneeDraft({ name: 'N'.repeat(CONSIGNEE_NAME_MAX + 1), phone: '' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.field).toBe('name')
  })

  it('accepts a name of exactly the limit', () => {
    expect(checkConsigneeDraft({ name: 'N'.repeat(CONSIGNEE_NAME_MAX), phone: '' }).ok).toBe(true)
  })
})

describe('formatConsigneePhone', () => {
  it('groups an Indian E.164 number for display', () => {
    expect(formatConsigneePhone('+919820011122')).toBe('+91 98200 11122')
  })

  it('leaves any other number as stored', () => {
    expect(formatConsigneePhone('+442079460958')).toBe('+442079460958')
  })
})
