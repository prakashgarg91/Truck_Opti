/**
 * Proof-of-delivery photos (#70): rules and the client-side image preparation. Pure rules are exported for tests;
 * the database (20261208040000_consignment_pod_photos.sql) is the authority for every limit and path rule.
 *
 * A delivery photo can show a third party's signature and name, so the client never sends the original file:
 * the photo is decoded and drawn onto a canvas and encoded again as a JPEG. A canvas carries pixels only, so EXIF
 * and GPS metadata do not survive. If the browser cannot decode or encode the image, the photo is refused rather
 * than uploaded unchanged.
 */

export const POD_PHOTO_BUCKET = 'consignment-pod'
export const POD_PHOTO_MAX_PER_LR = 3
export const POD_PHOTO_MAX_BYTES = 5 * 1024 * 1024
export const POD_PHOTO_MAX_EDGE_PX = 1600
export const POD_PHOTO_JPEG_QUALITY = 0.85
/** Signed URLs for in-session thumbnails. Short-lived: a panel re-mints them each time it opens. */
export const POD_PHOTO_SIGNED_URL_SECONDS = 300

export const POD_PHOTO_ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export type PodPhotoContentType = 'image/jpeg' | 'image/png' | 'image/webp'

export const POD_PHOTO_PRIVACY_NOTE = 'Stored privately, visible to your agency staff only'

export class PodPhotoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PodPhotoError'
  }
}

export type PodPhotoFileCheck = { ok: true } | { ok: false; message: string }

/** Checks a chosen file before it is prepared: a supported image type, not empty, within the size limit. */
export function validatePodPhotoFile(file: { type: string; size: number }): PodPhotoFileCheck {
  if (!(POD_PHOTO_ACCEPTED_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, message: 'Choose a JPEG, PNG or WebP photo.' }
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, message: 'The photo is empty. Choose another photo.' }
  }
  if (file.size > POD_PHOTO_MAX_BYTES) {
    return { ok: false, message: 'The photo is larger than 5 MB. Choose a smaller photo.' }
  }
  return { ok: true }
}

/** How many more photos the LR can take, given the number already registered. */
export function podPhotoRemaining(count: number): number {
  if (!Number.isFinite(count) || count < 0) return 0
  return Math.max(0, POD_PHOTO_MAX_PER_LR - Math.floor(count))
}

/** The storage object path the database expects: {agency_id}/{consignment_id}/{uuid}.{ext}. */
export function podPhotoStoragePath(
  agencyId: string,
  consignmentId: string,
  uuid: string,
  contentType: PodPhotoContentType,
): string {
  const ext = contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/png' ? 'png' : 'webp'
  return `${agencyId}/${consignmentId}/${uuid}.${ext}`
}

/** Width and height scaled so the longer edge is at most maxEdge. Never enlarges a photo. */
export function fitWithin(width: number, height: number, maxEdge: number = POD_PHOTO_MAX_EDGE_PX): { width: number; height: number } {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const longest = Math.max(w, h)
  if (longest <= maxEdge) return { width: w, height: h }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  }
}

const UNREADABLE_MESSAGE = 'This photo cannot be prepared for upload. Take a new photo or choose a JPEG, PNG or WebP image.'

/**
 * Decodes the photo, draws it onto a white canvas at most 1600 px on its longer edge, and encodes it again as a
 * JPEG. The result carries no EXIF or GPS data. Throws PodPhotoError if the image cannot be decoded or encoded.
 * Needs a browser (createImageBitmap, canvas); callers run it only in the client.
 */
export async function stripAndResizePodPhoto(file: Blob): Promise<Blob> {
  const check = validatePodPhotoFile({ type: file.type, size: file.size })
  if (!check.ok) throw new PodPhotoError(check.message)

  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new PodPhotoError(UNREADABLE_MESSAGE)
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new PodPhotoError(UNREADABLE_MESSAGE)
  }

  try {
    const target = fitWithin(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = target.width
    canvas.height = target.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new PodPhotoError(UNREADABLE_MESSAGE)

    // White under the photo: a PNG with transparency would otherwise encode as black.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, target.width, target.height)
    ctx.drawImage(bitmap, 0, 0, target.width, target.height)

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), 'image/jpeg', POD_PHOTO_JPEG_QUALITY)
    })
    if (!blob || blob.type !== 'image/jpeg') throw new PodPhotoError(UNREADABLE_MESSAGE)
    if (blob.size > POD_PHOTO_MAX_BYTES) {
      throw new PodPhotoError('The photo is still larger than 5 MB after resizing. Choose a smaller photo.')
    }
    return blob
  } finally {
    bitmap.close()
  }
}
