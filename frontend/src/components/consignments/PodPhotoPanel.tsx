import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Camera, ChevronDown, ChevronUp } from 'lucide-react'
import { listPodPhotos, signedPodPhotoUrl, uploadPodPhoto, type PodPhotoRow } from '../../services/agencyPodPhotosApi'
import {
  POD_PHOTO_MAX_PER_LR,
  POD_PHOTO_PRIVACY_NOTE,
  PodPhotoError,
  podPhotoRemaining,
  stripAndResizePodPhoto,
  validatePodPhotoFile,
} from '../../lib/podPhoto'

/**
 * Proof-of-delivery photos of one LR (#70). Collapsed by default: opening it lists the photos and mints a short-lived
 * signed URL per thumbnail. Dispatcher, fleet manager and finance may add up to three photos; the photo is re-encoded
 * on this device first, so its EXIF and GPS data are not uploaded. There is no remove control by design. The photos
 * are never shown on the public tracking page.
 */

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const FILE_INPUT = `mt-1 block min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-2 file:font-semibold file:text-indigo-800 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 ${FOCUS_RING}`

export interface PodPhotoPanelProps {
  consignmentId: string
  grNumber: string
  /** dispatcher, fleet manager or finance. Other staff see that the photos are not shown for their role. */
  canUse: boolean
}

type Phase = 'idle' | 'preparing' | 'uploading'

