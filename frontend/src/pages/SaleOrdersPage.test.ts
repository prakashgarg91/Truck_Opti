import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Customer sale-orders page (/sale-orders). Locks the glossary wording of the
// document title and the on-screen headings after the app-wide relabel
// (docs/GLOSSARY.md Concepts table: "Sale orders").

const api = vi.hoisted(() => ({
  getAll: vi.fn(),
  updateStatus: vi.fn(),
}))

const subscription = vi.hoisted(() => ({
  checkLimit: vi.fn(),
  showUpgradePrompt: vi.fn(),
}))

vi.mock('../services/supabaseApi', () => ({
  saleOrdersSupabaseApi: { getAll: api.getAll, updateStatus: api.updateStatus },
}))

vi.mock('../hooks/useSubscription', () => ({
  useSubscription: () => subscription,
}))

import SaleOrdersPage from './SaleOrdersPage'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement | null = null
let root: Root | null = null

function text(): string {
  return document.body.textContent ?? ''
}

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

async function waitFor(predicate: () => boolean, attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return
    await flush(5)
  }
}

async function mount(): Promise<HTMLElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/sale-orders'] },
        createElement(SaleOrdersPage),
      ),
    )
  })
  return container
}

beforeEach(() => {
  subscription.checkLimit.mockReset().mockResolvedValue(true)
  api.getAll.mockReset().mockResolvedValue([])
  api.updateStatus.mockReset()
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  container?.remove()
  root = null
  container = null
})

describe('SaleOrdersPage glossary wording', () => {
  it('sets the glossary document title', async () => {
    await mount()
    await waitFor(() => text().includes('Past Orders'))

    expect(document.title).toBe('Sale orders - TruckOpti')
  })

  it('renders the glossary heading and empty state without the old title-case label', async () => {
    await mount()
    await waitFor(() => text().includes('No orders found'))

    expect(text()).toContain('Sale orders')
    expect(text()).not.toContain('Sale Orders')
  })
})

describe('SaleOrdersPage status badge', () => {
  it('shows a sale order delivered by its trip as Delivered in the done colour', async () => {
    api.getAll.mockResolvedValue([
      {
        id: 'so-1',
        order_number: 'SO-DELIVERED-1',
        customer_id: null,
        status: 'delivered',
        total_items: 3,
        total_weight: 10,
        total_volume: 1,
        delivery_city: 'Jaipur',
      },
    ])
    await mount()
    await waitFor(() => text().includes('SO-DELIVERED-1'))

    const badge = Array.from(document.querySelectorAll('span')).find((s) => s.textContent === 'Delivered')
    expect(badge, 'no Delivered badge').toBeTruthy()
    expect(badge!.className).toContain('bg-green-100')
  })
})

describe('SaleOrdersPage Mark delivered', () => {
  const order = (id: string, status: string) => ({
    id,
    order_number: `SO-${id}`,
    customer_id: null,
    status,
    total_items: 3,
    total_weight: 10,
    total_volume: 1,
    delivery_city: 'Jaipur',
  })
  const markButtons = () =>
    Array.from(document.querySelectorAll('button')).filter((b) => b.textContent === 'Mark delivered')

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('offers Mark delivered only on orders in processing, packed or shipped', async () => {
    api.getAll.mockResolvedValue([
      order('a', 'pending'),
      order('b', 'processing'),
      order('c', 'packed'),
      order('d', 'shipped'),
      order('e', 'delivered'),
      order('f', 'cancelled'),
    ])
    await mount()
    await waitFor(() => text().includes('SO-f'))

    const owners = markButtons().map((b) => b.getAttribute('aria-label'))
    expect(owners).toEqual(['Mark SO-b delivered', 'Mark SO-c delivered', 'Mark SO-d delivered'])
  })

  it('marks a partly shipped order delivered with status delivered (never completed) and shows it as Delivered', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    api.getAll.mockResolvedValue([order('b', 'processing')])
    api.updateStatus.mockResolvedValue(order('b', 'delivered'))
    await mount()
    await waitFor(() => markButtons().length === 1)

    await act(async () => {
      markButtons()[0].click()
    })
    await waitFor(() => markButtons().length === 0)

    expect(api.updateStatus).toHaveBeenCalledTimes(1)
    expect(api.updateStatus).toHaveBeenCalledWith('b', 'delivered')
    const badge = Array.from(document.querySelectorAll('span')).find((s) => s.textContent === 'Delivered')
    expect(badge, 'no Delivered badge').toBeTruthy()
  })

  it('does nothing when the user cancels the confirmation', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false))
    api.getAll.mockResolvedValue([order('b', 'shipped')])
    await mount()
    await waitFor(() => markButtons().length === 1)

    await act(async () => {
      markButtons()[0].click()
    })
    await flush(10)

    expect(api.updateStatus).not.toHaveBeenCalled()
    expect(markButtons().length).toBe(1)
  })

  it('keeps the order as it was when the update fails', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    api.getAll.mockResolvedValue([order('b', 'processing')])
    api.updateStatus.mockRejectedValue(new Error('denied'))
    await mount()
    await waitFor(() => markButtons().length === 1)

    await act(async () => {
      markButtons()[0].click()
    })
    await flush(10)

    expect(api.updateStatus).toHaveBeenCalledWith('b', 'delivered')
    expect(markButtons().length).toBe(1)
    expect(text()).toContain('Processing')
  })
})
