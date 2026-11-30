import { useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../../utils/logger'
import { AccountingExportError, type AccountingFile, type AccountingFormat } from '../../lib/accounting'

// "Export for accounting": one disclosure button, a panel with the Tally company
// name and the three formats. Escape closes the panel and returns focus to the
// button. The file is built from data already on the page, so nothing is fetched.

const FOCUS_RING = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2'
const TRIGGER = `inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-900 ${FOCUS_RING}`
const FORMAT_BUTTON = `flex min-h-[44px] w-full flex-col items-start rounded-xl border border-slate-300 px-3 py-2 text-left text-sm text-slate-900 hover:bg-slate-50 disabled:opacity-60 ${FOCUS_RING}`

const FORMAT_OPTIONS: { format: AccountingFormat; label: string; hint: string }[] = [
  { format: 'tally', label: 'Tally Prime XML', hint: 'Vouchers to import into Tally (.xml)' },
  { format: 'busy', label: 'Busy CSV', hint: 'Voucher rows for Busy import (.csv)' },
  { format: 'generic', label: 'Generic ledger CSV', hint: 'One row per ledger line (.csv)' },
]

/** Saves a built accounting file through a temporary object URL. */
export function downloadAccountingFile(file: AccountingFile): void {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }))
  const a = document.createElement('a')
  a.href = url
  a.download = file.filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export interface AccountingExportMenuProps {
  testId: string
  /** True while the source data is loading: the button shows a spinner and stays disabled. */
  loading?: boolean
  /** Set when there is nothing to export. The menu is disabled and this text says why. */
  emptyReason: string | null
  /** Builds one file. May throw AccountingExportError; the message is shown to the user. */
  build: (format: AccountingFormat, companyName: string) => AccountingFile
}

export default function AccountingExportMenu({ testId, loading = false, emptyReason, build }: AccountingExportMenuProps) {
  const [open, setOpen] = useState(false)
  const [companyName, setCompanyName] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const companyId = useId()
  const companyHintId = useId()
  const reasonId = useId()

  const disabled = loading || emptyReason !== null
  const reason = loading ? 'Loading the data to export.' : emptyReason
  const tallyBlocked = companyName.trim() === ''

  const runExport = (format: AccountingFormat) => {
    try {
      const file = build(format, companyName)
      downloadAccountingFile(file)
      toast.success(`Downloaded ${file.filename}`)
      setOpen(false)
    } catch (err) {
      logger.error('[AccountingExportMenu] export failed:', err)
      toast.error(err instanceof AccountingExportError ? err.message : 'Could not create the accounting file.')
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
  }

  return (
    <div className="relative" data-testid={testId} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-describedby={reason ? reasonId : undefined}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={TRIGGER}
      >
        {loading ? <RefreshCw size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
        Export for accounting
      </button>
      {reason && (
        <p id={reasonId} className="mt-1 text-xs text-slate-600" data-testid={`${testId}-reason`}>
          {reason}
        </p>
      )}
      {open && !disabled && (
        <div
          id={panelId}
          role="group"
          aria-label="Accounting export formats"
          className="absolute right-0 z-10 mt-2 w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-lg"
        >
          <div>
            <label htmlFor={companyId} className="block text-sm font-medium text-slate-900">
              Tally company name
            </label>
            <input
              id={companyId}
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              autoComplete="off"
              aria-describedby={companyHintId}
              className={INPUT}
            />
            <p id={companyHintId} className="mt-1 text-xs text-slate-600">
              {tallyBlocked
                ? 'Enter the company name to enable the Tally export. It must match the name in Tally exactly.'
                : 'Used only for the Tally export. It must match the name in Tally exactly.'}
            </p>
          </div>
          <div className="grid gap-2">
            {FORMAT_OPTIONS.map((opt) => {
              const blocked = opt.format === 'tally' && tallyBlocked
              return (
                <button
                  key={opt.format}
                  type="button"
                  disabled={blocked}
                  onClick={() => runExport(opt.format)}
                  data-testid={`${testId}-${opt.format}`}
                  className={FORMAT_BUTTON}
                >
                  <span className="font-semibold">{opt.label}</span>
                  <span className="text-xs text-slate-600">{opt.hint}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
