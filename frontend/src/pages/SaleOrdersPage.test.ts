import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Customer sale-orders page (/sale-orders). Locks the glossary wording of the
// document title and the on-screen headings after the app-wide relabel
// (docs/GLOSSARY.md Concepts table: "Sale orders").

const api = vi.hoisted(() => ({
  getAll: vi.fn(),
}))

const subscription = vi.hoisted(() => ({
  checkLimit: vi.fn(),
  showUpgradePrompt: vi.fn(),
}))

vi.mock('../services/supabaseApi', () => ({
  saleOrdersSupabaseApi: { getAll: api.getAll },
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
