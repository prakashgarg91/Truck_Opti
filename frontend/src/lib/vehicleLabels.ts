import { BUILTIN_TRUCK_CATALOG, catalogEntry, catalogLabel, useTruckCatalog } from './truckCatalog'

/**
 * Canonical agency truck types: the public.trucks catalog, keyed by `code`
 * (see lib/truckCatalog.ts). Every agency_trucks.vehicle_type and
 * agency_tariff_versions.vehicle_type FK points at that table. Users only ever
 * see the human label; raw codes such as `eicher_14ft` must not reach the UI.
 */
export interface VehicleTypeOption {
  readonly code: string
  readonly label: string
}

/** The built-in options, for code that cannot use a hook. Prefer useVehicleTypes(). */
export const VEHICLE_TYPES: ReadonlyArray<VehicleTypeOption> = [...BUILTIN_TRUCK_CATALOG]
  .sort((a, b) => a.payloadKg - b.payloadKg)
  .map((e) => ({ code: e.code, label: catalogLabel(e) }))

/** Picker options from the live catalog, so a model added in the cloud appears without a release. */
export function useVehicleTypes(): ReadonlyArray<VehicleTypeOption> {
  return useTruckCatalog().map((e) => ({ code: e.code, label: catalogLabel(e) }))
}

/**
 * Human label for a catalog vehicle code. Never returns the raw code: an empty
 * value reads as "not set" and an unknown code reads as "Other truck type".
 */
export function vehicleTypeLabel(code: string | null | undefined): string {
  if (!code) return 'Truck type not set'
  const entry = catalogEntry(code)
  return entry ? catalogLabel(entry) : 'Other truck type'
}
