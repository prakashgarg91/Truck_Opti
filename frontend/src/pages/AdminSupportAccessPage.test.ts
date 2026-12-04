import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  grant: vi.fn(),
}))

vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
vi.mock('../services/adminSupabaseApi', () => ({
  adminSupportAccessApi: {
    listOwnGrants: h.list,
    grant: h.grant,
  },
}))

import AdminSupportAccessPage from './AdminSupportAccessPage'
import { UserFacingError } from '../utils/userFacingError'

const JOB = '3f2a9c1e-0b7d-4e8a-9c31-7d2b5a6e8f10'
const MIN = 60_000

let root: Root | null = null
let container: HTMLElement | null = null

function grantRows() {
  const now = Date.now()
  return [
    {
      id: 'g-active',
      jobId: JOB,
      reason: 'Driver reports GPS drift',
      grantedAt: new Date(now - 10 * MIN).toISOString(),
      expiresAt: new Date(now + 50 * MIN).toISOString(),
    },
    {
      id: 'g-expired',
      jobId: '11111111-2222-4333-8444-555555555555',
      reason: 'Earlier check',
      grantedAt: new Date(now - 180 * MIN).toISOString(),
      expiresAt: new Date(now - 120 * MIN).toISOString(),
    },
  ]
}

async function mountPage() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/admin/support-access'] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/admin/support-access', element: createElement(AdminSupportAccessPage) }),
          createElement(Route, { path: '/admin', element: createElement('div', null, 'ADMIN-HOME') }),
        ),
      ),
    )
    await new Promise((r) => setTimeout(r, 0))
  })
}

const q = <T extends Element = HTMLElement>(sel: string) => (container as HTMLElement).querySelector(sel) as T | null
const qa = (sel: string) => Array.from((container as HTMLElement).querySelectorAll(sel))
const text = () => (container as HTMLElement).textContent || ''
const button = (label: RegExp) =>
  qa('button').find((b) => label.test(b.textContent || '') || label.test(b.getAttribute('aria-label') || '')) as HTMLButtonElement | undefined

