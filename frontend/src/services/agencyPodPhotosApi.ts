import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import {
  POD_PHOTO_BUCKET,
  POD_PHOTO_MAX_PER_LR,
  POD_PHOTO_SIGNED_URL_SECONDS,
  podPhotoStoragePath,
  type PodPhotoContentType,
} from '../lib/podPhoto'

/**
 * Proof-of-delivery photos (#70). Metadata is read and registered through the SECURITY DEFINER RPCs of
 * 20261208040000_consignment_pod_photos.sql; the bytes go to the private 'consignment-pod' bucket and are read
 * through short-lived signed URLs minted here. A business refusal is a typed RESULT, never an exception.
 */

export interface PodPhotoRow {
    id: string
    storage_path: string
    content_type: string
    size_bytes: number
    created_at: string
}

export type PodPhotoErrorCode =
    | 'forbidden_scope'
    | 'not_found'
    | 'too_many_photos'
    | 'path_in_use'
    | 'invalid_path'
    | 'invalid_content_type'
    | 'invalid_size'
    | 'object_not_found'
    | 'upload_failed'
    | 'unknown'

export type PodPhotoListResult =
    | { ok: true; agencyId: string; maxPhotos: number; photos: PodPhotoRow[] }
    | { ok: false; error: PodPhotoErrorCode; message: string }

export type PodPhotoUploadResult =
    | { ok: true; photoId: string; photoCount: number }
    | { ok: false; error: PodPhotoErrorCode; message: string }

export type PodPhotoUrlResult = { ok: true; url: string } | { ok: false; message: string }

type Envelope = { ok?: unknown; error?: unknown; [key: string]: unknown }

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

const MESSAGES: Record<PodPhotoErrorCode, string> = {
    forbidden_scope: 'Your access scope does not allow delivery photos.',
    not_found: 'This consignment was not found.',
    too_many_photos: `This LR already has ${POD_PHOTO_MAX_PER_LR} delivery photos.`,
    path_in_use: 'This photo was already saved to another LR. Try the upload again.',
    invalid_path: 'The photo path does not match this LR. Try the upload again.',
    invalid_content_type: 'The photo type does not match its file. Choose the photo again.',
    invalid_size: 'The photo size is outside the allowed range. Choose a smaller photo.',
    object_not_found: 'The photo did not finish uploading. Try again.',
    upload_failed: 'The photo could not be uploaded. Check your connection and try again.',
    unknown: 'The delivery photos could not be updated.',
}

const KNOWN_ERRORS = new Set<string>(Object.keys(MESSAGES))

function codeOf(value: unknown): PodPhotoErrorCode {
    return typeof value === 'string' && KNOWN_ERRORS.has(value) ? (value as PodPhotoErrorCode) : 'unknown'
}

async function callRpc(name: string, args: Record<string, unknown>, fallback: string): Promise<Envelope> {
    // Call as a method: the client's rpc() relies on `this`; a detached call crashes.
    const client = supabase as unknown as RpcClient
    const { data, error } = await client.rpc(name, args)
    if (error) throw new UserFacingError(fallback)
    const envelope = (Array.isArray(data) ? data[0] : data) as Envelope | null | undefined
    if (!envelope || typeof envelope.ok !== 'boolean') throw new UserFacingError(fallback)
    return envelope
}

function refused(envelope: Envelope): { ok: false; error: PodPhotoErrorCode; message: string } {
    const error = codeOf(envelope.error)
    return { ok: false, error, message: MESSAGES[error] }
}

function asNumber(value: unknown): number {
    const n = typeof value === 'string' ? Number(value) : value
    return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

/** Photo metadata of one LR, with the agency id the storage path needs. Viewers are refused. */
export async function listPodPhotos(consignmentId: string): Promise<PodPhotoListResult> {
    const fallback = 'The delivery photos could not be loaded.'
    const envelope = await callRpc('agency_consignment_pod_photo_list', { p_consignment_id: consignmentId }, fallback)
    if (envelope.ok !== true) return refused(envelope)
    if (typeof envelope.agency_id !== 'string') throw new UserFacingError(fallback)
    const rows = Array.isArray(envelope.photos) ? envelope.photos : []
    const photos: PodPhotoRow[] = rows
        .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
        .map((r) => ({
            id: String(r.id),
            storage_path: String(r.storage_path),
            content_type: String(r.content_type),
            size_bytes: asNumber(r.size_bytes),
            created_at: String(r.created_at),
        }))
    return {
        ok: true,
        agencyId: envelope.agency_id,
        maxPhotos: typeof envelope.max_photos === 'number' ? envelope.max_photos : POD_PHOTO_MAX_PER_LR,
        photos,
    }
}

function newUuid(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    throw new UserFacingError('This browser cannot create a photo name. Use an up-to-date browser.')
}

/**
 * Uploads one prepared JPEG to the private bucket under the caller's agency and this LR, then registers it.
 * The blob must already be prepared by stripAndResizePodPhoto (EXIF and GPS removed, JPEG, at most 1600 px).
 * If the upload succeeds but the registration is refused, the object stays in the bucket without metadata:
 * staff cannot see or delete it from the client (no delete policy exists). See the closing report.
 */
export async function uploadPodPhoto(input: {
    consignmentId: string
    agencyId: string
    blob: Blob
}): Promise<PodPhotoUploadResult> {
    const contentType: PodPhotoContentType = 'image/jpeg'
    const path = podPhotoStoragePath(input.agencyId, input.consignmentId, newUuid(), contentType)

    const { error: uploadError } = await supabase.storage
        .from(POD_PHOTO_BUCKET)
        .upload(path, input.blob, { contentType, upsert: false })
    if (uploadError) return { ok: false, error: 'upload_failed', message: MESSAGES.upload_failed }

    const envelope = await callRpc(
        'agency_consignment_pod_photo_register',
        {
            p_consignment_id: input.consignmentId,
            p_storage_path: path,
            p_content_type: contentType,
            p_size_bytes: input.blob.size,
        },
        'The delivery photo could not be saved.',
    )
    if (envelope.ok !== true) return refused(envelope)
    if (typeof envelope.photo_id !== 'string') throw new UserFacingError('The delivery photo could not be saved.')
    return {
        ok: true,
        photoId: envelope.photo_id,
        photoCount: typeof envelope.photo_count === 'number' ? envelope.photo_count : 0,
    }
}

/** A short-lived signed URL for one photo. The bucket is private; the URL expires after five minutes. */
export async function signedPodPhotoUrl(storagePath: string): Promise<PodPhotoUrlResult> {
    try {
        const { data, error } = await supabase.storage
            .from(POD_PHOTO_BUCKET)
            .createSignedUrl(storagePath, POD_PHOTO_SIGNED_URL_SECONDS)
        if (error || !data?.signedUrl) return { ok: false, message: 'This photo cannot be shown right now.' }
        return { ok: true, url: data.signedUrl }
    } catch {
        return { ok: false, message: 'This photo cannot be shown right now.' }
    }
}
