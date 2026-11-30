// CSV building shared by the Busy and generic ledger exports. Pure.
// Text cells starting with = + - @ (or tab/CR) get a single quote, so a
// spreadsheet cannot run them as formulas (OWASP CSV injection).

import { csvCell, paiseToPlain } from '../payrollCsv'

export { csvCell, paiseToPlain }

/** Joins escaped cells into a CRLF document with a header row and a trailing newline. */
export function csvDocument(header: string[], rows: (string | number)[][]): string {
  const lines = [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))]
  return lines.join('\r\n') + '\r\n'
}
