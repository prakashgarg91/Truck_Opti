import type { TruckType } from './packing'

/**
 * Maps a row of the cloud `public.trucks` catalog to the packer's TruckType.
 * The catalog stores body dimensions in METRES (see base_schema migration) and
 * the packer works in metres, so no unit conversion is applied. Postgres
 * NUMERIC can arrive as a string, so every number is coerced.
 */
export interface CloudTruckRow {
  id: string
  name: string
  length: number | string
  width: number | string
  height: number | string
  capacity: number | string
  cost_per_km: number | string
  available?: number | string | null
}

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

export function mapCloudTruck(row: CloudTruckRow): TruckType {
  return {
    id: row.id,
    name: row.name,
    dimensions: { length: num(row.length), width: num(row.width), height: num(row.height) },
    capacity: num(row.capacity),
    costPerKm: num(row.cost_per_km),
    available: num(row.available ?? 0),
  }
}

export function isUsableTruck(truck: TruckType): boolean {
  const { length, width, height } = truck.dimensions
  return length > 0 && width > 0 && height > 0 && truck.capacity > 0
}
