import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70 proof-of-delivery photos: the panel of one LR. Collapsed by default; opening it lists the photos with signed
// thumbnails; staff who may use it add a photo after on-device preparation; a full LR offers no upload; viewers see
// only that the photos are not shown for their role. There is no remove control.

const h = vi.hoisted(() => ({
    listPodPhotos: vi.fn(),
    signedPodPhotoUrl: vi.fn(),
    uploadPodPhoto: vi.fn(),
    strip: vi.fn(),
}))

vi.mock('../../services/agencyPodPhotosApi', () => ({
    listPodPhotos: h.listPodPhotos,
    signedPodPhotoUrl: h.signedPodPhotoUrl,
    uploadPodPhoto: h.uploadPodPhoto,
}))

vi.mock('../../lib/podPhoto', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/podPhoto')>()),
    stripAndResizePodPhoto: h.strip,
}))

import PodPhotoPanel, { type PodPhotoPanelProps } from './PodPhotoPanel'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const AGENCY = '11111111-1111-4111-8111-111111111111'
const CONSIGNMENT = 'c-1'
const GR = 'AGY/2026-27/000001'

function photo(id: string, n: number) {
    return {
        id,
        storage_path: `${AGENCY}/${CONSIGNMENT}/${n}.jpg`,
        content_type: 'image/jpeg',
        size_bytes: 1000 * n,
        created_at: '2026-12-04T10:00:00Z',
    }
}

function props(over: Partial<PodPhotoPanelProps> = {}): PodPhotoPanelProps {
    return { consignmentId: CONSIGNMENT, grNumber: GR, canUse: true, ...over }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    h.listPodPhotos.mockReset()
    h.signedPodPhotoUrl.mockReset()
    h.uploadPodPhoto.mockReset()
    h.strip.mockReset()
    h.signedPodPhotoUrl.mockImplementation(async (path: string) => ({ ok: true, url: `https://signed.example/${path}` }))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

async function render(p: PodPhotoPanelProps) {
    await act(async () => {
        root.render(createElement(PodPhotoPanel, p))
    })
}

const q = (sel: string) => container.querySelector(sel) as HTMLElement | null
const text = () => container.textContent ?? ''

async function toggle() {
    await act(async () => {
        q(`[data-testid="pod-photos-toggle-${CONSIGNMENT}"]`)!.click()
    })
}

async function chooseFile(file: File) {
    const input = q(`[data-testid="pod-photos-file-${CONSIGNMENT}"]`) as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
    })
}

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}

