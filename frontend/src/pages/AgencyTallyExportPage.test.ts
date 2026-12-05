import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Issue #71 Tally / Busy export page: loading, denied, error, empty, success and unmapped-client states, and the
// download wiring (the file is built from the SAVED settings and the planned vouchers).

const h = vi.hoisted(() => ({
    load: vi.fn(),
    save: vi.fn(),
    listClients: vi.fn(),
    listInvoices: vi.fn(),
    listConsignmentNumbers: vi.fn(),
    canRead: vi.fn(),
    download: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    downloadWorkbook: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyTallyApi', () => ({
    agencyTallyApi: { load: h.load, save: h.save },
}))
vi.mock('../services/agencyInvoicesApi', () => ({
    agencyInvoicesApi: {
        listClients: h.listClients,
        listInvoices: h.listInvoices,
        listConsignmentNumbers: h.listConsignmentNumbers,
    },
}))
vi.mock('../hooks/useAgencyAccess', () => ({ useAgencyAccess: () => ({ canRead: h.canRead }) }))
vi.mock('../components/accounting/AccountingExportMenu', () => ({ downloadAccountingFile: h.download }))
vi.mock('../utils/dataExport', () => ({ downloadWorkbook: h.downloadWorkbook }))

import AgencyTallyExportPage from './AgencyTallyExportPage'
import { UserFacingError } from '../utils/userFacingError'

const CLIENT = { id: 'c-1', client_name: 'Sri Balaji Transport', status: 'active', payment_terms_days: null, client_gstin: '07ABCDE1234F1Z5' }

const SETTINGS = {
    mapping: {
        companyName: 'Test Transport Co',
        voucherTypeName: 'Sales',
        incomeLedger: 'Freight Income',
        igstLedger: 'Output IGST',
        cgstLedger: 'Output CGST',
        sgstLedger: 'Output SGST',
        tdsLedger: 'TDS Receivable',
        roundOffLedger: 'Round Off',
        partyGroup: 'Sundry Debtors',
        partyNameSource: 'legal' as const,
        dateFormat: 'YYYYMMDD' as const,
        includeNarration: true,
        createMissingMasters: false,
    },
    overrides: [],
}