async function click(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

async function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submitForm() {
  const form = q<HTMLFormElement>('form')!
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

const jobInput = () => q<HTMLInputElement>('#support-job-id')!
const reasonInput = () => q<HTMLTextAreaElement>('#support-reason')!

beforeEach(() => {
  vi.clearAllMocks()
  h.list.mockResolvedValue(grantRows())
  h.grant.mockResolvedValue({ grantId: 'g-new', expiresAt: new Date(Date.now() + 60 * MIN).toISOString() })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
  container = null
})

describe('AdminSupportAccessPage: grants list', () => {
  it('shows a loading status while the grants are fetched', async () => {
    h.list.mockReturnValue(new Promise(() => {}))
    await mountPage()
    expect(q('[data-testid="grants-loading"]')).not.toBeNull()
    expect(q('[data-testid="grants-table"]')).toBeNull()
  })

  it('renders one row per grant, newest first, with active minutes left or Expired', async () => {
    await mountPage()
    const rows = qa('[data-testid="grants-table"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Driver reports GPS drift')
    expect(rows[0].textContent).toMatch(/Active, \d+ min left/)
    expect(rows[1].textContent).toContain('Expired')
    expect(rows[1].textContent).not.toContain('min left')
  })

  it('does not show a read count column; the platform read log is not visible here', async () => {
    await mountPage()
    const headers = qa('[data-testid="grants-table"] thead th').map((th) => th.textContent)
    expect(headers).toEqual(['Job', 'Reason', 'Started', 'Ends', 'Status'])
    expect(text()).toContain('Read logs are kept by the platform and are not shown on this screen.')
  })

  it('empty state: no grants shows the notice and no table', async () => {
    h.list.mockResolvedValue([])
    await mountPage()
    expect(q('[data-testid="grants-empty"]')?.textContent).toContain('You have not started any support access yet.')
    expect(q('[data-testid="grants-table"]')).toBeNull()
  })

  it('error state: shows the shared error with Retry, never an empty list, and Retry reloads', async () => {
    h.list.mockRejectedValueOnce(new Error('relation leaked')).mockResolvedValueOnce(grantRows())
    await mountPage()
    expect(q('[data-testid="admin-load-error"]')).not.toBeNull()
    expect(text()).toContain('Unable to load support access grants right now. Please try again.')
    expect(text()).not.toContain('leaked')
    expect(q('[data-testid="grants-empty"]')).toBeNull()
    await click(button(/^Retry$/) as HTMLElement)
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(qa('[data-testid="grants-table"] tbody tr')).toHaveLength(2)
  })
})

describe('AdminSupportAccessPage: starting access', () => {
  it('labels the job and reason fields and states the 60-minute window', async () => {
    await mountPage()
    expect(q('label[for="support-job-id"]')?.textContent).toBe('Job ID')
    expect(q('label[for="support-reason"]')?.textContent).toBe('Reason for access')
    expect(text()).toContain('60 minutes')
    expect(button(/Start 60-minute access/)).toBeDefined()
  })

  it('the reason counter updates and the field has the 500 character limit', async () => {
    await mountPage()
    expect(reasonInput().maxLength).toBe(500)
    expect(q('#support-reason-count')?.textContent).toContain('0 of 500 characters')
    await setValue(reasonInput(), 'abc')
    expect(q('#support-reason-count')?.textContent).toContain('3 of 500 characters')
  })

  it('an empty submit shows both field errors, never calls the server, and focuses the job ID', async () => {
    await mountPage()
    await submitForm()
    expect(q('#support-job-id-error')?.getAttribute('role')).toBe('alert')
    expect(q('#support-reason-error')?.textContent).toBe('Enter why you need access to this job.')
    expect(h.grant).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(jobInput())
    expect(jobInput().getAttribute('aria-invalid')).toBe('true')
  })

  it('a job ID that is not a UUID shows the job error only and focuses the job ID', async () => {
    await mountPage()
    await setValue(jobInput(), 'LR-2026-0042')
    await setValue(reasonInput(), 'GPS drift')
    await submitForm()
    expect(q('#support-job-id-error')?.textContent).toContain('full UUID')
    expect(q('#support-reason-error')).toBeNull()
    expect(h.grant).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(jobInput())
  })

  it('a valid submit calls the grant with the trimmed values, confirms the expiry, clears the form and reloads the list', async () => {
    await mountPage()
    await setValue(jobInput(), `  ${JOB}  `)
    await setValue(reasonInput(), '  Driver reports GPS drift  ')
    await submitForm()
    expect(h.grant).toHaveBeenCalledWith(JOB, 'Driver reports GPS drift')
    expect(q('[role="status"]')?.textContent).toContain(`Access to job ${JOB} is open until`)
    expect(jobInput().value).toBe('')
    expect(reasonInput().value).toBe('')
    expect(h.list).toHaveBeenCalledTimes(2)
  })

  it('a server refusal shows its fixed message and does not confirm access', async () => {
    h.grant.mockRejectedValue(new UserFacingError('Only platform admins can start support access.'))
    await mountPage()
    await setValue(jobInput(), JOB)
    await setValue(reasonInput(), 'GPS drift')
    await submitForm()
    expect(q('#support-submit-error')?.textContent).toBe('Only platform admins can start support access.')
    expect(q('[role="status"]')).toBeNull()
  })

  it('an unexpected failure shows the generic message, not raw server text', async () => {
    h.grant.mockRejectedValue(new Error('pg: internal detail'))
    await mountPage()
    await setValue(jobInput(), JOB)
    await setValue(reasonInput(), 'GPS drift')
    await submitForm()
    expect(q('#support-submit-error')?.textContent).toBe('Support access could not be started. Please try again.')
    expect(text()).not.toContain('internal detail')
  })

  it('while the request is in flight the button is disabled and reads as busy', async () => {
    h.grant.mockReturnValue(new Promise(() => {}))
    await mountPage()
    await setValue(jobInput(), JOB)
    await setValue(reasonInput(), 'GPS drift')
    await submitForm()
    const busy = button(/Starting access/) as HTMLButtonElement
    expect(busy).toBeDefined()
    expect(busy.disabled).toBe(true)
    expect(busy.getAttribute('aria-busy')).toBe('true')
  })
})

describe('AdminSupportAccessPage: navigation', () => {
  it('the back button goes to the admin dashboard', async () => {
    await mountPage()
    await click(button(/Back to admin dashboard/) as HTMLElement)
    expect(text()).toContain('ADMIN-HOME')
  })
})
