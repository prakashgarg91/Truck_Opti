const { editFile } = require('./lib.cjs')
const pairs = [
[`import { useState, useEffect, useCallback, useRef } from 'react'`,
`import { useState, useEffect, useCallback, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'`],
[`  const openAssignModal = async (job: AgencyJob) => {
    setSelectedJob(job)
    setLimitInfo(null)
    setShowAssignModal(true)
    await fetchAvailableDrivers()
  }
`, `  const openAssignModal = async (job: AgencyJob) => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) assignTriggerRef.current = active
    setSelectedJob(job)
    setLimitInfo(null)
    setShowAssignModal(true)
    await fetchAvailableDrivers()
  }

  const closeAssignModal = () => {
    setShowAssignModal(false)
    setSelectedJob(null)
  }

  // Move focus into the Assign Driver dialog on open and back to its trigger on close.
  const wasAssignOpen = useRef(false)
  useEffect(() => {
    if (showAssignModal && !wasAssignOpen.current) assignDialogRef.current?.focus()
    if (!showAssignModal && wasAssignOpen.current) {
      const trigger = assignTriggerRef.current
      if (trigger?.isConnected) trigger.focus()
    }
    wasAssignOpen.current = showAssignModal
  }, [showAssignModal])

  // Escape closes; Tab cycles inside the dialog so focus cannot leak to the page behind it.
  const onAssignDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeAssignModal()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    )
    if (focusable.length === 0) {
      event.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === event.currentTarget)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }
`],
[`  const lastOutsideFocus = useRef<HTMLElement | null>(null)
`, `  const lastOutsideFocus = useRef<HTMLElement | null>(null)
  const assignDialogRef = useRef<HTMLDivElement | null>(null)
  const assignTriggerRef = useRef<HTMLElement | null>(null)
`],
[`          <div role="dialog" aria-modal="true" aria-labelledby="assign-driver-title" className="bg-white dark:bg-slate-800 rounded-t-3xl w-full max-h-[80vh] overflow-hidden">`,
`          <div
            ref={assignDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="assign-driver-title"
            onKeyDown={onAssignDialogKeyDown}
            className="bg-white dark:bg-slate-800 rounded-t-3xl w-full max-h-[80vh] overflow-hidden focus:outline-none"
          >`],
[`                onClick={() => { setShowAssignModal(false); setSelectedJob(null) }}
                className={\`min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-slate-100`,
`                onClick={closeAssignModal}
                className={\`min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-slate-100`],
]
editFile(process.argv[2], pairs)
