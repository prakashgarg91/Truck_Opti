import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GST_TREATMENT,
  RCM_WORDING,
  UNREGISTERED_CONSIGNEE_WORDING,
  computeGstFreight,
  gstServiceLabel,
  gstTreatmentLabel,
  invoiceRecipientGstin,
  invoiceSupplier,
  planGstFreight,
} from './gstFreight'

const ONE_THOUSAND = [{ description: 'Freight', quantity: 1, ratePaise: 100000 }]

describe('gstFreight plans', () => {
  it('pre-selects rcm_5 and labels the service with SAC 9965', () => {
    expect(DEFAULT_GST_TREATMENT).toBe('rcm_5')
    expect(gstServiceLabel('9965')).toBe('Goods Transport Agency services, SAC 9965')
    expect(gstTreatmentLabel('forward_18_itc')).toContain('18%')
  })

  it('rcm_5 charges no tax, sets the reverse-charge flag and prints the exact wording', () => {
    const plan = planGstFreight({ treatment: 'rcm_5', consigneeRegistered: true })
    expect(plan).toMatchObject({ gstRatePct: 5, reverseCharge: true, wording: RCM_WORDING })
    expect(RCM_WORDING).toBe(
      'Tax payable by recipient under reverse charge (Notification 13/2017-CT(R)): Yes. GST not charged on this invoice.',
    )
    const result = computeGstFreight(plan, { lines: ONE_THOUSAND, supplierStateCode: '27', placeOfSupplyStateCode: '07', roundOff: false })
    expect(result).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 100000, reverseCharge: true })
  })

  it('forward_5_no_itc splits CGST and SGST intra-state at 2.5% each', () => {
    const plan = planGstFreight({ treatment: 'forward_5_no_itc', consigneeRegistered: true })
    expect(plan.wording).toBeNull()
    const result = computeGstFreight(plan, { lines: ONE_THOUSAND, supplierStateCode: '27', placeOfSupplyStateCode: '27', roundOff: false })
    expect(result).toMatchObject({ cgstPaise: 2500, sgstPaise: 2500, igstPaise: 0, totalPaise: 105000, reverseCharge: false })
  })

  it('forward_18_itc charges IGST inter-state and CGST plus SGST intra-state', () => {
    const plan = planGstFreight({ treatment: 'forward_18_itc', consigneeRegistered: true })
    const inter = computeGstFreight(plan, { lines: ONE_THOUSAND, supplierStateCode: '27', placeOfSupplyStateCode: '07', roundOff: false })
    expect(inter).toMatchObject({ igstPaise: 18000, cgstPaise: 0, sgstPaise: 0, totalPaise: 118000 })
    const intra = computeGstFreight(plan, { lines: ONE_THOUSAND, supplierStateCode: '27', placeOfSupplyStateCode: '27', roundOff: false })
    expect(intra).toMatchObject({ igstPaise: 0, cgstPaise: 9000, sgstPaise: 9000, totalPaise: 118000 })
  })

  it('rounds half-up in whole paise: 2.5 x 1000.50 at 18% IGST is 450.23 (the server figure)', () => {
    const plan = planGstFreight({ treatment: 'forward_18_itc', consigneeRegistered: true })
    const result = computeGstFreight(plan, {
      lines: [{ description: 'Freight', quantity: 2.5, ratePaise: 100050 }],
      supplierStateCode: '27',
      placeOfSupplyStateCode: '07',
      roundOff: false,
    })
    expect(result.subtotalPaise).toBe(250125)
    expect(result.igstPaise).toBe(45023)
    expect(result.totalPaise).toBe(295148)
  })

  it('rounds odd paise half-up for both the 5% IGST and the 5% CGST and SGST halves', () => {
    const plan = planGstFreight({ treatment: 'forward_5_no_itc', consigneeRegistered: true })
    const lines = [{ description: 'Freight', quantity: 1, ratePaise: 110 }]
    const inter = computeGstFreight(plan, { lines, supplierStateCode: '27', placeOfSupplyStateCode: '07', roundOff: false })
    expect(inter.igstPaise).toBe(6) // 5.5 paise rounds up
    const intra = computeGstFreight(plan, { lines, supplierStateCode: '27', placeOfSupplyStateCode: '27', roundOff: false })
    expect(intra.cgstPaise).toBe(3) // 2.75 paise rounds up
    expect(intra.sgstPaise).toBe(3)
  })

  it('applies the round-off to the nearest rupee when asked', () => {
    const plan = planGstFreight({ treatment: 'forward_18_itc', consigneeRegistered: true })
    const result = computeGstFreight(plan, {
      lines: [{ description: 'Freight', quantity: 1, ratePaise: 100050 }],
      supplierStateCode: '27',
      placeOfSupplyStateCode: '07',
      roundOff: true,
    })
    expect(result.igstPaise).toBe(18009)
    expect(result.roundOffPaise).toBe(41)
    expect(result.totalPaise).toBe(118100)
  })

  it('puts no GST on the line for an unregistered or individual consignee, whatever the treatment', () => {
    for (const treatment of ['rcm_5', 'forward_5_no_itc', 'forward_18_itc'] as const) {
      const plan = planGstFreight({ treatment, consigneeRegistered: false })
      expect(plan).toMatchObject({ gstRatePct: 0, reverseCharge: false, wording: UNREGISTERED_CONSIGNEE_WORDING })
      const result = computeGstFreight(plan, { lines: ONE_THOUSAND, supplierStateCode: '27', placeOfSupplyStateCode: '07', roundOff: false })
      expect(result).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 100000 })
    }
  })

  it('refuses an unknown treatment and a malformed SAC code', () => {
    expect(() => planGstFreight({ treatment: 'rcm_12' as never, consigneeRegistered: true })).toThrow(RangeError)
    expect(() => planGstFreight({ treatment: 'rcm_5', sacCode: '99', consigneeRegistered: true })).toThrow(RangeError)
    expect(() => planGstFreight({ treatment: 'rcm_5', sacCode: 'ABCD99', consigneeRegistered: true })).toThrow(RangeError)
  })

  it('uses a confirmed SAC code in the service label', () => {
    expect(planGstFreight({ treatment: 'forward_5_no_itc', sacCode: '996511', consigneeRegistered: true }).serviceLabel).toBe(
      'Goods Transport Agency services, SAC 996511',
    )
  })
})

