import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  POD_PHOTO_MAX_BYTES,
  PodPhotoError,
  fitWithin,
  podPhotoRemaining,
  podPhotoStoragePath,
  stripAndResizePodPhoto,
  validatePodPhotoFile,
} from './podPhoto'

const AGENCY = '11111111-1111-4111-8111-111111111111'
const CONSIGNMENT = '22222222-2222-4222-8222-222222222222'
const UUID = '33333333-3333-4333-8333-333333333333'

describe('validatePodPhotoFile', () => {
  it('accepts JPEG, PNG and WebP within the size limit', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(validatePodPhotoFile({ type, size: 1000 })).toEqual({ ok: true })
    }
  })

  it('accepts a photo of exactly 5 MiB and refuses one byte more', () => {
    expect(validatePodPhotoFile({ type: 'image/jpeg', size: POD_PHOTO_MAX_BYTES })).toEqual({ ok: true })
    const over = validatePodPhotoFile({ type: 'image/jpeg', size: POD_PHOTO_MAX_BYTES + 1 })
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.message).toMatch(/larger than 5 MB/)
  })

  it('refuses other types, including GIF and HEIC', () => {
    for (const type of ['image/gif', 'image/heic', 'application/pdf', '']) {
      const r = validatePodPhotoFile({ type, size: 1000 })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.message).toBe('Choose a JPEG, PNG or WebP photo.')
    }
  })

  it('refuses an empty file', () => {
    const r = validatePodPhotoFile({ type: 'image/jpeg', size: 0 })
    expect(r.ok).toBe(false)
  })
})

describe('podPhotoRemaining', () => {
  it('counts down from three and never goes negative', () => {
    expect(podPhotoRemaining(0)).toBe(3)
    expect(podPhotoRemaining(2)).toBe(1)
    expect(podPhotoRemaining(3)).toBe(0)
    expect(podPhotoRemaining(7)).toBe(0)
    expect(podPhotoRemaining(-1)).toBe(0)
    expect(podPhotoRemaining(Number.NaN)).toBe(0)
  })
})

describe('podPhotoStoragePath', () => {
  it('builds {agency}/{consignment}/{uuid}.{ext} with the extension of the content type', () => {
    expect(podPhotoStoragePath(AGENCY, CONSIGNMENT, UUID, 'image/jpeg')).toBe(`${AGENCY}/${CONSIGNMENT}/${UUID}.jpg`)
    expect(podPhotoStoragePath(AGENCY, CONSIGNMENT, UUID, 'image/png')).toBe(`${AGENCY}/${CONSIGNMENT}/${UUID}.png`)
    expect(podPhotoStoragePath(AGENCY, CONSIGNMENT, UUID, 'image/webp')).toBe(`${AGENCY}/${CONSIGNMENT}/${UUID}.webp`)
  })
})

describe('fitWithin', () => {
  it('scales a large landscape photo so its longer edge is 1600 px, keeping the aspect ratio', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 })
  })

  it('scales a tall photo by its height', () => {
    expect(fitWithin(3000, 6000)).toEqual({ width: 800, height: 1600 })
  })

  it('never enlarges a photo already within the limit', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
    expect(fitWithin(1600, 1600)).toEqual({ width: 1600, height: 1600 })
  })

  it('never returns a zero dimension', () => {
    const r = fitWithin(100000, 1)
    expect(r.width).toBe(1600)
    expect(r.height).toBeGreaterThanOrEqual(1)
  })
})

describe('stripAndResizePodPhoto', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('refuses when the browser cannot decode images (no createImageBitmap)', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    const file = new Blob(['x'], { type: 'image/jpeg' })
    await expect(stripAndResizePodPhoto(file)).rejects.toBeInstanceOf(PodPhotoError)
  })

  it('refuses a file the decoder rejects, rather than uploading it unchanged', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode failed')))
    const file = new Blob(['x'], { type: 'image/png' })
    await expect(stripAndResizePodPhoto(file)).rejects.toThrow(/cannot be prepared/)
  })

  it('refuses an unsupported type before decoding', async () => {
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)
    const file = new Blob(['x'], { type: 'image/gif' })
    await expect(stripAndResizePodPhoto(file)).rejects.toThrow(/JPEG, PNG or WebP/)
    expect(decode).not.toHaveBeenCalled()
  })

  it('draws the photo at the fitted size on a white canvas and returns a JPEG blob, closing the bitmap', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 4000, height: 3000, close }))
    const drawImage = vi.fn()
    const fillRect = vi.fn()
    const ctx = { fillRect, drawImage, fillStyle: '' }
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx),
      toBlob: (cb: (b: Blob | null) => void, type: string) => cb(new Blob(['jpeg-bytes'], { type })),
    }
    const realCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) =>
      tag === 'canvas' ? canvas : realCreate(tag, opts)) as typeof document.createElement)

    const out = await stripAndResizePodPhoto(new Blob(['x'], { type: 'image/png' }))
    expect(out.type).toBe('image/jpeg')
    expect(canvas.width).toBe(1600)
    expect(canvas.height).toBe(1200)
    expect(fillRect).toHaveBeenCalledWith(0, 0, 1600, 1200)
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200)
    expect(close).toHaveBeenCalledTimes(1)
  })
})
