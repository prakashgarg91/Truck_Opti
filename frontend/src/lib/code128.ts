/**
 * Code 128 (code set B) barcodes, drawn as plain bars so labels need no extra library.
 *
 * Code set B covers printable ASCII (space to ~), which is enough for LR / GR numbers
 * such as "AGY/2026-27/000123". Every scanner that reads Code 128 reads set B.
 */

/** Bar and space widths, in modules, for symbol values 0..106. Each symbol is 11 modules; the stop is 13. */
export const CODE128_PATTERNS: readonly string[] = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]

const START_B = 104
const STOP = 106

/** Quiet zone each side, in modules (the standard asks for at least 10). */
export const QUIET_MODULES = 10

/** True when every character can be written in code set B. */
export function code128Encodable(text: string): boolean {
    if (text.length === 0) return false
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        if (c < 32 || c > 126) return false
    }
    return true
}

/** Symbol values: start B, the data, the check symbol, stop. Null when the text can't be encoded. */
export function code128Values(text: string): number[] | null {
    if (!code128Encodable(text)) return null
    const data = Array.from(text, (ch) => ch.charCodeAt(0) - 32)
    let sum = START_B
    data.forEach((v, i) => {
        sum += v * (i + 1)
    })
    return [START_B, ...data, sum % 103, STOP]
}

/**
 * The barcode as a run of modules, '1' for bar and '0' for space, without quiet zones.
 * Null when the text can't be encoded.
 */
export function code128Modules(text: string): string | null {
    const values = code128Values(text)
    if (!values) return null
    let out = ''
    for (const v of values) {
        const widths = CODE128_PATTERNS[v]
        for (let i = 0; i < widths.length; i++) out += (i % 2 === 0 ? '1' : '0').repeat(Number(widths[i]))
    }
    return out
}

/** Bars as [startModule, widthInModules] pairs, for drawing as filled rectangles. */
export function code128Bars(modules: string): Array<[number, number]> {
    const bars: Array<[number, number]> = []
    let i = 0
    while (i < modules.length) {
        if (modules[i] === '1') {
            const start = i
            while (i < modules.length && modules[i] === '1') i++
            bars.push([start, i - start])
        } else {
            i++
        }
    }
    return bars
}
