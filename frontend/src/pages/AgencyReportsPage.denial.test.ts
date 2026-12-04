import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Reports read failures, end to end through the real agencyFleetCareApi and agencyExpensesApi
// wrappers. Only the Supabase table transport is mocked: a refusal the database returns must
// reach the page as the denied panel, and a genuine failure as the connection banner.

type TableResult = { data: unknown; error: { message: string } | null }

const h = vi.hoisted(() => ({
    tables: new Map<string, TableResult>(),
}))

// A read is select(...), optional gte/lte, one or more order(...), and either awaited directly or ended with
// range(from, to) (the paged reader). Both ways resolve to the table's result.
function readChain(result: TableResult) {
    const chain: Record<string, unknown> = {}
    chain.select = () => chain
    chain.gte = () => chain
    chain.lte = () => chain
    chain.order = () => chain
    chain.range = () => Promise.resolve(result)
    chain.then = (resolve: (v: TableResult) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject)
    return chain
}

vi.mock('../lib/supabase', () => {
    const client = {
        from: (table: string) => {
            const result = h.tables.get(table)
            if (!result) throw new Error(`unexpected table read: ${table}`)
            return readChain(result)
        },
    }
    return { supabase: client }
})
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import AgencyReportsPage from './AgencyReportsPage'

const TRUCKS = [{ id: 't-1', rc_number: 'MH12AB1234', vehicle_type: 'Tipper' }]
const OK = { data: [], error: null }

/** Every table answers with an empty success, except the ones a test overrides. */
function answerAllTables(overrides: Record<string, TableResult> = {}) {
    const tables = [
        'agency_trucks',
        'agency_fuel_logs',
        'agency_tyres',
        'agency_tyre_events',
        'agency_expenses',
        'agency_invoices',
        'agency_client_agreements',
    ]
    h.tables.clear()
    for (const t of tables) h.tables.set(t, OK)
    h.tables.set('agency_trucks', { data: TRUCKS, error: null })
    for (const [t, r] of Object.entries(overrides)) h.tables.set(t, r)
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyReportsPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    answerAllTables()
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel)

describe('AgencyReportsPage through the real fleet-care and expense wrappers', () => {
    it('renders the report tabs when every table read succeeds', async () => {
        await mountPage()
        expect(q('[role="tablist"]')).not.toBeNull()
        expect(q('[data-testid="reports-denied"]')).toBeNull()
        expect(q('[role="alert"]')).toBeNull()
    })

    it.each([
        'Agency approval is required.',
        'Your access scope does not allow this action.',
        'Sign-in is required.',
    ])('shows the denied panel for the refusal "%s" from the first table read', async (refusal) => {
        answerAllTables({ agency_trucks: { data: null, error: { message: refusal } } })
        await mountPage()
        expect(q('[data-testid="reports-denied"]')).not.toBeNull()
        expect(q('[data-testid="reports-denied"]')!.textContent).toContain('You do not have access to reports')
        expect(q('[role="tablist"]')).toBeNull()
        expect(q('[role="alert"]')).toBeNull()
    })

    it('shows the denied panel when a later read (expenses) is refused', async () => {
        answerAllTables({ agency_expenses: { data: null, error: { message: 'Agency approval is required.' } } })
        await mountPage()
        expect(q('[data-testid="reports-denied"]')).not.toBeNull()
        expect(q('[role="tablist"]')).toBeNull()
    })

    it('shows the retry banner, not the denied panel, for a real failure', async () => {
        answerAllTables({ agency_tyre_events: { data: null, error: { message: 'upstream timeout while reading tyre history' } } })
        await mountPage()
        expect(q('[data-testid="reports-denied"]')).toBeNull()
        expect(q('[role="alert"]')?.textContent).toContain('Could not load reports')
        // The raw server text never reaches the page.
        expect(document.body.textContent).not.toContain('upstream timeout')
    })
})
