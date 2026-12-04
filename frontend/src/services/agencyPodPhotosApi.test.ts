import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    upload: vi.fn(),
    createSignedUrl: vi.fn(),
    from: vi.fn(),
}))

// The real SupabaseClient methods depend on `this`; these wrappers fail loudly unless the service calls rpc as a method.
vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return h.rpc(...args)
    }
    client.storage = { from: h.from }
    return { supabase: client }
})

import { listPodPhotos, signedPodPhotoUrl, uploadPodPhoto } from './agencyPodPhotosApi'

const AGENCY = '11111111-1111-4111-8111-111111111111'
const CONSIGNMENT = '22222222-2222-4222-8222-222222222222'

describe('listPodPhotos', () => {
    beforeEach(() => {
        h.rpc.mockReset()
    })

    it('calls the list RPC and maps the photo metadata with the agency id', async () => {
        h.rpc.mockResolvedValue({
            data: {
                ok: true,
                agency_id: AGENCY,
                max_photos: 3,
                photos: [{ id: 'p-1', storage_path: `${AGENCY}/${CONSIGNMENT}/a.jpg`, content_type: 'image/jpeg', size_bytes: '1234', created_at: '2026-12-04T10:00:00Z' }],
            },
            error: null,
        })
        const r = await listPodPhotos(CONSIGNMENT)
        expect(h.rpc).toHaveBeenCalledWith('agency_consignment_pod_photo_list', { p_consignment_id: CONSIGNMENT })
        expect(r).toEqual({
            ok: true,
            agencyId: AGENCY,
            maxPhotos: 3,
            photos: [{ id: 'p-1', storage_path: `${AGENCY}/${CONSIGNMENT}/a.jpg`, content_type: 'image/jpeg', size_bytes: 1234, created_at: '2026-12-04T10:00:00Z' }],
        })
    })

    it('returns an empty list for an LR with no photos', async () => {
        h.rpc.mockResolvedValue({ data: { ok: true, agency_id: AGENCY, max_photos: 3, photos: [] }, error: null })
        expect(await listPodPhotos(CONSIGNMENT)).toEqual({ ok: true, agencyId: AGENCY, maxPhotos: 3, photos: [] })
    })

    it('maps a viewer refusal to forbidden_scope with a readable message', async () => {
        h.rpc.mockResolvedValue({ data: { ok: false, error: 'forbidden_scope' }, error: null })
        const r = await listPodPhotos(CONSIGNMENT)
        expect(r.ok).toBe(false)
        if (!r.ok) {
            expect(r.error).toBe('forbidden_scope')
            expect(r.message).toMatch(/does not allow/)
        }
    })

    it('maps an unknown refusal code to unknown with a fallback message', async () => {
        h.rpc.mockResolvedValue({ data: { ok: false, error: 'mystery' }, error: null })
        const r = await listPodPhotos(CONSIGNMENT)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toBe('unknown')
    })

    it('throws a user-facing error when the RPC itself fails', async () => {
        h.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
        await expect(listPodPhotos(CONSIGNMENT)).rejects.toThrow(/could not be loaded/)
    })
})

describe('uploadPodPhoto', () => {
    const blob = new Blob(['jpeg'], { type: 'image/jpeg' })

    beforeEach(() => {
        h.rpc.mockReset()
        h.upload.mockReset()
        h.from.mockReset()
        h.from.mockReturnValue({ upload: h.upload, createSignedUrl: h.createSignedUrl })
    })

    it('uploads the prepared JPEG to the agency and LR folder, then registers it', async () => {
        h.upload.mockResolvedValue({ data: { path: 'x' }, error: null })
        h.rpc.mockResolvedValue({ data: { ok: true, photo_id: 'p-9', photo_count: 2 }, error: null })

        const r = await uploadPodPhoto({ consignmentId: CONSIGNMENT, agencyId: AGENCY, blob })

        expect(h.from).toHaveBeenCalledWith('consignment-pod')
        const [path, body, options] = h.upload.mock.calls[0]
        expect(path).toMatch(new RegExp(`^${AGENCY}/${CONSIGNMENT}/[0-9a-f-]{36}\\.jpg$`))
        expect(body).toBe(blob)
        expect(options).toEqual({ contentType: 'image/jpeg', upsert: false })

        expect(h.rpc).toHaveBeenCalledWith('agency_consignment_pod_photo_register', {
            p_consignment_id: CONSIGNMENT,
            p_storage_path: path,
            p_content_type: 'image/jpeg',
            p_size_bytes: blob.size,
        })
        expect(r).toEqual({ ok: true, photoId: 'p-9', photoCount: 2 })
    })

    it('does not register when the upload fails, and reports a readable upload error', async () => {
        h.upload.mockResolvedValue({ data: null, error: { message: 'network' } })
        const r = await uploadPodPhoto({ consignmentId: CONSIGNMENT, agencyId: AGENCY, blob })
        expect(h.rpc).not.toHaveBeenCalled()
        expect(r).toEqual({ ok: false, error: 'upload_failed', message: expect.stringMatching(/could not be uploaded/) })
    })

    it('maps a register refusal (the third photo already there) to too_many_photos', async () => {
        h.upload.mockResolvedValue({ data: { path: 'x' }, error: null })
        h.rpc.mockResolvedValue({ data: { ok: false, error: 'too_many_photos', photo_count: 3 }, error: null })
        const r = await uploadPodPhoto({ consignmentId: CONSIGNMENT, agencyId: AGENCY, blob })
        expect(r.ok).toBe(false)
        if (!r.ok) {
            expect(r.error).toBe('too_many_photos')
            expect(r.message).toMatch(/3 delivery photos/)
        }
    })
})

describe('signedPodPhotoUrl', () => {
    beforeEach(() => {
        h.createSignedUrl.mockReset()
        h.from.mockReset()
        h.from.mockReturnValue({ upload: h.upload, createSignedUrl: h.createSignedUrl })
    })

    it('mints a five-minute signed URL for the object path', async () => {
        h.createSignedUrl.mockResolvedValue({ data: { signedUrl: 'https://signed.example/x' }, error: null })
        const r = await signedPodPhotoUrl(`${AGENCY}/${CONSIGNMENT}/a.jpg`)
        expect(h.from).toHaveBeenCalledWith('consignment-pod')
        expect(h.createSignedUrl).toHaveBeenCalledWith(`${AGENCY}/${CONSIGNMENT}/a.jpg`, 300)
        expect(r).toEqual({ ok: true, url: 'https://signed.example/x' })
    })

    it('reports a failure instead of throwing when signing is refused', async () => {
        h.createSignedUrl.mockResolvedValue({ data: null, error: { message: 'denied' } })
        expect(await signedPodPhotoUrl('p')).toEqual({ ok: false, message: 'This photo cannot be shown right now.' })
    })
})