export function PodPhotoPanel(props: PodPhotoPanelProps) {
  const { consignmentId, grNumber, canUse } = props
  const [open, setOpen] = useState(false)
  const [loadStatus, setLoadStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [loadMessage, setLoadMessage] = useState<string | null>(null)
  const [agencyId, setAgencyId] = useState<string | null>(null)
  const [photos, setPhotos] = useState<PodPhotoRow[]>([])
  const [urls, setUrls] = useState<Record<string, string | null>>({})
  const [phase, setPhase] = useState<Phase>('idle')
  const [actionError, setActionError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const mounted = useRef(true)
  const idPrefix = useId()
  const inputId = `${idPrefix}-file`
  const noteId = `${idPrefix}-note`

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    setLoadStatus('loading')
    setLoadMessage(null)
    try {
      const result = await listPodPhotos(consignmentId)
      if (!mounted.current) return
      if (!result.ok) {
        setLoadStatus('error')
        setLoadMessage(result.message)
        return
      }
      const signed = await Promise.all(
        result.photos.map(async (photo) => {
          const url = await signedPodPhotoUrl(photo.storage_path)
          return [photo.id, url.ok ? url.url : null] as const
        }),
      )
      if (!mounted.current) return
      setAgencyId(result.agencyId)
      setPhotos(result.photos)
      setUrls(Object.fromEntries(signed))
      setLoadStatus('ready')
    } catch {
      if (!mounted.current) return
      setLoadStatus('error')
      setLoadMessage('The delivery photos could not be loaded.')
    }
  }, [consignmentId])

  useEffect(() => {
    if (open && canUse) void refresh()
  }, [open, canUse, refresh])

  const busy = phase !== 'idle'
  const count = photos.length
  const remaining = podPhotoRemaining(count)
  const canAdd = canUse && loadStatus === 'ready' && agencyId !== null && remaining > 0 && !busy

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Clear the input so choosing the same file again still fires a change.
    event.target.value = ''
    if (!file) return
    setSaved(false)
    setActionError(null)
    if (agencyId === null) {
      setActionError('The delivery photos are still loading. Try again in a moment.')
      return
    }
    if (remaining <= 0) {
      setActionError(`This LR already has ${POD_PHOTO_MAX_PER_LR} delivery photos.`)
      return
    }
    const check = validatePodPhotoFile(file)
    if (!check.ok) {
      setActionError(check.message)
      return
    }

    setPhase('preparing')
    let blob: Blob
    try {
      blob = await stripAndResizePodPhoto(file)
    } catch (e) {
      setPhase('idle')
      setActionError(e instanceof PodPhotoError ? e.message : 'This photo cannot be prepared for upload.')
      return
    }

    setPhase('uploading')
    try {
      const result = await uploadPodPhoto({ consignmentId, agencyId, blob })
      if (!mounted.current) return
      if (!result.ok) {
        setActionError(result.message)
        return
      }
      setSaved(true)
      await refresh()
    } catch (e) {
      if (mounted.current) setActionError(e instanceof Error ? e.message : 'The delivery photo could not be saved.')
    } finally {
      if (mounted.current) setPhase('idle')
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3" data-testid={`pod-photos-panel-${consignmentId}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        data-testid={`pod-photos-toggle-${consignmentId}`}
        className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg text-left text-sm font-semibold text-slate-900 ${FOCUS_RING}`}
      >
        <span className="flex items-center gap-2">
          <Camera size={16} aria-hidden="true" />
          Delivery photos
        </span>
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </button>

      {open && (
        <div id={`${idPrefix}-body`} className="space-y-3">
          {!canUse && (
            <p className="text-sm text-slate-700">The delivery photos are not shown for your staff role.</p>
          )}

          {canUse && (
            <>
              <p id={noteId} className="text-xs text-slate-600">
                {POD_PHOTO_PRIVACY_NOTE}. The public tracking page never shows these photos.
              </p>

              {loadStatus === 'loading' && <p role="status" className="text-sm text-slate-600">Loading the delivery photos…</p>}
              {loadStatus === 'error' && <p role="alert" className="text-sm text-red-800">{loadMessage}</p>}

              {loadStatus === 'ready' && (
                <>
                  <p className="text-sm font-medium text-slate-800">
                    Photos: {count} of {POD_PHOTO_MAX_PER_LR}
                  </p>

                  {count === 0 && <p className="text-sm text-slate-600">No delivery photos yet.</p>}

                  {count > 0 && (
                    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={`Delivery photos for ${grNumber}`}>
                      {photos.map((photo, index) => {
                        const url = urls[photo.id]
                        return (
                          <li key={photo.id} className="space-y-1">
                            {url ? (
                              <a
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`block rounded-lg ${FOCUS_RING}`}
                                aria-label={`Open delivery photo ${index + 1} of ${count} for ${grNumber} in a new tab`}
                              >
                                <img
                                  src={url}
                                  alt={`Delivery photo ${index + 1} of ${count} for ${grNumber}`}
                                  loading="lazy"
                                  className="h-28 w-full rounded-lg object-cover"
                                />
                              </a>
                            ) : (
                              <p className="flex h-28 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-800">
                                Preview unavailable
                              </p>
                            )}
                            <p className="text-xs text-slate-600">
                              Added {new Date(photo.created_at).toLocaleString('en-IN')}
                            </p>
                          </li>
                        )
                      })}
                    </ul>
                  )}

                  {remaining > 0 ? (
                    <div className="space-y-2">
                      <label htmlFor={inputId} className="block text-sm font-medium text-slate-800">
                        Add a delivery photo
                      </label>
                      <input
                        id={inputId}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={!canAdd}
                        aria-describedby={noteId}
                        onChange={handleFile}
                        className={FILE_INPUT}
                        data-testid={`pod-photos-file-${consignmentId}`}
                      />
                      <p className="text-xs text-slate-600">
                        JPEG, PNG or WebP, up to 5 MB. The photo is resized and its location data removed on this device.
                      </p>
                    </div>
                  ) : (
                    <p className="text-sm text-slate-700">This LR already has {POD_PHOTO_MAX_PER_LR} delivery photos.</p>
                  )}

                  {phase === 'preparing' && <p role="status" className="text-xs text-slate-700">Preparing the photo…</p>}
                  {phase === 'uploading' && <p role="status" className="text-xs text-slate-700">Uploading the photo…</p>}
                  {actionError && <p role="alert" className="text-xs text-red-800">{actionError}</p>}
                  {saved && !actionError && <p role="status" className="text-xs text-green-800">Photo saved.</p>}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export default PodPhotoPanel
