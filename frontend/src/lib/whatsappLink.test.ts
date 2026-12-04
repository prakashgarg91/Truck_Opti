import { describe, expect, it } from 'vitest'
import {
  assertNoSensitiveText,
  buildDriverNoticeMessage,
  buildTripMessage,
  buildWaLink,
  normaliseIndianPhone,
  whatsappStatusLabel,
} from './whatsappLink'

describe('normaliseIndianPhone', () => {
  it.each([
    ['98100 00000', '+919810000000'],
    ['+91 98100-00000', '+919810000000'],
    ['09810000000', '+919810000000'],
    ['919810000000', '+919810000000'],
    ['(981) 000.0000', '+919810000000'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('normalises %j to %s', (input, expected) => {
    expect(normaliseIndianPhone(input)).toBe(expected)
  })

  it.each([
    ['12345'],
    ['5812345678'],
    ['+1'],
    ['abc'],
    ['98100 0000'],
    ['+91 5812345678'],
    ['0981000000000'],
    [''],
    [null],
    [undefined],
  ])('rejects %j', (input) => {
    expect(normaliseIndianPhone(input as string | null | undefined)).toBeNull()
  })
})

describe('buildWaLink', () => {
  it('builds a wa.me link with the country code and no plus sign', () => {
    const url = buildWaLink('98100 00000', 'Hello')
    expect(url.startsWith('https://wa.me/919810000000?text=')).toBe(true)
  })

  it('URL-encodes the message so spaces, newlines, ampersands and the tracking link survive', () => {
    const message = 'Update from Acme.\nGR AGY/2026-27/000001 & more\nTrack it here: https://example.com/t/abc?x=1'
    const url = buildWaLink('+919810000000', message)
    const encoded = url.split('?text=')[1]
    expect(decodeURIComponent(encoded)).toBe(message)
    expect(encoded).not.toMatch(/[ \n]/)
    expect(encoded).toContain('%0A')
    expect(encoded).toContain('%26')
  })

  it('refuses an invalid number instead of building a link', () => {
    expect(() => buildWaLink('12345', 'Hi')).toThrow(/not valid for WhatsApp/)
  })
})

describe('buildTripMessage', () => {
  it('includes GR, cities, status and the tracking link', () => {
    const text = buildTripMessage({
      agencyName: 'Acme Logistics',
      grNumber: 'AGY/2026-27/000042',
      pickupCity: 'Delhi',
      dropCity: 'Pune',
      status: 'in_transit',
      trackingUrl: 'https://trucktopti.example/t/abcdef',
    })
    expect(text).toContain('Update from Acme Logistics.')
    expect(text).toContain('GR AGY/2026-27/000042, Delhi to Pune.')
    expect(text).toContain('Status: In transit.')
    expect(text).toContain('Track it here: https://trucktopti.example/t/abcdef')
  })

  it('stays short and accurate for a sparse record', () => {
    expect(buildTripMessage({})).toBe('Update from your transport agency.')
    expect(buildTripMessage({ dropCity: 'Pune', status: 'delivered' })).toBe(
      'Update from your transport agency.\n? to Pune.\nStatus: Delivered.'
    )
  })

  it('only uses the declared facts: extra fields are ignored and never printed', () => {
    const text = buildTripMessage({
      grNumber: 'AGY/2026-27/000001',
      ...({ pan: 'ABCDE1234F', bankAccount: '123456789012', licence: 'MH1220110012345', client: 'Secret Client' } as object),
    } as Parameters<typeof buildTripMessage>[0])
    expect(text).not.toContain('ABCDE1234F')
    expect(text).not.toContain('123456789012')
    expect(text).not.toContain('MH1220110012345')
    expect(text).not.toContain('Secret Client')
  })

  it('refuses a GR or city that carries a PAN, Aadhaar, bank account or licence number', () => {
    expect(() => buildTripMessage({ grNumber: 'ABCDE1234F' })).toThrow(/PAN/)
    expect(() => buildTripMessage({ grNumber: '1234 5678 9012' })).toThrow(/Aadhaar/)
    expect(() => buildTripMessage({ pickupCity: '1234567890' })).toThrow(/bank account/)
    expect(() => buildTripMessage({ dropCity: 'MH1220110012345' })).toThrow(/licence/)
  })

  it('maps known statuses and reads unknown ones as Updated', () => {
    expect(whatsappStatusLabel('picked_up')).toBe('Picked up')
    expect(whatsappStatusLabel('accepted')).toBe('Trip accepted')
    expect(whatsappStatusLabel('mystery')).toBe('Updated')
    expect(whatsappStatusLabel(null)).toBe('Updated')
  })
})

describe('buildDriverNoticeMessage', () => {
  it('greets the driver by name and asks them to call the dispatcher', () => {
    expect(buildDriverNoticeMessage('Ramesh')).toBe(
      'Hello Ramesh, this is your transport agency. Please call the dispatcher for your trip details.'
    )
    expect(buildDriverNoticeMessage(null)).toMatch(/^Hello, this is/)
  })
})

describe('assertNoSensitiveText', () => {
  it('passes plain operational text', () => {
    expect(() => assertNoSensitiveText('GR AGY/2026-27/000007 Delhi to Pune. Status: Booked.')).not.toThrow()
  })
})
