import { supabase } from '../lib/supabase'
import { normaliseIndianPhone } from '../lib/whatsappLink'

/**
 * Messaging consent for click-to-send WhatsApp updates (#70 item 2, step 1).
 * Reads go through RLS (dispatcher, fleet_manager, finance). Writes are the SECURITY DEFINER
 * commands agency_messaging_consent_record / agency_messaging_consent_revoke of
 * 20261206030000_messaging_consents.sql. A business refusal is a typed result, never an exception.
 */

export type MessagingSubjectType = 'driver' | 'client'
export type MessagingPurpose = 'trip' | 'payment'
export type MessagingConsentSource = 'in_app_checkbox' | 'signed_form' | 'verbal_logged'

export const CONSENT_SOURCE_LABELS: Record<MessagingConsentSource, string> = {
  in_app_checkbox: 'Ticked in this app',
  signed_form: 'Signed paper form',
  verbal_logged: 'Given verbally (logged)',
}

export interface MessagingConsentRow {
  id: string
  phone_e164: string
  subject_type: MessagingSubjectType
  purpose: MessagingPurpose
  consent_source: MessagingConsentSource
  consented_at: string
  recorded_by: string | null
  revoked_at: string | null
  revoked_by: string | null
}

export type RecordConsentResult =
  | { ok: true; id: string; alreadyActive: boolean }
  | { ok: false; error: 'forbidden_scope' | 'invalid_phone' | 'invalid_subject_type' | 'invalid_purpose' | 'invalid_source' | 'unknown' }

export type RevokeConsentResult = { ok: true; alreadyRevoked: boolean } | { ok: false; error: 'forbidden_scope' | 'not_found' | 'unknown' }

const COLUMNS = 'id,phone_e164,subject_type,purpose,consent_source,consented_at,recorded_by,revoked_at,revoked_by'

const KNOWN_ERRORS = new Set(['forbidden_scope', 'invalid_phone', 'invalid_subject_type', 'invalid_purpose', 'invalid_source'])

export const messagingConsentApi = {
  /** Consent rows the caller may read (the agency's, newest first). Revoked rows are kept for the trail. */
  async listConsents(): Promise<MessagingConsentRow[]> {
    const { data, error } = await supabase
      .from('agency_messaging_consents')
      .select(COLUMNS)
      .order('consented_at', { ascending: false })
    if (error) throw error
    return (data ?? []) as MessagingConsentRow[]
  },

  /** The active consent for a phone number and purpose, or undefined. Phone is normalised first. */
  activeConsentFor(rows: readonly MessagingConsentRow[], phone: string, purpose: MessagingPurpose): MessagingConsentRow | undefined {
    const e164 = normaliseIndianPhone(phone)
    if (!e164) return undefined
    return rows.find((r) => r.phone_e164 === e164 && r.purpose === purpose && r.revoked_at === null)
  },

  async recordConsent(input: {
    phone: string
    subjectType: MessagingSubjectType
    purpose: MessagingPurpose
    source: MessagingConsentSource
  }): Promise<RecordConsentResult> {
    const { data, error } = await supabase.rpc('agency_messaging_consent_record', {
      p_phone: input.phone,
      p_subject_type: input.subjectType,
      p_purpose: input.purpose,
      p_source: input.source,
    })
    if (error) return { ok: false, error: 'unknown' }
    const r = data as { ok?: boolean; id?: string; already_active?: boolean; error?: string } | null
    if (r?.ok === true && typeof r.id === 'string') return { ok: true, id: r.id, alreadyActive: r.already_active === true }
    type RecordErrorCode = Extract<RecordConsentResult, { ok: false }>['error']
    const code: RecordErrorCode = typeof r?.error === 'string' && KNOWN_ERRORS.has(r.error) ? (r.error as RecordErrorCode) : 'unknown'
    return { ok: false, error: code }
  },

  async revokeConsent(id: string): Promise<RevokeConsentResult> {
    const { data, error } = await supabase.rpc('agency_messaging_consent_revoke', { p_id: id })
    if (error) return { ok: false, error: 'unknown' }
    const r = data as { ok?: boolean; already_revoked?: boolean; error?: string } | null
    if (r?.ok === true) return { ok: true, alreadyRevoked: r.already_revoked === true }
    if (r?.error === 'forbidden_scope' || r?.error === 'not_found') return { ok: false, error: r.error }
    return { ok: false, error: 'unknown' }
  },
}
