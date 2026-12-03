// Outgoing webhook sender (#70 item 7): a THIN shell around webhook_deliveries_claim / webhook_delivery_record.
// Deploy with: supabase functions deploy webhook-dispatch --no-verify-jwt
// Needs the secret WEBHOOK_DISPATCH_SECRET; the scheduler (Supabase Cron, every minute) sends it as
// "Authorization: Bearer <secret>". See docs/WEBHOOKS.md.
//
// Each run: claim up to 25 due deliveries (60 s lease), sign and POST them 5 at a time with a 10 s timeout,
// record every result. Endpoint secrets, payloads and answers are never logged. No CORS: server-to-server.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.90.0'
import { timingSafeEqualStrings } from '../_shared/razorpay.ts'
import { mapLimited, parseClaim, sendDelivery } from '../_shared/webhooks.ts'

const BATCH = 25
const LEASE_SECONDS = 60
const PARALLEL = 5

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** Every A and AAAA address for a host. Fails closed: with no DNS API the attempt records dns_failed. */
async function resolveHost(host: string): Promise<string[]> {
  if (typeof Deno.resolveDns !== 'function') throw new Error('dns unavailable')
  const [a, aaaa] = await Promise.allSettled([Deno.resolveDns(host, 'A'), Deno.resolveDns(host, 'AAAA')])
  return [...(a.status === 'fulfilled' ? a.value : []), ...(aaaa.status === 'fulfilled' ? aaaa.value : [])]
}

function bearer(header: string | null): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(header?.trim() ?? '')
  return match ? match[1].trim() : null
}

serve(async (req) => {
  if (req.method !== 'POST') {
    return reply(405, { ok: false, error: 'method_not_allowed' })
  }

  const expected = Deno.env.get('WEBHOOK_DISPATCH_SECRET') ?? ''
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (expected.length < 32 || !supabaseUrl || !serviceKey) {
    console.error('[webhook-dispatch] not configured')
    return reply(500, { ok: false, error: 'not_configured' })
  }

  const given = bearer(req.headers.get('authorization'))
  if (!given || !timingSafeEqualStrings(given, expected)) {
    return reply(401, { ok: false, error: 'unauthorized' })
  }

  try {
    const supabase = createClient(supabaseUrl, serviceKey)
    const { data, error } = await supabase.rpc('webhook_deliveries_claim', {
      p_limit: BATCH,
      p_lease_seconds: LEASE_SECONDS,
    })
    if (error) {
      console.error('[webhook-dispatch] claim failed', error.code ?? 'unknown')
      return reply(503, { ok: false, error: 'temporarily_unavailable' })
    }
    const deliveries = parseClaim(data)
    if (deliveries === null) {
      console.error('[webhook-dispatch] claim returned an unexpected shape')
      return reply(503, { ok: false, error: 'temporarily_unavailable' })
    }

    const counts = { claimed: deliveries.length, delivered: 0, retrying: 0, failed: 0, unrecorded: 0 }
    await mapLimited(deliveries, PARALLEL, async (delivery) => {
      const result = await sendDelivery(fetch, resolveHost, delivery, Date.now() / 1000)
      const recorded = await supabase.rpc('webhook_delivery_record', {
        p_delivery_id: delivery.deliveryId,
        p_attempt: delivery.attempt,
        p_ok: result.ok,
        p_status_code: result.statusCode,
        p_error: result.error,
      })
      const status = recorded.error ? null : (recorded.data as { status?: unknown } | null)?.status
      if (status === 'delivered') counts.delivered += 1
      else if (status === 'retrying') counts.retrying += 1
      else if (status === 'failed') counts.failed += 1
      else counts.unrecorded += 1
      console.log('[webhook-dispatch]', delivery.deliveryId, delivery.eventType, result.ok ? 'ok' : result.error)
    })

    return reply(200, { ok: true, ...counts })
  } catch (error) {
    console.error('[webhook-dispatch] unexpected error', error instanceof Error ? error.name : 'unknown')
    return reply(500, { ok: false, error: 'temporarily_unavailable' })
  }
})
