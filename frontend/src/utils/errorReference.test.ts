import { describe, expect, it } from 'vitest'
import { errorReference } from './errorReference'

describe('errorReference', () => {
  it('names the error, its message and the path', () => {
    expect(errorReference(new TypeError('x is undefined'), '/agency/dashboard'))
      .toBe('TypeError: x is undefined @ /agency/dashboard')
  })

  it('collapses whitespace and caps the message at 140 characters', () => {
    const ref = errorReference(new Error(`a\n\n${'b'.repeat(300)}`))
    expect(ref.startsWith('Error: a b')).toBe(true)
    expect(ref.length).toBe('Error: '.length + 140)
  })

  it('handles non-Error values without throwing', () => {
    expect(errorReference('boom')).toBe('Error: boom')
    expect(errorReference(undefined, '/x')).toBe('Error @ /x')
  })
})
