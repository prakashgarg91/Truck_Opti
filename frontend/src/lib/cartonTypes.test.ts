import { describe, expect, it } from 'vitest'
import { cartonToItemFields, isBuiltInCarton } from './cartonTypes'

describe('cartonTypes (BOOK-13)', () => {
    it('a carton with no owner is a built-in reference carton; local and own cartons are not', () => {
        expect(isBuiltInCarton({ created_by: null })).toBe(true)
        expect(isBuiltInCarton({ created_by: 'user-1' })).toBe(false)
        expect(isBuiltInCarton({})).toBe(false)
    })

    it('fills a packing item from a carton type and keeps the quantity to the user', () => {
        const fields = cartonToItemFields({
            id: 'c1', name: 'Fan carton', length: 60, width: 60, height: 20, weight: 7.5, fragile: true, stackable: false,
        })
        expect(fields).toEqual({ name: 'Fan carton', length: 60, width: 60, height: 20, weight: 7.5, fragile: true, stackable: false })
        expect('quantity' in fields).toBe(false)
    })
})
