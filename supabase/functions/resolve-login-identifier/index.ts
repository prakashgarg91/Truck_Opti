import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.90.0'
import {
  buildRateLimitBuckets,
  buildResolveSuccessBody,
  decideRateLimit,
  extractClientIp,
  parseLoginIdentifierRequest,
  RATE_LIMITED_ERROR,
  UNAVAILABLE_ERROR,
} from '../_shared/loginResolver.ts'

// Audit P1-2: login-ID -> email lookup for the sign-in screen, moved off the anon RPC.
// Called before sign-in, so it is anonymous (verify_jwt = false in supabase/config.toml).
// Abuse controls: fixed-window counters per client IP and per identifier digest
// (migration 20261203010000_login_resolver_rate_limit.sql), enforced before the lookup runs.
// Response for an unknown ID has the same shape and status as a known one.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Unsupported method.' }, 405)
  }

  try {
    let body: unknown = null
    try {
      body = await req.json()
    } catch {
      body = null
    }

    const parsed = parseLoginIdentifierRequest(body)
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error.code, message: parsed.error.message }, parsed.error.status)
    }
    const { identifier } = parsed

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) {
      console.error('[resolve-login-identifier] Supabase environment is not configured')
      return jsonResponse({ error: UNAVAILABLE_ERROR.code, message: UNAVAILABLE_ERROR.message }, UNAVAILABLE_ERROR.status)
    }

    const serviceClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const identifierDigest = await sha256Hex(identifier)
    const buckets = buildRateLimitBuckets({
      clientIp: extractClientIp(req.headers.get('x-forwarded-for')),
      identifierDigest,
    })

    // Count every bucket before deciding, so a refused request still advances both counters.
    const allowedByBucket: boolean[] = []
    for (const bucket of buckets) {
      const { data, error } = await serviceClient.rpc('consume_login_resolver_quota', {
        p_bucket_key: bucket.bucketKey,
        p_window_seconds: bucket.windowSeconds,
        p_max_hits: bucket.maxHits,
      })
      if (error || typeof data !== 'boolean') {
        console.error('[resolve-login-identifier] rate-limit check failed', error)
        return jsonResponse({ error: UNAVAILABLE_ERROR.code, message: UNAVAILABLE_ERROR.message }, UNAVAILABLE_ERROR.status)
      }
      allowedByBucket.push(data)
    }

    if (!decideRateLimit(allowedByBucket).allowed) {
      return new Response(JSON.stringify({ error: RATE_LIMITED_ERROR.code, message: RATE_LIMITED_ERROR.message }), {
        status: RATE_LIMITED_ERROR.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '60' },
      })
    }

    const { data: email, error: lookupError } = await serviceClient.rpc('resolve_login_identifier', {
      p_identifier: identifier,
    })
    if (lookupError) {
      console.error('[resolve-login-identifier] lookup failed', lookupError)
      return jsonResponse({ error: UNAVAILABLE_ERROR.code, message: UNAVAILABLE_ERROR.message }, UNAVAILABLE_ERROR.status)
    }

    return jsonResponse(buildResolveSuccessBody(typeof email === 'string' ? email : null))
  } catch (error) {
    console.error('Unhandled resolve-login-identifier error', error)
    return jsonResponse({ error: UNAVAILABLE_ERROR.code, message: UNAVAILABLE_ERROR.message }, UNAVAILABLE_ERROR.status)
  }
})
