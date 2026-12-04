export interface ExportColumn<Row> {
    label: string
    value: (row: Row) => string | number | boolean | null | undefined
}

function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
}

function escapeCsvCell(value: string | number | boolean | null | undefined) {
    const cell = value == null ? '' : String(value)
    return `"${cell.replace(/"/g, '""')}"`
}

function buildExportRows<Row>(rows: Row[], columns: ExportColumn<Row>[]) {
    return rows.map((row) => Object.fromEntries(
        columns.map((column) => [column.label, column.value(row) ?? ''])
    ))
}

export function downloadCsv<Row>(rows: Row[], columns: ExportColumn<Row>[], filename: string) {
    const csvContent = [
        columns.map((column) => escapeCsvCell(column.label)).join(','),
        ...rows.map((row) => columns.map((column) => escapeCsvCell(column.value(row))).join(','))
    ].join('\n')

    downloadBlob(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }), filename)
}

export function downloadJson<Row>(rows: Row[], filename: string) {
    const jsonContent = JSON.stringify(rows, null, 2)
    downloadBlob(new Blob([jsonContent], { type: 'application/json;charset=utf-8;' }), filename)
}

export async function downloadXlsx<Row>(rows: Row[], columns: ExportColumn<Row>[], filename: string, sheetName = 'Export') {
    const XLSX = await import('xlsx-js-style')
    const worksheet = XLSX.utils.json_to_sheet(buildExportRows(rows, columns))

    worksheet['!cols'] = columns.map((column) => ({ wch: Math.max(column.label.length + 4, 16) }))

    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName)
    XLSX.writeFile(workbook, filename)
}
/** Saves a finished CSV document (already escaped) with a UTF-8 BOM so Excel reads ₹ and ³. */
export function downloadCsvText(csv: string, filename: string) {
    downloadBlob(new Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8;' }), filename)
}

/**
 * Saves rows as an .xlsx sheet. Text cells are stored as text, so a value starting with = is
 * never run as a formula.
 */
export async function downloadSheet(
    header: readonly string[],
    rows: readonly (readonly (string | number)[])[],
    filename: string,
    sheetName = 'Sheet1'
) {
    const XLSX = await import('xlsx-js-style')
    const worksheet = XLSX.utils.aoa_to_sheet([[...header], ...rows.map((r) => [...r])])
    worksheet['!cols'] = header.map((label) => ({ wch: Math.max(label.length + 4, 14) }))
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName)
    XLSX.writeFile(workbook, filename)
}

/**
 * Saves several sheets as one .xlsx file, each sheet from rows of cells (null leaves a cell empty). Text cells
 * are stored as text, so a value starting with = is never run as a formula.
 */
export async function downloadWorkbook(
    sheets: readonly { name: string; rows: readonly (readonly (string | number | null)[])[] }[],
    filename: string
) {
    const XLSX = await import('xlsx-js-style')
    const workbook = XLSX.utils.book_new()
    for (const sheet of sheets) {
        const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows.map((r) => [...r]))
        const width = Math.max(0, ...sheet.rows.map((r) => r.length))
        worksheet['!cols'] = Array.from({ length: width }, () => ({ wch: 18 }))
        XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name)
    }
    XLSX.writeFile(workbook, filename)
}