/** Created now, so its Indian calendar date is today and it falls inside the default period. */
function invoice(over: Record<string, unknown> = {}) {
    return {
        id: 'i-1',
        client_id: 'c-1',
        invoice_number: 'INV/2026-27/000001',
        status: 'issued',
        supplier_state_code: '27',
        place_of_supply_state_code: '07',
        gst_rate_pct: 18,
        reverse_charge: false,
        subtotal_paise: 100000,
        cgst_paise: 0,
        sgst_paise: 0,
        igst_paise: 18000,
        round_off_paise: 0,
        total_paise: 118000,
        paid_paise: 0,
        tds_paise: 0,
        version: 1,
        cancelled_reason: null,
        consignment_id: null,
        gst_treatment: 'forward_18_itc',
        sac_code: '9965',
        supplier_gstin: '27ABCDE1234F1Z5',
        created_at: new Date().toISOString(),
        ...over,
    }
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyTallyExportPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

const byTestId = (id: string) => container!.querySelector<HTMLElement>(`[data-testid="${id}"]`)

beforeEach(() => {
    vi.clearAllMocks()
    h.canRead.mockReturnValue(true)
    h.load.mockResolvedValue(SETTINGS)
    h.save.mockResolvedValue({ ok: true, overrides: 0 })
    h.listClients.mockResolvedValue([CLIENT])
    h.listInvoices.mockResolvedValue([invoice()])
    h.listConsignmentNumbers.mockResolvedValue([])
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

describe('AgencyTallyExportPage states', () => {
    it('shows a loading status while the settings and invoices load', async () => {
        h.load.mockReturnValue(new Promise(() => {}))
        const c = await mountPage()
        const status = c.querySelector('[role="status"][aria-busy="true"]')
        expect(status?.textContent).toContain('Loading the export settings and invoices')
    })

    it('shows the denied state to a staff member without finance access, and loads nothing', async () => {
        h.canRead.mockReturnValue(false)
        const c = await mountPage()
        expect(byTestId('tally-denied')?.textContent).toContain('You do not have access to the accounting export')
        expect(h.load).not.toHaveBeenCalled()
        expect(c.querySelector('form')).toBeNull()
    })

    it('shows an alert with a retry when the settings cannot be loaded', async () => {
        h.load.mockRejectedValue(new UserFacingError('Failed to load the export settings'))
        const c = await mountPage()
        const alert = c.querySelector('[role="alert"]')
        expect(alert?.textContent).toContain('Failed to load the export settings')
        expect(alert?.querySelector('button')?.textContent).toContain('Try again')
    })

    it('shows the empty state when the period has no issued invoices', async () => {
        h.listInvoices.mockResolvedValue([])
        await mountPage()
        expect(byTestId('tally-empty')?.textContent).toContain('No issued invoices in this period')
        expect((byTestId('tally-download-xml') as HTMLButtonElement).disabled).toBe(true)
    })

    it('lists the invoices and enables both downloads when the settings are saved and every client is named', async () => {
        const c = await mountPage()
        expect(byTestId('tally-invoice-row')?.textContent).toContain('INV/2026-27/000001')
        expect(byTestId('tally-invoice-row')?.textContent).toContain('Sri Balaji Transport')
        expect((byTestId('tally-download-xml') as HTMLButtonElement).disabled).toBe(false)
        expect((byTestId('tally-download-csv') as HTMLButtonElement).disabled).toBe(false)
        expect(byTestId('tally-unmapped')).toBeNull()
        expect(c.querySelector('label[for="tally-company"]')).not.toBeNull()
    })

    it('builds the Tally XML from the saved settings and the planned voucher, then downloads it', async () => {
        await mountPage()
        await act(async () => {
            ;(byTestId('tally-download-xml') as HTMLButtonElement).click()
        })
        expect(h.download).toHaveBeenCalledTimes(1)
        const file = h.download.mock.calls[0][0] as { filename: string; mimeType: string; content: string }
        expect(file.filename).toMatch(/^tally-freight-vouchers-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.xml$/)
        expect(file.mimeType).toBe('application/xml;charset=utf-8')
        expect(file.content).toContain('<SVCURRENTCOMPANY>Test Transport Co</SVCURRENTCOMPANY>')
        expect(file.content).toContain('<PARTYLEDGERNAME>Sri Balaji Transport</PARTYLEDGERNAME>')
        expect(file.content).toContain('<VOUCHERNUMBER>INV/2026-27/000001</VOUCHERNUMBER>')
    })

    it('the Busy CSV download uses the same vouchers as CSV rows', async () => {
        await mountPage()
        await act(async () => {
            ;(byTestId('tally-download-csv') as HTMLButtonElement).click()
        })
        const file = h.download.mock.calls[0][0] as { filename: string; content: string }
        expect(file.filename).toMatch(/^busy-freight-vouchers-.*\.csv$/)
        expect(file.content.split('\r\n')[0]).toBe('Date,Voucher Type,Voucher No,Ledger Name,Debit,Credit,Narration')
        expect(file.content).toContain('INV/2026-27/000001,Sri Balaji Transport,1180.00')
    })

    it('lists unmapped clients and blocks both downloads until each has a ledger name', async () => {
        h.load.mockResolvedValue({ ...SETTINGS, mapping: { ...SETTINGS.mapping, partyNameSource: 'trade' as const } })
        await mountPage()
        const list = byTestId('tally-unmapped')
        expect(list?.textContent).toContain('Sri Balaji Transport')
        expect(list?.textContent).toContain('No trade name recorded')
        expect((byTestId('tally-download-xml') as HTMLButtonElement).disabled).toBe(true)
        expect((byTestId('tally-download-csv') as HTMLButtonElement).disabled).toBe(true)
        expect(byTestId('tally-block-reason')?.textContent).toContain('Map the clients listed below first')
    })

    it('a client with no GSTIN still exports (the party line has no GSTIN element)', async () => {
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: null }])
        await mountPage()
        await act(async () => {
            ;(byTestId('tally-download-xml') as HTMLButtonElement).click()
        })
        const file = h.download.mock.calls[0][0] as { content: string }
        expect(file.content).not.toContain('<PARTYGSTIN>')
    })

    it('the Tally party GSTIN is the one stored on the invoice at issue, not the client GSTIN edited since (issue #92)', async () => {
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: '07PQRST6789K1Z2' }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: '07ABCDE1234F1Z5' })])
        await mountPage()
        await act(async () => {
            ;(byTestId('tally-download-xml') as HTMLButtonElement).click()
        })
        const file = h.download.mock.calls[0][0] as { content: string }
        expect(file.content).toContain('07ABCDE1234F1Z5')
        expect(file.content).not.toContain('07PQRST6789K1Z2')
    })

    it('exports the TDS stored on the invoice by default: the stored total is read-only here and reduces the party line', async () => {
        h.listInvoices.mockResolvedValue([invoice({ tds_paise: 2360 })])
        const c = await mountPage()
        const input = c.querySelector<HTMLInputElement>('input[aria-label^="TDS deducted on INV/2026-27/000001"]')
        expect(input?.value).toBe('23.60')
        expect(input?.readOnly).toBe(true)
        expect(c.textContent).toContain('As recorded on payments')
        await act(async () => {
            ;(byTestId('tally-download-xml') as HTMLButtonElement).click()
        })
        const file = h.download.mock.calls[0][0] as { content: string }
        expect(file.content).toContain('1156.40')
        expect(file.content).toContain('TDS Receivable')
    })

    it('the stored TDS wins over any entry and cannot be edited: a typed value is ignored in the field and in the export', async () => {
        h.listInvoices.mockResolvedValue([invoice({ tds_paise: 2360 })])
        const c = await mountPage()
        const input = c.querySelector<HTMLInputElement>('input[aria-label^="TDS deducted on INV/2026-27/000001"]')
        expect(input?.readOnly).toBe(true)
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        await act(async () => {
            setValue.call(input, '99.99')
            input!.dispatchEvent(new Event('input', { bubbles: true }))
        })
        // The field keeps showing the stored total, whatever was typed.
        expect(input?.value).toBe('23.60')
        await act(async () => {
            ;(byTestId('tally-download-xml') as HTMLButtonElement).click()
        })
        const file = h.download.mock.calls[0][0] as { content: string }
        // The stored 23.60 is deducted (1180.00 - 23.60 = 1156.40); the typed 99.99 never reaches the export.
        expect(file.content).toContain('1156.40')
        expect(file.content).not.toContain('1080.01')
    })

    it('with no stored TDS, the per-export entry still sets the TDS for this export only', async () => {
        const c = await mountPage()
        const input = c.querySelector<HTMLInputElement>('input[aria-label^="TDS deducted on INV/2026-27/000001"]')
        expect(input?.readOnly).toBe(false)
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        await act(async () => {
            setValue.call(input, '23.60')
            input!.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => {
            ;(byTestId('tally-download-xml') as HTMLButtonElement).click()
        })
        const file = h.download.mock.calls[0][0] as { content: string }
        expect(file.content).toContain('1156.40')
    })
})

