// BOOK-13: carton types saved on this device before cloud saving existed. With a cloud backend the
// Carton Types page reads the cloud `cartons` table, so cartons kept only in the device store
// (local PGlite, see lib/localDb.ts) would no longer show. This offers a one-time copy of them to
// the signed-in user's account; once copied it is marked done on this device for that user.
import type { Carton } from '../services/supabaseApi'

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>
type CartonFields = Omit<Carton, 'id' | 'created_at' | 'updated_at'>

/** IndexedDB name used by the device store (PGlite mounts idb://truckopti-v1 as /pglite/truckopti-v1). */
const DEVICE_DB_SUFFIX = 'truckopti-v1'

function defaultStorage(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function deviceCartonCopyKey(userId: string): string {
  return `truckopti.deviceCartonsCopied.${userId}`
}

export function isDeviceCartonCopyDone(userId: string, storage: KeyValueStore | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(deviceCartonCopyKey(userId)) === '1'
  } catch {
    return false
  }
}

export function markDeviceCartonCopyDone(userId: string, storage: KeyValueStore | null = defaultStorage()): void {
  try {
    storage?.setItem(deviceCartonCopyKey(userId), '1')
  } catch {
    // Storage full or blocked: the offer may show again, and already copied names are skipped.
  }
}

/**
 * Whether this browser has a device store at all, so the 3MB database engine is not loaded (or a
 * new empty store created) just to find nothing. When the browser cannot list its databases,
 * assume there may be one.
 */
export async function hasDeviceStore(idb: Pick<IDBFactory, 'databases'> | undefined = globalThis.indexedDB): Promise<boolean> {
  if (!idb) return false
  if (typeof idb.databases !== 'function') return true
  try {
    const dbs = await idb.databases()
    return dbs.some((d) => typeof d.name === 'string' && d.name.endsWith(DEVICE_DB_SUFFIX))
  } catch {
    return true
  }
}

const nameKey = (name: string) => name.trim().toLowerCase()

function isCopyable(c: Carton): boolean {
  const name = c.name?.trim() ?? ''
  return (
    name.length >= 1 && name.length <= 120 &&
    [c.length, c.width, c.height, c.weight].every((n) => Number.isFinite(Number(n)) && Number(n) > 0)
  )
}

/**
 * Device cartons the user does not already have in the cloud (same name, ignoring case and
 * spaces, among their own rows). Built-in reference rows do not count, and rows the cloud would
 * refuse (blank name, zero size or weight) are left out.
 */
export function cartonsToCopy(device: Carton[], cloud: Carton[]): Carton[] {
  const own = new Set(cloud.filter((c) => c.created_by != null).map((c) => nameKey(c.name)))
  const seen = new Set<string>()
  return device.filter((c) => {
    if (!isCopyable(c)) return false
    const key = nameKey(c.name)
    if (own.has(key) || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export interface FindDeviceCartonsOptions {
  userId: string
  cloud: Carton[]
  loadDevice: () => Promise<Carton[]>
  storage?: KeyValueStore | null
  hasStore?: () => Promise<boolean>
}

/** The device cartons to offer, or [] when the copy was done, there is no device store or nothing is left. */
export async function findDeviceCartonsToCopy(opts: FindDeviceCartonsOptions): Promise<Carton[]> {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage
  if (isDeviceCartonCopyDone(opts.userId, storage)) return []
  if (!(await (opts.hasStore ?? hasDeviceStore)())) return []
  let device: Carton[]
  try {
    device = await opts.loadDevice()
  } catch {
    return []
  }
  if (device.length === 0) return []
  const left = cartonsToCopy(device, opts.cloud)
  if (left.length === 0) markDeviceCartonCopyDone(opts.userId, storage)
  return left
}

/**
 * Copies the cartons to the user's account one by one, then marks the copy done on this device.
 * If one fails it stops and throws without marking done; the next offer skips names already copied.
 */
export async function copyDeviceCartons(
  cartons: Carton[],
  create: (fields: CartonFields) => Promise<unknown>,
  userId: string,
  storage: KeyValueStore | null = defaultStorage(),
): Promise<number> {
  for (const c of cartons) {
    await create({
      name: c.name.trim(),
      length: Number(c.length),
      width: Number(c.width),
      height: Number(c.height),
      weight: Number(c.weight),
      fragile: !!c.fragile,
      stackable: c.stackable !== false,
    })
  }
  markDeviceCartonCopyDone(userId, storage)
  return cartons.length
}
