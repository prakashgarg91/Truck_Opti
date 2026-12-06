// Carton types (BOOK-13): small pure helpers shared by the Carton Types page and the Packing item form.
import type { Carton } from '../services/supabaseApi'

/** A built-in reference carton (cloud row with no owner): everyone can read it, nobody can change it. */
export function isBuiltInCarton(carton: { created_by?: string | null }): boolean {
  return carton.created_by === null
}

/** The packing item fields a carton type fills in. Quantity stays the user's choice. */
export function cartonToItemFields(carton: Carton) {
  return {
    name: carton.name,
    length: carton.length,
    width: carton.width,
    height: carton.height,
    weight: carton.weight,
    fragile: carton.fragile,
    stackable: carton.stackable,
  }
}
