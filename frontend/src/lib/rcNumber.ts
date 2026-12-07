/**
 * Indian vehicle registration (RC) numbers (OPS-16).
 *
 * normaliseRcNumber gives one spelling per vehicle: spaces, hyphens and dots are dropped and letters
 * uppercased, so "DL 01 AB 1234" and "DL01AB1234" are not saved as two trucks.
 *
 * rcNumberProblem checks the normalised value against the formats in use:
 *   - state series: 2-letter state code, 1-2 digit district, 0-3 series letters, 4-digit number
 *     (MH12DE1433, DL3CAB1234, DL011234). No state issues more than 3 series letters
 *     (Delhi's category letter plus 2), so MH12ABCD1234 is refused;
 *   - Bharat series: 2-digit year, BH, 4-digit number, 1-2 letters (22BH1234AB);
 *   - pre-1989 series still on older vehicles: 3 letters, 1-4 digits (DLC1234, MRT1).
 */
const STATE_SERIES = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/
const BHARAT_SERIES = /^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/
const OLD_SERIES = /^[A-Z]{3}[0-9]{1,4}$/

export function normaliseRcNumber(value: string): string {
  return value.replace(/[\s.-]/g, '').toUpperCase()
}

/** A short message when the value is not a usable RC number, or null when it is. */
export function rcNumberProblem(value: string): string | null {
  const rc = normaliseRcNumber(value)
  if (rc === '') return 'RC number is required'
  if (STATE_SERIES.test(rc) || BHARAT_SERIES.test(rc) || OLD_SERIES.test(rc)) return null
  return 'Enter a valid vehicle number, like MH12AB1234'
}
