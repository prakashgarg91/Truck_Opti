/**
 * TO-139 — single source of truth for the support contact shown to users.
 *
 * Support is EMAIL ONLY (owner decision, docs/FABLE-RULINGS-2026-11-18-C.md §3).
 * No platform support phone number is shown or linked anywhere a visitor,
 * customer, driver or agency user can see. Every surface that offers
 * "contact support" must read the address from here so no screen invents its
 * own address. User-owned phone numbers (driver, agency, customer) are not
 * platform support contacts and are unaffected.
 *
 * The published mailbox can be switched at build time with VITE_SUPPORT_EMAIL
 * (public value, the address shown to customers) — no code change needed at
 * launch. The override is used only when it looks like an email address:
 * exactly one "@", a dot after it, and no spaces. Anything else (unset, empty,
 * malformed) falls back to the default below.
 */
const DEFAULT_SUPPORT_EMAIL = 'prakashgarg91@gmail.com'

function looksLikeEmail(value: string): boolean {
    const at = value.indexOf('@')
    return (
        at > 0 &&
        value.indexOf('@', at + 1) === -1 &&
        !/\s/.test(value) &&
        value.indexOf('.', at + 1) !== -1
    )
}

function resolveSupportEmail(): string {
    const raw = import.meta.env.VITE_SUPPORT_EMAIL
    if (typeof raw !== 'string') {
        return DEFAULT_SUPPORT_EMAIL
    }
    const candidate = raw.trim()
    return looksLikeEmail(candidate) ? candidate : DEFAULT_SUPPORT_EMAIL
}

export const SUPPORT_EMAIL = resolveSupportEmail()

/** In-app support form route (Contact page, authenticated variant). */
export const SUPPORT_PATH = '/support'