describe('AgencyTallyExportPage GSTR-1 export (issue #72)', () => {
    it('downloads the GSTR-1 workbook with the period invoices in the b2b sheet and a cancelled one counted in docs', async () => {
        h.downloadWorkbook.mockResolvedValue(undefined)
        h.listInvoices.mockResolvedValue([
            invoice(),
            invoice({ id: 'i-2', invoice_number: 'INV/2026-27/000002', status: 'cancelled' }),
        ])
        await mountPage()
        const button = byTestId('gstr1-download') as HTMLButtonElement
        expect(button.disabled).toBe(false)
        await act(async () => {
            button.click()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.downloadWorkbook).toHaveBeenCalledTimes(1)
        const [sheets, filename] = h.downloadWorkbook.mock.calls[0]
        expect(filename).toMatch(/^gstr1-freight-.+\.xlsx$/)
        const b2b = sheets.find((s: { name: string }) => s.name === 'b2b,sez,de')
        expect(b2b.rows).toHaveLength(5)
        expect(b2b.rows[4].slice(0, 7)).toEqual(['07ABCDE1234F1Z5', 'Sri Balaji Transport', 'INV/2026-27/000001', expect.any(String), 1180, '07-Delhi', 'N'])
        const docs = sheets.find((s: { name: string }) => s.name === 'docs')
        expect(docs.rows[4]).toEqual(['Invoices for outward supply', 'INV/2026-27/000001', 'INV/2026-27/000002', 2, 1])
        expect(byTestId('gstr3b-summary')?.textContent).toContain('1,000')
    })

    it('reports the GSTIN stored on the invoice at issue, not the client GSTIN edited since (issue #92)', async () => {
        h.downloadWorkbook.mockResolvedValue(undefined)
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: '07PQRST6789K1Z2' }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: '07ABCDE1234F1Z5' })])
        await mountPage()
        await act(async () => {
            ;(byTestId('gstr1-download') as HTMLButtonElement).click()
            await new Promise((r) => setTimeout(r, 0))
        })
        const [sheets] = h.downloadWorkbook.mock.calls[0]
        const b2b = sheets.find((s: { name: string }) => s.name === 'b2b,sez,de')
        expect(b2b.rows[4][0]).toBe('07ABCDE1234F1Z5')
    })

    it('keeps an invoice issued to a registered client in b2b after the client GSTIN is cleared (issue #92)', async () => {
        h.downloadWorkbook.mockResolvedValue(undefined)
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: null }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: '07ABCDE1234F1Z5' })])
        await mountPage()
        await act(async () => {
            ;(byTestId('gstr1-download') as HTMLButtonElement).click()
            await new Promise((r) => setTimeout(r, 0))
        })
        const [sheets] = h.downloadWorkbook.mock.calls[0]
        const b2b = sheets.find((s: { name: string }) => s.name === 'b2b,sez,de')
        expect(b2b.rows).toHaveLength(5)
        expect(b2b.rows[4][0]).toBe('07ABCDE1234F1Z5')
    })

    it('falls back to the client current GSTIN for an invoice issued before the GSTIN was stored (issue #92)', async () => {
        h.downloadWorkbook.mockResolvedValue(undefined)
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: '07PQRST6789K1Z2' }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: null })])
        await mountPage()
        await act(async () => {
            ;(byTestId('gstr1-download') as HTMLButtonElement).click()
            await new Promise((r) => setTimeout(r, 0))
        })
        const [sheets] = h.downloadWorkbook.mock.calls[0]
        const b2b = sheets.find((s: { name: string }) => s.name === 'b2b,sez,de')
        expect(b2b.rows[4][0]).toBe('07PQRST6789K1Z2')
    })

    it('reports an invoice issued to an unregistered client as unregistered after the client registers (snapshot marker)', async () => {
        h.downloadWorkbook.mockResolvedValue(undefined)
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: '07PQRST6789K1Z2' }])
        h.listInvoices.mockResolvedValue([
            invoice({ recipient_gstin: null, recipient_gstin_recorded: true, gst_rate_pct: 0, igst_paise: 0, total_paise: 100000 }),
        ])
        await mountPage()
        await act(async () => {
            ;(byTestId('gstr1-download') as HTMLButtonElement).click()
            await new Promise((r) => setTimeout(r, 0))
        })
        const [sheets] = h.downloadWorkbook.mock.calls[0]
        const b2b = sheets.find((s: { name: string }) => s.name === 'b2b,sez,de')
        expect(b2b.rows).toHaveLength(4)
        // Table 8 splits by the recipient's registration: the supply is to an unregistered person (inter-state).
        const exemp = sheets.find((s: { name: string }) => s.name === 'exemp')
        const rowFor = (label: string) => exemp.rows.find((r: unknown[]) => r[0] === label)
        expect(rowFor('Inter-State supplies to registered persons')[2]).toBe(0)
        expect(rowFor('Inter-State supplies to unregistered persons')[2]).toBe(1000)
    })

    it('disables the GSTR-1 download when the period has no invoices', async () => {
        h.listInvoices.mockResolvedValue([])
        await mountPage()
        expect((byTestId('gstr1-download') as HTMLButtonElement).disabled).toBe(true)
    })
})