describe('invoiceRecipientGstin (issue #92)', () => {
  const CLIENT_NOW = { client_gstin: '27PQRST6789K1Z2' }

  it('uses the GSTIN stored on the invoice at issue over the client current GSTIN', () => {
    expect(invoiceRecipientGstin({ recipient_gstin: '27ABCDE1234F1Z5' }, CLIENT_NOW)).toBe('27ABCDE1234F1Z5')
  })

  it('keeps the issued GSTIN when the client GSTIN was cleared after issue', () => {
    expect(invoiceRecipientGstin({ recipient_gstin: '27ABCDE1234F1Z5' }, { client_gstin: null })).toBe('27ABCDE1234F1Z5')
    expect(invoiceRecipientGstin({ recipient_gstin: '27ABCDE1234F1Z5' }, undefined)).toBe('27ABCDE1234F1Z5')
  })

  it('falls back to the client current GSTIN when the invoice has none stored (issued before the column existed)', () => {
    expect(invoiceRecipientGstin({ recipient_gstin: null }, CLIENT_NOW)).toBe('27PQRST6789K1Z2')
    expect(invoiceRecipientGstin({}, CLIENT_NOW)).toBe('27PQRST6789K1Z2')
    expect(invoiceRecipientGstin({ recipient_gstin: '  ' }, CLIENT_NOW)).toBe('27PQRST6789K1Z2')
  })

  it('is null when neither the invoice nor the client has a GSTIN', () => {
    expect(invoiceRecipientGstin({ recipient_gstin: null }, { client_gstin: null })).toBeNull()
    expect(invoiceRecipientGstin({ recipient_gstin: null }, { client_gstin: ' ' })).toBeNull()
    expect(invoiceRecipientGstin({ recipient_gstin: null }, undefined)).toBeNull()
  })

  describe('with the snapshot marker (recipient_gstin_recorded)', () => {
    it('recorded with a GSTIN: uses the stored GSTIN whatever the client holds now', () => {
      const inv = { recipient_gstin: '27ABCDE1234F1Z5', recipient_gstin_recorded: true }
      expect(invoiceRecipientGstin(inv, CLIENT_NOW)).toBe('27ABCDE1234F1Z5')
      expect(invoiceRecipientGstin(inv, { client_gstin: null })).toBe('27ABCDE1234F1Z5')
    })

    it('recorded without a GSTIN: stays unregistered even after the client registers (no fallback)', () => {
      expect(invoiceRecipientGstin({ recipient_gstin: null, recipient_gstin_recorded: true }, CLIENT_NOW)).toBeNull()
      expect(invoiceRecipientGstin({ recipient_gstin: '  ', recipient_gstin_recorded: true }, CLIENT_NOW)).toBeNull()
      expect(invoiceRecipientGstin({ recipient_gstin: null, recipient_gstin_recorded: true }, undefined)).toBeNull()
    })

    it('not recorded (issued before the snapshot): falls back to the client current GSTIN', () => {
      expect(invoiceRecipientGstin({ recipient_gstin: null, recipient_gstin_recorded: false }, CLIENT_NOW)).toBe('27PQRST6789K1Z2')
      expect(invoiceRecipientGstin({ recipient_gstin: null, recipient_gstin_recorded: false }, { client_gstin: null })).toBeNull()
    })
  })
})

describe('invoiceSupplier (MONEY-5 review)', () => {
  const NOW = { legalName: 'Renamed Logistics', address: '9 New Street, Mumbai 400001' }

  it('prints the name and address stored at issue, whatever the agency settings say today', () => {
    expect(invoiceSupplier({ supplier_legal_name: 'Sn Transport', supplier_address: '12 Ring Road, Pune 411001' }, NOW)).toEqual({
      name: 'Sn Transport',
      address: '12 Ring Road, Pune 411001',
    })
  })

  it('a stored name with no stored address means none was recorded at issue', () => {
    expect(invoiceSupplier({ supplier_legal_name: 'Sn Transport', supplier_address: null }, NOW)).toEqual({ name: 'Sn Transport', address: null })
  })

  it('an invoice issued before the snapshot falls back to the current settings', () => {
    expect(invoiceSupplier({ supplier_legal_name: null, supplier_address: null }, NOW)).toEqual({
      name: 'Renamed Logistics',
      address: '9 New Street, Mumbai 400001',
    })
    expect(invoiceSupplier({}, NOW)).toEqual({ name: 'Renamed Logistics', address: '9 New Street, Mumbai 400001' })
  })

  it('answers null when neither the invoice nor the settings are available', () => {
    expect(invoiceSupplier({}, null)).toBeNull()
  })
})
