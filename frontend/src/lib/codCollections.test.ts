import { describe, expect, it } from 'vitest'
import {
  checkCollectionDraft,
  checkDepositDraft,
  checkTermsDraft,
  codErrorMessage,
  codTermsEditable,
  collectionOpen,
  firstOfMonthIst,
  freightTermsLabel,
  isFreightTerms,
  sumPaise,
  todayIst,
  varianceLabel,
} from './codCollections'

// #70 to-pay / COD: the pure rules behind the freight terms panel and the finance reconciliation page.

describe('freight terms', () => {
  it('knows the three terms and labels them', () => {
    expect(isFreightTerms('paid')).toBe(true)
    expect(isFreightTerms('to_pay')).toBe(true)
    expect(isFreightTerms('tbb')).toBe(true)
    expect(isFreightTerms('prepaid')).toBe(false)
    expect(freightTermsLabel('to_pay')).toBe('To pay')
    expect(freightTermsLabel('tbb')).toBe('To be billed (TBB)')
    expect(freightTermsLabel(null)).toBe('Not set')
  })

  it('checks a draft: a blank COD is zero, a decimal is paise, a bad value names its field', () => {
    expect(checkTermsDraft({ terms: 'to_pay', cod: '' })).toEqual({ ok: true, terms: 'to_pay', codPaise: 0 })
    expect(checkTermsDraft({ terms: 'to_pay', cod: '1,250.5' })).toEqual({ ok: true, terms: 'to_pay', codPaise: 125050 })
    expect(checkTermsDraft({ terms: 'to_pay', cod: '12.345' })).toMatchObject({ ok: false, field: 'cod' })
    expect(checkTermsDraft({ terms: 'to_pay', cod: '-5' })).toMatchObject({ ok: false, field: 'cod' })
    expect(checkTermsDraft({ terms: 'nope', cod: '5' })).toMatchObject({ ok: false, field: 'terms' })
  })

  it('is editable only while created or picked up', () => {
    expect(codTermsEditable('created')).toBe(true)
    expect(codTermsEditable('picked_up')).toBe(true)
    expect(codTermsEditable('in_transit')).toBe(false)
    expect(codTermsEditable('delivered')).toBe(false)
    expect(codTermsEditable(undefined)).toBe(false)
  })
})

describe('collection draft', () => {
  const base = { amount: '500', mode: 'cash', date: '2026-12-03', reference: '', remainingPaise: 50000, today: '2026-12-04' }

  it('accepts an amount within what is due, a valid mode and a past date', () => {
    expect(checkCollectionDraft(base)).toEqual({ ok: true, amountPaise: 50000, mode: 'cash', date: '2026-12-03', reference: null })
    expect(checkCollectionDraft({ ...base, mode: 'upi', reference: '  UTR123  ' })).toMatchObject({ ok: true, mode: 'upi', reference: 'UTR123' })
  })

  it('refuses more than is still due, with the amount due in the message', () => {
    const r = checkCollectionDraft({ ...base, amount: '500.01' })
    expect(r).toMatchObject({ ok: false, field: 'amount' })
    if (!r.ok) expect(r.message).toContain('₹500.00')
    const none = checkCollectionDraft({ ...base, remainingPaise: 0 })
    expect(none).toMatchObject({ ok: false, field: 'amount' })
  })

  it('refuses a future date, an unknown mode, a blank amount and a long reference', () => {
    expect(checkCollectionDraft({ ...base, date: '2026-12-05' })).toMatchObject({ ok: false, field: 'date' })
    expect(checkCollectionDraft({ ...base, mode: 'cheque' })).toMatchObject({ ok: false, field: 'mode' })
    expect(checkCollectionDraft({ ...base, amount: '' })).toMatchObject({ ok: false, field: 'amount' })
    expect(checkCollectionDraft({ ...base, reference: 'R'.repeat(81) })).toMatchObject({ ok: false, field: 'reference' })
  })
})

describe('deposit draft', () => {
  const base = { amount: '300', date: '2026-12-03', reference: 'BANK-1', selectedPaise: 30000, today: '2026-12-04' }

  it('accepts a deposit that matches the ticked collections exactly', () => {
    expect(checkDepositDraft(base)).toEqual({ ok: true, depositedPaise: 30000, date: '2026-12-03', reference: 'BANK-1' })
  })

  it('refuses no selection, a partial or surplus amount, and a future date', () => {
    expect(checkDepositDraft({ ...base, selectedPaise: 0 })).toMatchObject({ ok: false, field: 'selection' })
    const short = checkDepositDraft({ ...base, amount: '299.99' })
    expect(short).toMatchObject({ ok: false, field: 'amount' })
    if (!short.ok) expect(short.message).toContain('₹300.00')
    expect(checkDepositDraft({ ...base, amount: '300.01' })).toMatchObject({ ok: false, field: 'amount' })
    expect(checkDepositDraft({ ...base, date: '2026-12-09' })).toMatchObject({ ok: false, field: 'date' })
  })
})

describe('reconciliation helpers', () => {
  it('sums paise and ignores bad entries', () => {
    expect(sumPaise([100, 250, 0])).toBe(350)
    expect(sumPaise([100, -5, Number.NaN])).toBe(100)
    expect(sumPaise([])).toBe(0)
  })

  it('labels the variance in plain words', () => {
    expect(varianceLabel(0)).toBe('Settled')
    expect(varianceLabel(60000)).toContain('still to collect')
    expect(varianceLabel(-500)).toContain('over-collected')
  })

  it('collections count only once delivered or receipt-confirmed', () => {
    expect(collectionOpen('delivered')).toBe(true)
    expect(collectionOpen('receipt_confirmed')).toBe(true)
    expect(collectionOpen('in_transit')).toBe(false)
    expect(collectionOpen('disputed')).toBe(false)
  })

  it('maps known server codes to copy and falls back for unknown ones', () => {
    expect(codErrorMessage('terms_locked', 'x')).toContain('fixed now')
    expect(codErrorMessage('over_collection', 'x')).toContain('more than the COD')
    expect(codErrorMessage('something_new', 'Fallback text')).toBe('Fallback text')
    expect(codErrorMessage(undefined, 'Fallback text')).toBe('Fallback text')
  })
})

describe('India calendar dates', () => {
  it('reports today and the first of the month in India time', () => {
    // 2026-12-03 20:00 UTC is 2026-12-04 01:30 in India.
    const now = new Date('2026-12-03T20:00:00Z')
    expect(todayIst(now)).toBe('2026-12-04')
    expect(firstOfMonthIst(now)).toBe('2026-12-01')
  })
})
