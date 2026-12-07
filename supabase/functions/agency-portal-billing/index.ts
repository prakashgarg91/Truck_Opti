import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import {
  corsHeaders,
  handleRequestError,
  isRecord,
  jsonResponse,
  RequestError,
  requireAgencyContext,
} from '../_shared/portal-auth.ts'

type BillingRequest = { action: 'list' }

function parseRequestBody(body: unknown): BillingRequest {
  if (!isRecord(body) || typeof body.action !== 'string') {
    throw new RequestError('A valid action is required.')
  }

  if (body.action === 'list') {
    return { action: 'list' }
  }

  throw new RequestError('Unsupported action.')
}

// The first instant of the current calendar month in India (Asia/Kolkata, UTC+05:30, no DST), as an ISO string.
// The function runs in UTC, so new Date(y, m, 1) would start the month 5.5 hours late.
function indiaMonthStartIso(now: Date = new Date()): string {
  const IST_OFFSET_MS = 330 * 60_000
  const ist = new Date(now.getTime() + IST_OFFSET_MS)
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS).toISOString()
}

const PAGE_SIZE = 1000

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const { serviceClient, agencyId } = await requireAgencyContext(
      req.headers.get('Authorization'),
      { requireApproved: false, portal: 'billing' },
    )

    const body = req.method === 'GET' ? { action: 'list' as const } : parseRequestBody(await req.json())

    if (body.action === 'list') {
      const monthStart = indiaMonthStartIso()

      const [monthRes, pendingRes, paidRes, deliveredRes] = await Promise.all([
        serviceClient
          .from('agency_jobs')
          .select('fare')
          .eq('agency_id', agencyId)
          .eq('status', 'delivered')
          .gte('updated_at', monthStart),
        serviceClient
          .from('agency_jobs')
          .select('fare')
          .eq('agency_id', agencyId)
          .in('status', ['accepted', 'in_transit']),
        serviceClient
          .from('agency_jobs')
          .select('fare')
          .eq('agency_id', agencyId)
          .eq('status', 'delivered'),
        serviceClient
          .from('agency_jobs')
          .select('id, fare, updated_at, shipments(origin, destination, shipment_id)')
          .eq('agency_id', agencyId)
          .eq('status', 'delivered')
          .order('updated_at', { ascending: false }),
      ])

      const billingError = monthRes.error || pendingRes.error || paidRes.error || deliveredRes.error
      if (billingError) {
        console.error('Failed to fetch billing data', billingError)
        throw new RequestError('Unable to fetch billing data.', 500, false)
      }

      // Money actually received: the invoice receipts the agency recorded (cash, in paise). A reversed receipt is a
      // negative row in the same ledger, so it nets out. Read every page: PostgREST caps one read at 1000 rows.
      let receivedPaise = 0
      for (let from = 0; ; from += PAGE_SIZE) {
        const page = await serviceClient
          .from('agency_invoice_payments')
          .select('amount_paise')
          .eq('agency_id', agencyId)
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1)
        if (page.error) {
          console.error('Failed to fetch invoice receipts', page.error)
          throw new RequestError('Unable to fetch billing data.', 500, false)
        }
        const rows = (page.data ?? []) as { amount_paise: number | string | null }[]
        receivedPaise += rows.reduce((a, r) => a + Number(r.amount_paise ?? 0), 0)
        if (rows.length < PAGE_SIZE) break
      }

      const sum = (rows: { fare: number | null }[] | null) =>
        (rows ?? []).reduce((a, r) => a + (r.fare ?? 0), 0)

      const thisMonth = sum(monthRes.data)
      const pending = sum(pendingRes.data)
      // The fare of every delivered job: work done, not money received. totalPaid is kept for older clients only.
      const deliveredValue = sum(paidRes.data)
      const totalPaid = deliveredValue
      // The platform seller is not GST-registered and freight GST is the agency's own business,
      // so TruckOpti never invents a figure here. gstDue stays 0; the key is kept for the frontend.
      const gstDue = 0

      const jobs = (deliveredRes.data ?? []).map((j: Record<string, unknown>) => {
        const s = (Array.isArray(j.shipments) ? j.shipments[0] : j.shipments) as Record<string, unknown> | null
        return {
          id: j.id,
          fare: Number(j.fare ?? 0),
          origin: s?.origin ?? '—',
          destination: s?.destination ?? '—',
          updated_at: j.updated_at,
          shipment_id: s?.shipment_id ?? '',
        }
      })

      return jsonResponse({
        summary: {
          thisMonth,
          pending,
          totalPaid,
          deliveredValue,
          receivedPaise,
          gstDue,
        },
        jobs,
      })
    }

    throw new RequestError('Invalid request.', 400)
  } catch (error) {
    return handleRequestError('agency-portal-billing', error)
  }
})
