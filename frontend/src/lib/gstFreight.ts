// GST treatment for goods transport agency (GTA) freight, issue #71. Pure library: no React, no network,
// no clock. The figures come from computeInvoice in freightInvoice.ts, the same half-up integer maths the
// server uses, so this module only decides WHICH rate and reverse-charge flag apply.
//
// Owner decision (delegate, Opus): an agency picks one treatment and confirms it once before an invoice can be
// finalised. rcm_5 is pre-selected. A consignee with no GSTIN gets no GST on the line whatever the treatment.

import { computeInvoice, type GstRatePct, type InvoiceLine, type InvoiceResult } from './freightInvoice'

export type GstTreatment = 'rcm_5' | 'forward_5_no_itc' | 'forward_18_itc'

export const GST_TREATMENTS: readonly GstTreatment[] = ['rcm_5', 'forward_5_no_itc', 'forward_18_itc']
export const DEFAULT_GST_TREATMENT: GstTreatment = 'rcm_5'
export const DEFAULT_SAC_CODE = '9965'

/** Printed on an invoice that is under reverse charge. Exact wording; do not reword. */
export const RCM_WORDING =
  'Tax payable by recipient under reverse charge (Notification 13/2017-CT(R)): Yes. GST not charged on this invoice.'

/** Printed on a line for a consignee with no GSTIN recorded. */
export const UNREGISTERED_CONSIGNEE_WORDING = 'No GST charged on this line: the consignee has no GSTIN recorded.'

export const GST_TREATMENT_OPTIONS: ReadonlyArray<{ value: GstTreatment; label: string; explanation: string }> = [
  {
    value: 'rcm_5',
    label: '5% under reverse charge (recommended default)',
    explanation:
      'Your client pays the 5% GST on freight under reverse charge. Your invoice shows no GST and says the tax is payable by the recipient.',
  },
  {
    value: 'forward_5_no_itc',
    label: '5% charged by you, no input tax credit',
    explanation:
      'You charge 5% GST on the invoice and pay it yourself. You do not claim input tax credit on the fuel, tyres and other inputs.',
  },
  {
    value: 'forward_18_itc',
    label: '18% charged by you, with input tax credit',
    explanation:
      'You charge 18% GST on the invoice and claim input tax credit on your inputs. Use this only if your accountant has confirmed it applies to you.',
  },
]

export interface GstPlan {
  treatment: GstTreatment
  /** The rate sent to the server. Under reverse charge this is 5 with the reverse-charge flag set, so no tax is computed. */
  gstRatePct: GstRatePct
  reverseCharge: boolean
  /** Wording printed on the invoice for this plan, or null when there is nothing extra to say. */
  wording: string | null
  sacCode: string
  serviceLabel: string
}

export interface PlanGstInput {
  treatment: GstTreatment
  sacCode?: string
  /** False when the consignee has no GSTIN recorded: no GST goes on the line. */
  consigneeRegistered: boolean
}

export function gstServiceLabel(sacCode: string): string {
  return `Goods Transport Agency services, SAC ${sacCode}`
}

/** Decides the rate and reverse-charge flag for one invoice. Throws RangeError for an unknown treatment or SAC. */
export function planGstFreight(input: PlanGstInput): GstPlan {
  if (!GST_TREATMENTS.includes(input.treatment)) {
    throw new RangeError(`unknown GST treatment: ${String(input.treatment)}`)
  }
  const sacCode = input.sacCode ?? DEFAULT_SAC_CODE
  if (!/^[0-9]{4,8}$/.test(sacCode)) {
    throw new RangeError('SAC code must be 4 to 8 digits')
  }
  const serviceLabel = gstServiceLabel(sacCode)

  if (!input.consigneeRegistered) {
    return { treatment: input.treatment, gstRatePct: 0, reverseCharge: false, wording: UNREGISTERED_CONSIGNEE_WORDING, sacCode, serviceLabel }
  }

  switch (input.treatment) {
    case 'rcm_5':
      return { treatment: 'rcm_5', gstRatePct: 5, reverseCharge: true, wording: RCM_WORDING, sacCode, serviceLabel }
    case 'forward_5_no_itc':
      return { treatment: 'forward_5_no_itc', gstRatePct: 5, reverseCharge: false, wording: null, sacCode, serviceLabel }
    case 'forward_18_itc':
      return { treatment: 'forward_18_itc', gstRatePct: 18, reverseCharge: false, wording: null, sacCode, serviceLabel }
  }
}

export interface GstFreightInput {
  lines: InvoiceLine[]
  supplierStateCode: string
  placeOfSupplyStateCode: string
  roundOff: boolean
}

/**
 * Totals for the planned treatment. Intra-state supply (supplier and place of supply share a state code)
 * splits the tax into CGST and SGST; inter-state supply charges IGST. Reverse charge charges no tax at all.
 */
export function computeGstFreight(plan: GstPlan, input: GstFreightInput): InvoiceResult {
  return computeInvoice({
    lines: input.lines,
    supplierStateCode: input.supplierStateCode,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    gstRatePct: plan.gstRatePct,
    reverseCharge: plan.reverseCharge,
    roundOff: input.roundOff,
  })
}

/** The label used for a treatment in the UI (the short name, not the explanation). */
export function gstTreatmentLabel(treatment: GstTreatment): string {
  return GST_TREATMENT_OPTIONS.find((o) => o.value === treatment)?.label ?? treatment
}

/**
 * The client GSTIN to report or print for an issued invoice (issue #92). The server stores the client's GSTIN on
 * the invoice at issue (agency_invoices.recipient_gstin, 20261209010000) and marks the invoice
 * recipient_gstin_recorded, so a later edit to the client record does not change how the invoice is reported:
 *   - recorded: the stored value is the answer, null included (the client was unregistered at issue, even if it
 *     has registered since);
 *   - not recorded (issued before that migration, no backfill): fall back to the client's current GSTIN, which is
 *     what every reader used before. A stored value without the marker is still preferred over the fallback.
 */
export function invoiceRecipientGstin(
  invoice: { recipient_gstin?: string | null; recipient_gstin_recorded?: boolean },
  client: { client_gstin: string | null } | null | undefined
): string | null {
  const stored = invoice.recipient_gstin?.trim() || null
  if (invoice.recipient_gstin_recorded === true) return stored
  return stored || client?.client_gstin?.trim() || null
}

/**
 * The supplier name and address to print on an issued freight invoice (MONEY-5 review). agency_invoice_issue stores
 * the agency's legal name and address on the invoice at issue (20261211045000), so a later rename or move does not
 * rewrite a reprint:
 *   - stored (supplier_legal_name set): print the stored name and address; a null address means none was recorded;
 *   - not stored (issued before that migration, no backfill): fall back to the agency's current settings.
 * Null when neither is available (the settings could not be read).
 */
export function invoiceSupplier(
  invoice: { supplier_legal_name?: string | null; supplier_address?: string | null },
  current: { legalName: string; address: string | null } | null | undefined
): { name: string; address: string | null } | null {
  const storedName = invoice.supplier_legal_name?.trim() || null
  if (storedName) return { name: storedName, address: invoice.supplier_address?.trim() || null }
  if (!current) return null
  return { name: current.legalName, address: current.address }
}
