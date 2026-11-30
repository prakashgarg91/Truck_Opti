import { createElement } from 'react'
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React Testing Library coverage for the customer dashboard (/dashboard): render smoke test,
// loading, empty first-run, error, and the single primary navigation action. Mocks mirror
// Dashboard.test.ts; behaviour assertions here stay at the user-visible level.

const api = vi.hoisted(() => ({
  getDashboardStats: vi.fn(),
  getPendingOptimizationsCount: vi.fn(),
  getWeeklyPackingCounts: vi.fn(),
  getUserJobs: vi.fn(),
  getRecent: vi.fn(),
}))

const authState = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
}))

vi.mock('../services/supabaseApi', () => ({
  customerDashboardApi: {
    getDashboardStats: api.getDashboardStats,
    getPendingOptimizationsCount: api.getPendingOptimizationsCount,
  },
  analyticsSupabaseApi: { getWeeklyPackingCounts: api.getWeeklyPackingCounts },
  packingJobsSupabaseApi: { getUserJobs: api.getUserJobs },
  saleOrdersSupabaseApi: { getRecent: api.getRecent },
}))

vi.mock('../stores/authStore', () => ({
  useAuthStore: () => authState,
}))

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
}))

import Dashboard from './Dashboard'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const STATS = { activeShipments: 4, trucksCount: 3, routesToday: 2, deliveriesDone: 9 }
const ZERO_STATS = { activeShipments: 0, trucksCount: 0, routesToday: 0, deliveriesDone: 0 }

function LocationProbe() {
  const location = useLocation()
  return createElement('div', { 'data-testid': 'location-probe' }, location.pathname)
}

function renderDashboard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        MemoryRouter,
        { initialEntries: ['/dashboard'] },
        createElement(Dashboard),
        createElement(LocationProbe),
      ),
    ),
  )
}

beforeEach(() => {
  authState.user = { id: 'u1', name: 'Asha Rao', email: 'asha@example.com', role: 'user' }
  api.getDashboardStats.mockReset().mockResolvedValue({ ...STATS })
  api.getPendingOptimizationsCount.mockReset().mockResolvedValue(0)
  api.getWeeklyPackingCounts.mockReset().mockResolvedValue(DAYS.map((day) => ({ day, count: 0 })))
  api.getUserJobs.mockReset().mockResolvedValue([])
  api.getRecent.mockReset().mockResolvedValue([])
})

afterEach(() => {
  cleanup()
})

describe('Dashboard (RTL) render smoke', () => {
  it('renders without crashing and shows the populated stat cards', async () => {
    renderDashboard()

    expect(await screen.findByText('Active Shipments')).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Active Shipments' }).querySelector('p.text-3xl')?.textContent).toBe('4')
    expect(screen.getByText('Quick Actions')).toBeTruthy()
  })
})

describe('Dashboard (RTL) loading state', () => {
  it('shows skeleton placeholders and no stats or quick actions while data is pending', () => {
    api.getDashboardStats.mockReturnValue(new Promise(() => {}))
    const { container } = renderDashboard()

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
    expect(screen.queryByText('Active Shipments')).toBeNull()
    expect(screen.queryByText('Quick Actions')).toBeNull()
  })
})

describe('Dashboard (RTL) empty state', () => {
  it('shows zero stat cards and the import-orders prompt on a first run', async () => {
    api.getDashboardStats.mockResolvedValue({ ...ZERO_STATS })
    renderDashboard()

    expect(await screen.findByText('No sale orders yet')).toBeTruthy()
    const cards = screen.getAllByRole('status')
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual([
      'Active Shipments',
      'Vehicles available',
      'Routes Today',
      'Deliveries Done',
    ])
    expect(cards.every((c) => c.querySelector('p.text-3xl')?.textContent === '0')).toBe(true)
  })
})

describe('Dashboard (RTL) error state', () => {
  it('shows the error message and hides stats and quick actions when the stats call fails', async () => {
    api.getDashboardStats.mockRejectedValue(new Error('network down'))
    renderDashboard()

    expect(await screen.findByText('Failed to load dashboard')).toBeTruthy()
    expect(screen.getByText('Please check your connection and try again')).toBeTruthy()
    expect(screen.queryByText('Quick Actions')).toBeNull()
    expect(screen.queryByText('Active Shipments')).toBeNull()
  })
})

describe('Dashboard (RTL) primary action', () => {
  it('the Book Truck quick action opens the new booking route', async () => {
    renderDashboard()
    await screen.findByText('Quick Actions')

    fireEvent.click(screen.getByRole('button', { name: /Book Truck/ }))

    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toBe('/booking/new')
    })
  })
})
