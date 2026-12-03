import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_TRUCK_CATALOG,
  catalogEntry,
  catalogEntryFromRow,
  catalogLabel,
  catalogPayloadKg,
  formatPayload,
  getTruckCatalog,
  loadTruckCatalog,
  resetTruckCatalog,
  setTruckCatalog,
} from './truckCatalog'
import { vehicleTypeLabel } from './vehicleLabels'

const here = dirname(fileURLToPath(import.meta.url))
const migrations = resolve(here, '../../../supabase/migrations')

afterEach(() => resetTruckCatalog())

describe('built-in truck catalog matches the database seed', () => {
  it('has the same rows, in metres and kg, as the production_setup seed', () => {
    const sql = readFileSync(resolve(migrations, '20260212000000_production_setup.sql'), 'utf8')
    const block = sql.slice(sql.indexOf('INSERT INTO public.trucks'), sql.indexOf('ON CONFLICT', sql.indexOf('INSERT INTO public.trucks')))
    const rows = [...block.matchAll(/\('([^']+)',\s*'([^']+)',\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),/g)]
    expect(rows.length).toBe(BUILTIN_TRUCK_CATALOG.length)
    for (const [, name, nameHi, l, w, h, cap, cost] of rows) {
      const entry = BUILTIN_TRUCK_CATALOG.find((e) => e.name === name)
      expect(entry, name).toBeDefined()
      expect(entry).toMatchObject({
        nameHi,
        lengthM: Number(l),
        widthM: Number(w),
        heightM: Number(h),
        payloadKg: Number(cap),
        costPerKm: Number(cost),
      })
    }
  })

  it('uses the codes the fleet foundation migration gives each seeded name', () => {
    const sql = readFileSync(resolve(migrations, '20261008000000_agency_fleet_foundation.sql'), 'utf8')
    for (const entry of BUILTIN_TRUCK_CATALOG) {
      expect(sql, entry.code).toContain(`'${entry.code}'`)
    }
  })

  it('keeps every body dimension in metres (no body is longer than 15 m)', () => {
    for (const e of BUILTIN_TRUCK_CATALOG) {
      expect(e.lengthM, e.code).toBeLessThan(15)
      expect(e.widthM, e.code).toBeLessThan(3)
      expect(e.heightM, e.code).toBeLessThan(3)
    }
  })
})

describe('labels and payload', () => {
  it('formats payload in kg under a tonne and in tonnes above', () => {
    expect(formatPayload(750)).toBe('750 kg')
    expect(formatPayload(2500)).toBe('2.5T')
    expect(formatPayload(15000)).toBe('15T')
    expect(formatPayload(0)).toBe('payload not set')
  })

  it('labels each code from the catalog and never shows a raw code', () => {
    expect(vehicleTypeLabel('tata_ace')).toBe('Tata Ace (750 kg)')
    expect(vehicleTypeLabel('eicher_14ft')).toBe('Eicher 14ft (4T)')
    expect(vehicleTypeLabel('volvo_40ft')).toBe('Volvo 40ft Container (25T)')
    expect(vehicleTypeLabel('mystery_9ft')).toBe('Other truck type')
    expect(catalogPayloadKg('tata_407')).toBe(2500)
    expect(catalogPayloadKg('mystery_9ft')).toBeNull()
  })
})

describe('cloud rows', () => {
  it('accepts NUMERIC values sent as strings and drops invalid rows', () => {
    expect(catalogEntryFromRow({ code: 'x', name: 'X', length: '2.20', width: '1.5', height: '1.2', capacity: '750.00', cost_per_km: '12' }))
      .toMatchObject({ code: 'x', lengthM: 2.2, payloadKg: 750, costPerKm: 12, nameHi: 'X' })
    expect(catalogEntryFromRow({ code: '', name: 'X', length: 1, width: 1, height: 1, capacity: 1 })).toBeNull()
    expect(catalogEntryFromRow({ code: 'y', name: 'Y', length: 0, width: 1, height: 1, capacity: 1 })).toBeNull()
  })

  it('a model added to the cloud table appears in labels and payload without a code change', async () => {
    const newRow = { code: 'mahindra_furio_12', name: 'Mahindra Furio 12', name_hi: 'महिंद्रा फ्यूरियो 12', length: '5.5', width: '2.2', height: '2.1', capacity: '7500', cost_per_km: '31' }
    const seedRows = BUILTIN_TRUCK_CATALOG.map((e) => ({ code: e.code, name: e.name, name_hi: e.nameHi, length: e.lengthM, width: e.widthM, height: e.heightM, capacity: e.payloadKg, cost_per_km: e.costPerKm }))
    await loadTruckCatalog(async () => ({ data: [...seedRows, newRow], error: null }), true)
    expect(vehicleTypeLabel('mahindra_furio_12')).toBe('Mahindra Furio 12 (7.5T)')
    expect(catalogPayloadKg('mahindra_furio_12')).toBe(7500)
    expect(getTruckCatalog().map((e) => e.code)).toContain('mahindra_furio_12')
  })

  it('keeps the built-in list when the read fails or returns nothing', async () => {
    await loadTruckCatalog(async () => ({ data: null, error: { message: 'down' } }), true)
    expect(getTruckCatalog().length).toBe(BUILTIN_TRUCK_CATALOG.length)
    await loadTruckCatalog(async () => { throw new Error('offline') }, true)
    expect(catalogEntry('tata_ace')).not.toBeNull()
    setTruckCatalog([])
    expect(getTruckCatalog().length).toBe(BUILTIN_TRUCK_CATALOG.length)
  })

  it('sorts small to large so pickers read in order', () => {
    const payloads = getTruckCatalog().map((e) => e.payloadKg)
    expect(payloads).toEqual([...payloads].sort((a, b) => a - b))
    expect(catalogLabel(getTruckCatalog()[0])).toBe('Tata Ace (750 kg)')
  })
})

describe('pages that show truck labels load the catalog', () => {
    // Review finding on PR 73: a page that only reads labels or payloads never started the cloud load,
    // so a cloud-added truck read "Other truck type" there. Every such page must subscribe.
    it('every page that uses vehicleTypeLabel or truck scoring calls useTruckCatalog or useVehicleTypes', () => {
        const dir = resolve(here, '../pages')
        const offenders = readdirSync(dir)
            .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
            .filter((f) => {
                const text = readFileSync(resolve(dir, f), 'utf8')
                const usesCatalog = /vehicleTypeLabel\(|catalogPayloadKg|truckSelection\//.test(text)
                const subscribes = /useTruckCatalog\(\)|useVehicleTypes\(\)/.test(text)
                return usesCatalog && !subscribes
            })
        expect(offenders).toEqual([])
    })
})
