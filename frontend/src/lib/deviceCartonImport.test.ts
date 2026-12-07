import { describe, expect, it, vi } from 'vitest'
import type { Carton } from '../services/supabaseApi'
import {
  cartonsToCopy,
  copyDeviceCartons,
  deviceCartonCopyKey,
  findDeviceCartonsToCopy,
  hasDeviceStore,
  isDeviceCartonCopyDone,
} from './deviceCartonImport'

// BOOK-13 review: cartons saved in the device store before cloud saving are offered once for
// copying to the signed-in user's account.

const carton = (name: string, extra: Partial<Carton> = {}): Carton => ({
  id: `id-${name}`, name, length: 40, width: 30, height: 30, weight: 8, fragile: false, stackable: true, ...extra,
})

function memoryStorage() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m }
}

describe('deviceCartonImport', () => {
  it('offers device cartons the user does not already have in the cloud', () => {
    const device = [carton('Fan carton'), carton('Shoe box'), carton('Small Box')]
    const cloud = [
      carton(' fan CARTON ', { created_by: 'u1' }), // already copied (name match ignores case and spaces)
      carton('Small Box', { created_by: null }), // built-in reference row does not count
    ]
    expect(cartonsToCopy(device, cloud).map((c) => c.name)).toEqual(['Shoe box', 'Small Box'])
  })

  it('leaves out cartons the cloud would refuse and duplicate names', () => {
    const device = [carton('Zero', { weight: 0 }), carton('   '), carton('Box'), carton('box')]
    expect(cartonsToCopy(device, []).map((c) => c.name)).toEqual(['Box'])
  })

  it('finds nothing when the copy is done, there is no device store, or the device has no cartons', async () => {
    const loadDevice = vi.fn().mockResolvedValue([carton('Box')])
    const done = memoryStorage()
    done.setItem(deviceCartonCopyKey('u1'), '1')
    expect(await findDeviceCartonsToCopy({ userId: 'u1', cloud: [], loadDevice, storage: done, hasStore: async () => true })).toEqual([])
    expect(await findDeviceCartonsToCopy({ userId: 'u1', cloud: [], loadDevice, storage: memoryStorage(), hasStore: async () => false })).toEqual([])
    expect(loadDevice).not.toHaveBeenCalled()

    const empty = vi.fn().mockResolvedValue([])
    expect(await findDeviceCartonsToCopy({ userId: 'u1', cloud: [], loadDevice: empty, storage: memoryStorage(), hasStore: async () => true })).toEqual([])
    const broken = vi.fn().mockRejectedValue(new Error('no store'))
    expect(await findDeviceCartonsToCopy({ userId: 'u1', cloud: [], loadDevice: broken, storage: memoryStorage(), hasStore: async () => true })).toEqual([])
  })

  it('finds the device cartons to copy, and marks done when all are already in the cloud', async () => {
    const storage = memoryStorage()
    const loadDevice = vi.fn().mockResolvedValue([carton('Box'), carton('Crate')])
    const found = await findDeviceCartonsToCopy({ userId: 'u1', cloud: [], loadDevice, storage, hasStore: async () => true })
    expect(found.map((c) => c.name)).toEqual(['Box', 'Crate'])
    expect(isDeviceCartonCopyDone('u1', storage)).toBe(false)

    const cloud = [carton('Box', { created_by: 'u1' }), carton('Crate', { created_by: 'u1' })]
    expect(await findDeviceCartonsToCopy({ userId: 'u1', cloud, loadDevice, storage, hasStore: async () => true })).toEqual([])
    expect(isDeviceCartonCopyDone('u1', storage)).toBe(true)
    expect(isDeviceCartonCopyDone('u2', storage)).toBe(false)
  })

  it('copies each carton without its device id, then marks the copy done for that user', async () => {
    const storage = memoryStorage()
    const create = vi.fn().mockResolvedValue({})
    const n = await copyDeviceCartons([carton(' Box ', { fragile: true }), carton('Crate')], create, 'u1', storage)
    expect(n).toBe(2)
    expect(create).toHaveBeenNthCalledWith(1, { name: 'Box', length: 40, width: 30, height: 30, weight: 8, fragile: true, stackable: true })
    expect(create.mock.calls[0][0]).not.toHaveProperty('id')
    expect(isDeviceCartonCopyDone('u1', storage)).toBe(true)
  })

  it('does not mark done when a copy fails', async () => {
    const storage = memoryStorage()
    const create = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('offline'))
    await expect(copyDeviceCartons([carton('Box'), carton('Crate')], create, 'u1', storage)).rejects.toThrow('offline')
    expect(isDeviceCartonCopyDone('u1', storage)).toBe(false)
  })

  it('looks for the device store before loading the database engine', async () => {
    const withStore = { databases: async () => [{ name: '/pglite/truckopti-v1', version: 1 }] }
    const without = { databases: async () => [{ name: 'other', version: 1 }] }
    expect(await hasDeviceStore(withStore)).toBe(true)
    expect(await hasDeviceStore(without)).toBe(false)
    expect(await hasDeviceStore(undefined)).toBe(false)
    expect(await hasDeviceStore({} as Pick<IDBFactory, 'databases'>)).toBe(true)
  })
})
