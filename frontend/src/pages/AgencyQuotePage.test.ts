import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Rate quote (roadmap #70 item 4): loading, empty, error (with retry), invalid PIN, serviceable,
// not serviceable with a plain reason, per-tonne weight prompt, per-km estimate.

const h = vi.hoisted(() => ({
    listAgreements: vi.fn(),
    listTariffs: vi.fn(),
    loadPincodeTable: vi.fn(),
    logError: vi.fn(),
    listNegotiatedPriceClientIds: vi.fn(),
}))

vi.mock('../services/agencyOrganizationApi', () => ({
    agencyClientsApi: { listAgreements: h.listAgreements, listNegotiatedPriceClientIds: h.listNegotiatedPriceClientIds },
}))
vi.mock('../services/agencyLoadPlansApi', () => ({
    agencyLoadPlansApi: { listTariffs: h.listTariffs },
}))
vi.mock('../utils/logger', () => ({ logger: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('../lib/routeOptimizer/pincodes', async () => {
    const actual = await vi.importActual<typeof import('../lib/routeOptimizer/pincodes')>('../lib/routeOptimizer/pincodes')
    return { ...actual, loadPincodeTable: h.loadPincodeTable }
})
vi.mock('../lib/vehicleLabels', () => ({
    useVehicleTypes: () => [
        { code: 'eicher_14ft', label: 'Eicher 14 ft' },
        { code: 'tata_407', label: 'Tata 407' },
    ],
    vehicleTypeLabel: (code: string | null | undefined) => (code === 'eicher_14ft' ? 'Eicher 14 ft' : code === 'tata_407' ? 'Tata 407' : 'Truck type not set'),
}))

import AgencyQuotePage from './AgencyQuotePage'

const PUNE_PIN = '411001'
const DELHI_PIN = '110001'

// Two PINs in the table, one far from the other. Pune to Delhi is about 1,166 km straight.
const table = {
    credit: 'PIN code locations: GeoNames (geonames.org), CC BY 4.0',
    size: 2,
    lookup: (pin: string) =>
        pin === PUNE_PIN ? { lat: 18.5204, lng: 73.8567 } : pin === DELHI_PIN ? { lat: 28.6139, lng: 77.209 } : null,
}

const agreement = (id: string, name: string, status = 'active') => ({
    id, client_name: name, client_gstin: null, payment_terms_days: null, status, version: 1, created_at: '2026-01-01', updated_at: '2026-01-01',
})
const tariff = (overrides: Record<string, unknown> = {}) => ({
    id: 'tv-1',
    agreement_id: 'A1',
    origin_label: 'Pune',
    destination_label: 'Delhi',
    vehicle_type: 'eicher_14ft',
    rate_basis: 'per_trip',
    rate_amount: 42000,
    effective_from: '2026-11-01',
    effective_to: null,
    ...overrides,
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(MemoryRouter, null, createElement(AgencyQuotePage)))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

const field = (id: string) => container!.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)!

async function setField(id: string, value: string) {
    const el = field(id)
    const isSelect = el instanceof HTMLSelectElement
    const proto = isSelect ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    await act(async () => {
        el.dispatchEvent(new Event(isSelect ? 'change' : 'input', { bubbles: true }))
    })
}

async function submit() {
    const button = container!.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await act(async () => {
        button.click()
    })
}

// The rate card in these tests is written with city names (Pune to Delhi), so the quote fills the
// optional place names too. A PIN alone never matches a city-named rate card.
async function fillQuote(overrides: Partial<Record<'pickup' | 'drop' | 'vehicle' | 'weight', string>> = {}) {
    await setField('quote-pickup-pin', overrides.pickup ?? PUNE_PIN)
    await setField('quote-drop-pin', overrides.drop ?? DELHI_PIN)
    await setField('quote-pickup-name', 'Pune')
    await setField('quote-drop-name', 'Delhi')
    await setField('quote-vehicle', overrides.vehicle ?? 'eicher_14ft')
    if (overrides.weight !== undefined) await setField('quote-weight', overrides.weight)
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listAgreements.mockResolvedValue([agreement('A1', 'Acme Logistics')])
    h.listTariffs.mockResolvedValue([tariff()])
    h.loadPincodeTable.mockResolvedValue(table)
    h.listNegotiatedPriceClientIds.mockResolvedValue([])
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

describe('AgencyQuotePage', () => {
    it('shows a loading status before the rates and PIN table arrive', async () => {
        h.listAgreements.mockReturnValue(new Promise(() => {}))
        h.listTariffs.mockReturnValue(new Promise(() => {}))
        h.loadPincodeTable.mockReturnValue(new Promise(() => {}))
        const el = await mountPage()
        expect(el.querySelector('[data-testid="quote-loading"]')).not.toBeNull()
        expect(el.querySelector('[data-testid="quote-loading"]')?.getAttribute('role')).toBe('status')
    })

    it('shows an empty state linking to clients when no client has a rate', async () => {
        h.listTariffs.mockResolvedValue([])
        const el = await mountPage()
        const empty = el.querySelector('[data-testid="quote-empty"]')
        expect(empty).not.toBeNull()
        expect(empty?.querySelector('a[href="/agency/clients"]')).not.toBeNull()
        expect(el.querySelector('form')).toBeNull()
    })

    it('shows an error with a retry that reloads the data', async () => {
        h.listAgreements.mockRejectedValueOnce(new Error('network down'))
        const el = await mountPage()
        const alert = el.querySelector('[role="alert"]')
        expect(alert?.textContent).toContain('Could not load rates and PIN codes')
        const retry = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Retry')!
        await act(async () => {
            retry.click()
        })
        expect(h.listAgreements).toHaveBeenCalledTimes(2)
        expect(el.querySelector('form')).not.toBeNull()
    })

    it('labels every input and rejects a PIN that is not six digits', async () => {
        const el = await mountPage()
        for (const id of ['quote-pickup-pin', 'quote-drop-pin', 'quote-vehicle', 'quote-client', 'quote-weight', 'quote-pickup-name', 'quote-drop-name']) {
            expect(el.querySelector(`label[for="${id}"]`)).not.toBeNull()
        }
        await setField('quote-pickup-pin', '4110')
        await setField('quote-drop-pin', DELHI_PIN)
        await submit()
        expect(el.querySelector('#quote-pickup-pin')?.getAttribute('aria-invalid')).toBe('true')
        expect(el.textContent).toContain('PIN code must be 6 digits.')
        expect(el.querySelector('[data-testid="quote-result"]')).toBeNull()
    })

    it('asks for a vehicle type before quoting', async () => {
        const el = await mountPage()
        await fillQuote({ vehicle: '' })
        await submit()
        expect(el.textContent).toContain('Choose a vehicle type.')
        expect(el.querySelector('[data-testid="quote-result"]')).toBeNull()
    })

    it('shows a serviceable quote with the estimated distance and the rate-card freight', async () => {
        const el = await mountPage()
        await fillQuote()
        await submit()
        const result = el.querySelector('[data-testid="quote-result"]')
        expect(result?.textContent).toContain('A rate exists for this route.')
        expect(result?.textContent).toContain('Estimated distance: about')
        expect(result?.textContent).toContain('not a road route')
        expect(result?.textContent).toContain('Estimated freight: ₹42,000 (per trip)')
    })

    it('gives a plain reason when a PIN code is not in the table', async () => {
        const el = await mountPage()
        await fillQuote({ drop: '999999' })
        await submit()
        const status = el.querySelector('[data-testid="quote-result"] [role="status"]')
        expect(status?.textContent).toContain('Not serviceable: The drop PIN code is not in the PIN code table')
        expect(el.textContent).not.toContain('Estimated freight')
    })

    it('does not match a city-named rate card from the PIN codes alone, and says no rate applies', async () => {
        const el = await mountPage()
        await setField('quote-pickup-pin', PUNE_PIN)
        await setField('quote-drop-pin', DELHI_PIN)
        await setField('quote-vehicle', 'eicher_14ft')
        await submit()
        expect(el.textContent).toContain('A rate exists for this route.')
        expect(el.textContent).toContain("No rate on the client's rate card for this route and vehicle.")
        expect(el.textContent).not.toContain('Estimated freight: ₹')
    })

    it('gives a plain reason when the client has no rate for the vehicle', async () => {
        const el = await mountPage()
        await fillQuote({ vehicle: 'tata_407' })
        await submit()
        expect(el.textContent).toContain('Not serviceable: This client has no rate in force for Tata 407.')
    })

    it('asks for the weight rather than pricing a per-tonne rate at zero', async () => {
        h.listTariffs.mockResolvedValue([tariff({ rate_basis: 'per_tonne', rate_amount: 1800 })])
        const el = await mountPage()
        await fillQuote()
        await submit()
        expect(el.textContent).toContain('Enter the load weight to price this per-tonne rate.')
        await fillQuote({ weight: '2500' })
        await submit()
        expect(el.textContent).toContain('Estimated freight: ₹4,500 (₹1,800 per tonne)')
    })

    it('estimates a per-km rate from the estimated distance and says so', async () => {
        h.listTariffs.mockResolvedValue([tariff({ rate_basis: 'per_km', rate_amount: 55 })])
        const el = await mountPage()
        await fillQuote()
        await submit()
        expect(el.textContent).toMatch(/Estimated freight: about ₹[\d,.]+ \(₹55 per km times the estimated distance\)/)
    })

    it('states serviceable by an active PIN lane, with its client, vehicle and valid-from date', async () => {
        h.listTariffs.mockResolvedValue([tariff({ origin_pincode: PUNE_PIN, destination_pincode: DELHI_PIN })])
        const el = await mountPage()
        await fillQuote()
        await submit()
        const block = el.querySelector('[data-testid="quote-serviceability"]')
        expect(block?.textContent).toContain('Serviceable by an active lane for Eicher 14 ft on Acme Logistics, valid from 2026-11-01.')
    })

    it('says PIN codes are known but no active lane exists, and why, when the lane carries no PIN codes', async () => {
        const el = await mountPage()
        await fillQuote()
        await submit()
        const block = el.querySelector('[data-testid="quote-serviceability"]')
        expect(block?.textContent).toContain('PIN codes are known, but there is no active lane for Eicher 14 ft on Acme Logistics.')
        expect(block?.textContent).toContain('carries both PIN codes')
    })

    it('says a lane exists only for another vehicle', async () => {
        h.listTariffs.mockResolvedValue([tariff({ origin_pincode: PUNE_PIN, destination_pincode: DELHI_PIN, vehicle_type: 'tata_407' })])
        const el = await mountPage()
        await fillQuote()
        await submit()
        expect(el.querySelector('[data-testid="quote-serviceability"]')?.textContent).toContain('for a different vehicle')
    })

    it('says PINs unknown when a PIN is not in the table', async () => {
        const el = await mountPage()
        await fillQuote({ drop: '999999' })
        await submit()
        expect(el.querySelector('[data-testid="quote-serviceability"]')?.textContent).toContain('PINs unknown: the drop PIN code is not in the PIN code table')
    })

    it('lists every client for the two PINs: active lane, inactive client with an ended lane, and no lane', async () => {
        h.listAgreements.mockResolvedValue([
            agreement('A1', 'Acme Logistics'),
            agreement('A2', 'Beta Freight'),
            agreement('A3', 'Gamma Cargo', 'inactive'),
        ])
        h.listTariffs.mockResolvedValue([
            tariff({ origin_pincode: PUNE_PIN, destination_pincode: DELHI_PIN }),
            tariff({ id: 'tv-3', agreement_id: 'A3', origin_pincode: PUNE_PIN, destination_pincode: DELHI_PIN, effective_from: '2026-01-01', effective_to: '2026-06-01' }),
        ])
        const el = await mountPage()
        await fillQuote()
        await submit()
        const coverage = el.querySelector('[data-testid="quote-coverage"]')
        expect(coverage?.querySelector('h3')?.textContent).toBe('Check coverage for all clients')
        const items = Array.from(coverage!.querySelectorAll('li')).map((li) => li.textContent ?? '')
        expect(items).toHaveLength(3)
        expect(items[0]).toContain('Acme Logistics')
        expect(items[0]).toContain('Active lane from 2026-11-01, for Eicher 14 ft.')
        expect(items[1]).toContain('Beta Freight')
        expect(items[1]).toContain('No lane for these PIN codes.')
        expect(items[2]).toContain('Gamma Cargo')
        expect(items[2]).toContain('(client inactive)')
        expect(items[2]).toContain('none is active today')
    })

    it('shows a quoted price input only for a client in the negotiated list', async () => {
        h.listNegotiatedPriceClientIds.mockResolvedValue(['A1'])
        const el = await mountPage()
        await fillQuote()
        await submit()
        expect(el.querySelector('#quote-quoted-price')).not.toBeNull()
    })

    it('renders no quoted price input when the client is not in the negotiated list', async () => {
        const el = await mountPage()
        await fillQuote()
        await submit()
        expect(el.querySelector('[data-testid="quote-result"]')).not.toBeNull()
        expect(el.querySelector('#quote-quoted-price')).toBeNull()
    })

    it('shows the quoted price beside an unchanged estimate', async () => {
        h.listNegotiatedPriceClientIds.mockResolvedValue(['A1'])
        const el = await mountPage()
        await fillQuote()
        await submit()
        await setField('quote-quoted-price', '39500')
        const result = el.querySelector('[data-testid="quote-result"]')
        expect(result?.textContent).toContain('Quoted price: ₹39,500')
        expect(result?.textContent).toContain('Estimated freight: ₹42,000 (per trip)')
    })

    it('flags a quoted price that is zero, negative or not a number', async () => {
        h.listNegotiatedPriceClientIds.mockResolvedValue(['A1'])
        const el = await mountPage()
        await fillQuote()
        await submit()
        for (const bad of ['0', '-5', 'abc']) {
            await setField('quote-quoted-price', bad)
            expect(el.querySelector('#quote-quoted-price')?.getAttribute('aria-invalid')).toBe('true')
            expect(el.textContent).toContain('Quoted price must be a positive number of rupees.')
            expect(el.textContent).not.toContain('Quoted price: ₹')
        }
    })

    it('keeps the estimate and shows no quoted line when the quoted price is empty', async () => {
        h.listNegotiatedPriceClientIds.mockResolvedValue(['A1'])
        const el = await mountPage()
        await fillQuote()
        await submit()
        await setField('quote-quoted-price', '39500')
        await setField('quote-quoted-price', '')
        expect(el.querySelector('#quote-quoted-price')?.getAttribute('aria-invalid')).toBeNull()
        expect(el.textContent).not.toContain('Quoted price: ₹')
        expect(el.textContent).toContain('Estimated freight: ₹42,000 (per trip)')
    })

    it('clears the quoted price when the client or route changes', async () => {
        h.listAgreements.mockResolvedValue([agreement('A1', 'Acme Logistics'), agreement('A2', 'Beta Freight')])
        h.listTariffs.mockResolvedValue([tariff(), tariff({ id: 'tv-2', agreement_id: 'A2' })])
        h.listNegotiatedPriceClientIds.mockResolvedValue(['A1', 'A2'])
        await mountPage()
        await fillQuote()
        await submit()
        await setField('quote-quoted-price', '39500')
        await setField('quote-client', 'A2')
        expect(field('quote-quoted-price').value).toBe('')
        await setField('quote-quoted-price', '39500')
        await setField('quote-drop-name', 'Jaipur')
        expect(field('quote-quoted-price').value).toBe('')
    })
})
