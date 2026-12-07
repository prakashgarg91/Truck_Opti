import { describe, expect, it } from 'vitest'
import { calculateInvoice, type InvoiceData } from './invoiceGenerator'

function input(overrides: Partial<InvoiceData> = {}): InvoiceData {
  return {
    invoiceNumber: 'INV-1',
    lrNumber: 'LR-1',
    date: '2026-12-07',
    companyName: 'Co',
    companyGstin: '07AAAAA0000A1Z5',
    companyAddress: 'Delhi',
    shipperName: 'S',
    shipperAddress: 'Delhi',
    consigneeName: 'C',
    consigneeAddress: 'Delhi',
    shipmentId: 'sh-1',
    origin: 'Delhi',
    destination: 'Noida',
    items: [],
    freightCharges: 1005,
    loadingCharges: 0,
    unloadingCharges: 0,
    isInterState: false,
    gstRate: 18,
    ...overrides,
  }
}

describe('calculateInvoice CGST/SGST split (MONEY-12)', () => {
  it('splits an odd GST so CGST + SGST equals Total GST exactly, with the extra rupee on CGST', () => {
    // 1005 * 18% = 180.9 -> 181 total GST (odd)
    const inv = calculateInvoice(input())
    expect(inv.totalGst).toBe(181)
    expect(inv.cgstAmount).toBe(91)
    expect(inv.sgstAmount).toBe(90)
    expect(inv.cgstAmount + inv.sgstAmount).toBe(inv.totalGst)
    expect(inv.grandTotal).toBe(1005 + 181)
  })

  it('splits an even GST into two equal halves', () => {
    const inv = calculateInvoice(input({ freightCharges: 1000 }))
    expect(inv.totalGst).toBe(180)
    expect(inv.cgstAmount).toBe(90)
    expect(inv.sgstAmount).toBe(90)
  })

  it('always reconciles for a range of amounts and leaves Total GST unchanged', () => {
    for (let freight = 0; freight <= 3000; freight += 7) {
      for (const rate of [5, 12, 18]) {
        const inv = calculateInvoice(input({ freightCharges: freight, gstRate: rate }))
        expect(inv.totalGst).toBe(Math.round((freight * rate) / 100))
        expect(inv.cgstAmount + inv.sgstAmount).toBe(inv.totalGst)
        expect(inv.cgstAmount - inv.sgstAmount === 0 || inv.cgstAmount - inv.sgstAmount === 1).toBe(true)
        expect(inv.grandTotal).toBe(freight + inv.totalGst)
      }
    }
  })

  it('puts the whole tax on IGST for inter-state supply', () => {
    const inv = calculateInvoice(input({ isInterState: true }))
    expect(inv.igstAmount).toBe(181)
    expect(inv.cgstAmount).toBe(0)
    expect(inv.sgstAmount).toBe(0)
  })
})
