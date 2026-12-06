// Carton types (BOOK-13). With a cloud backend, a signed-in user's carton types are saved in the
// cloud `cartons` table (their own rows plus the built-in reference rows, see migration
// 20261212010000_cartons_owner_rows.sql). The device-only store is used only when the app runs
// without a cloud backend (local workspace).
import { isSupabaseConfigured } from '../lib/supabase'
import { cartonsSupabaseApi } from './supabaseApi'
import { cartonsLocalApi } from './localApi'

export const cartonsApi = isSupabaseConfigured ? cartonsSupabaseApi : cartonsLocalApi

