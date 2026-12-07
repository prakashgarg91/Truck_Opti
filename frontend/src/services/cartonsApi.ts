// Carton types (BOOK-13). With a cloud backend, a signed-in user's carton types are saved in the
// cloud `cartons` table (their own rows plus the built-in reference rows, see migration
// 20261212010000_cartons_owner_rows.sql). The device-only store is used when the app runs
// without a cloud backend, and for a session signed in on this device only (authMode 'local',
// /local-start), which has no cloud account. The choice is made on every call, so it follows
// the session as it changes.
import { isSupabaseConfigured } from '../lib/supabase'
import { useAuthStore } from '../stores/authStore'
import { cartonsSupabaseApi } from './supabaseApi'
import { cartonsLocalApi } from './localApi'

/** True when carton types are read from and saved to the cloud for the current session. */
export function usesCloudCartons(): boolean {
  return isSupabaseConfigured && useAuthStore.getState().authMode !== 'local'
}

const backend = () => (usesCloudCartons() ? cartonsSupabaseApi : cartonsLocalApi)

type Api = typeof cartonsSupabaseApi

export const cartonsApi: Api = {
  getAll: () => backend().getAll(),
  getById: (id) => backend().getById(id),
  create: (carton) => backend().create(carton),
  update: (id, carton) => backend().update(id, carton),
  delete: (id) => backend().delete(id),
}