describe('PodPhotoPanel', () => {
    it('is collapsed by default and reads nothing until opened', async () => {
        await render(props())
        expect(q(`[data-testid="pod-photos-toggle-${CONSIGNMENT}"]`)!.getAttribute('aria-expanded')).toBe('false')
        expect(h.listPodPhotos).not.toHaveBeenCalled()
    })

    it('shows the empty state and the privacy note when the LR has no photos', async () => {
        h.listPodPhotos.mockResolvedValue({ ok: true, agencyId: AGENCY, maxPhotos: 3, photos: [] })
        await render(props())
        await toggle()
        await flush()
        expect(h.listPodPhotos).toHaveBeenCalledWith(CONSIGNMENT)
        expect(text()).toContain('No delivery photos yet.')
        expect(text()).toContain('Photos: 0 of 3')
        expect(text()).toContain('Stored privately, visible to your agency staff only')
        expect(text()).toContain('The public tracking page never shows these photos.')
    })

    it('shows a thumbnail per photo from its signed URL, and offers no remove control', async () => {
        h.listPodPhotos.mockResolvedValue({ ok: true, agencyId: AGENCY, maxPhotos: 3, photos: [photo('p-1', 1), photo('p-2', 2)] })
        await render(props())
        await toggle()
        await flush()
        const imgs = Array.from(container.querySelectorAll('img'))
        expect(imgs).toHaveLength(2)
        expect(imgs[0].getAttribute('src')).toBe(`https://signed.example/${AGENCY}/${CONSIGNMENT}/1.jpg`)
        expect(imgs[0].getAttribute('alt')).toBe(`Delivery photo 1 of 2 for ${GR}`)
        expect(text()).toContain('Photos: 2 of 3')
        const buttonLabels = Array.from(container.querySelectorAll('button')).map((b) => b.textContent ?? '')
        expect(buttonLabels.some((label) => /remove|delete/i.test(label))).toBe(false)
    })

    it('prepares, uploads and refreshes the list after a successful photo', async () => {
        h.listPodPhotos.mockResolvedValue({ ok: true, agencyId: AGENCY, maxPhotos: 3, photos: [] })
        const prepared = new Blob(['jpeg'], { type: 'image/jpeg' })
        h.strip.mockResolvedValue(prepared)
        h.uploadPodPhoto.mockResolvedValue({ ok: true, photoId: 'p-9', photoCount: 1 })
        await render(props())
        await toggle()
        await flush()

        await chooseFile(new File(['raw'], 'pod.jpg', { type: 'image/jpeg' }))
        await flush()

        expect(h.strip).toHaveBeenCalledTimes(1)
        expect(h.uploadPodPhoto).toHaveBeenCalledWith({ consignmentId: CONSIGNMENT, agencyId: AGENCY, blob: prepared })
        expect(h.listPodPhotos).toHaveBeenCalledTimes(2)
        expect(text()).toContain('Photo saved.')
    })

    it('shows the refusal from the server and does not claim success', async () => {
        h.listPodPhotos.mockResolvedValue({ ok: true, agencyId: AGENCY, maxPhotos: 3, photos: [] })
        h.strip.mockResolvedValue(new Blob(['jpeg'], { type: 'image/jpeg' }))
        h.uploadPodPhoto.mockResolvedValue({ ok: false, error: 'too_many_photos', message: 'This LR already has 3 delivery photos.' })
        await render(props())
        await toggle()
        await flush()
        await chooseFile(new File(['raw'], 'pod.png', { type: 'image/png' }))
        await flush()
        const alert = container.querySelector('[role="alert"]')
        expect(alert?.textContent).toBe('This LR already has 3 delivery photos.')
        expect(text()).not.toContain('Photo saved.')
    })

    it('refuses an unsupported file before preparing or uploading anything', async () => {
        h.listPodPhotos.mockResolvedValue({ ok: true, agencyId: AGENCY, maxPhotos: 3, photos: [] })
        await render(props())
        await toggle()
        await flush()
        await chooseFile(new File(['gif'], 'pod.gif', { type: 'image/gif' }))
        await flush()
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('Choose a JPEG, PNG or WebP photo.')
        expect(h.strip).not.toHaveBeenCalled()
        expect(h.uploadPodPhoto).not.toHaveBeenCalled()
    })

    it('offers no upload once the LR holds three photos', async () => {
        h.listPodPhotos.mockResolvedValue({
            ok: true,
            agencyId: AGENCY,
            maxPhotos: 3,
            photos: [photo('p-1', 1), photo('p-2', 2), photo('p-3', 3)],
        })
        await render(props())
        await toggle()
        await flush()
        expect(q(`[data-testid="pod-photos-file-${CONSIGNMENT}"]`)).toBeNull()
        expect(text()).toContain('This LR already has 3 delivery photos.')
    })

    it('shows a readable error when the photos cannot be loaded', async () => {
        h.listPodPhotos.mockResolvedValue({ ok: false, error: 'not_found', message: 'This consignment was not found.' })
        await render(props())
        await toggle()
        await flush()
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('This consignment was not found.')
    })

    it('tells a viewer the photos are not shown for their role and reads nothing', async () => {
        await render(props({ canUse: false }))
        await toggle()
        await flush()
        expect(text()).toContain('The delivery photos are not shown for your staff role.')
        expect(h.listPodPhotos).not.toHaveBeenCalled()
        expect(q(`[data-testid="pod-photos-file-${CONSIGNMENT}"]`)).toBeNull()
    })
})
