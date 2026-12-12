import { useState } from 'react'
import type { KeyboardEvent } from 'react'
import {
  AXLE_LAYOUTS,
  AXLE_LAYOUT_LABEL,
  guessLayout,
  isKnownPositionCode,
  labelForCode,
  layoutHasCode,
  positionsFor,
  type AxleLayoutId,
} from '../lib/tyrePositions'

// Issue #134: pick a tyre position on a top-down truck diagram instead of typing it. First drafted in
// Lovable, then adapted to this app's styles. Positions already holding another tyre on the same truck
// are shown but cannot be picked; the database still refuses a taken position. "Other position" keeps
// the free-text box for anything the diagram does not cover, and older typed values open there.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']

export interface TyrePositionPickerProps {
  /** Id for the focus target: the diagram group, or the text box in "Other position" mode. */
  id: string
  /** Id of the visible label element that names this field. */
  labelId: string
  value: string
  onChange: (code: string) => void
  /** Position code to the serial of the tyre already fitted there. */
  occupied: Record<string, string>
  invalid?: boolean
  describedBy?: string
  disabled?: boolean
}

export default function TyrePositionPicker({
  id,
  labelId,
  value,
  onChange,
  occupied,
  invalid,
  describedBy,
  disabled,
}: TyrePositionPickerProps) {
  const [layout, setLayout] = useState<AxleLayoutId>(() => guessLayout([...Object.keys(occupied), value]) ?? '6W')
  const [manual, setManual] = useState(false)
  const typed = manual || (value.trim() !== '' && !isKnownPositionCode(value))
  const positions = positionsFor(layout)
  const axles = [...new Set(positions.map((p) => p.axle))]
  const free = positions.filter((p) => occupied[p.code] === undefined)
  const tabStop = free.find((p) => p.code === value)?.code ?? free[0]?.code

  const move = (event: KeyboardEvent<HTMLButtonElement>, code: string) => {
    if (!KEYS.includes(event.key)) return
    event.preventDefault()
    if (free.length === 0) return
    const index = free.findIndex((p) => p.code === code)
    const back = event.key === 'ArrowLeft' || event.key === 'ArrowUp'
    const nextIndex =
      event.key === 'Home' ? 0 : event.key === 'End' ? free.length - 1 : (index + (back ? -1 : 1) + free.length) % free.length
    const next = free[nextIndex]
    if (!next) return
    onChange(next.code)
    event.currentTarget.closest('[role="radiogroup"]')?.querySelector<HTMLButtonElement>(`[data-code="${next.code}"]`)?.focus()
  }

  return (
    <div className="mt-1 space-y-3" data-testid="tyre-position-picker">
      <div role="group" aria-label="Axle layout" className="flex gap-1 rounded-xl bg-slate-100 p-1">
        {AXLE_LAYOUTS.map((option) => (
          <button
            key={option}
            type="button"
            disabled={disabled}
            aria-pressed={layout === option}
            onClick={() => {
              setLayout(option)
              // A wheel that the new layout does not have must not stay selected out of sight.
              if (isKnownPositionCode(value) && !layoutHasCode(option, value)) onChange('')
            }}
            className={`min-h-[44px] min-w-0 flex-1 rounded-lg px-1 text-xs font-semibold disabled:opacity-60 ${FOCUS_RING} ${
              layout === option ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            {AXLE_LAYOUT_LABEL[option]}
          </button>
        ))}
      </div>

      {typed ? (
        <input
          id={id}
          aria-labelledby={labelId}
          maxLength={20}
          disabled={disabled}
          value={value}
          placeholder="Type the position"
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          className={`w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-900 disabled:opacity-60 ${FOCUS_RING}`}
        />
      ) : (
        <div
          id={id}
          tabIndex={-1}
          role="radiogroup"
          aria-labelledby={labelId}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          className={`mx-auto max-w-[20rem] space-y-3 rounded-xl ${FOCUS_RING}`}
        >
          <div
            aria-hidden="true"
            className="mx-auto flex h-12 w-32 items-center justify-center rounded-b-md rounded-t-3xl border-2 border-slate-300 bg-slate-100 text-[11px] font-semibold uppercase tracking-widest text-slate-500"
          >
            Cab / front
          </div>
          {axles.map((axle) => {
            const row = positions.filter((p) => p.axle === axle)
            return (
              <div key={axle} className="space-y-1">
                <div aria-hidden="true" className="text-center text-xs text-slate-500">{axle}</div>
                <div className={`relative grid items-center gap-2 ${axle === 'Spare' ? 'grid-cols-1 justify-items-center' : 'grid-cols-[1fr_1fr_24px_1fr_1fr]'}`}>
                  {axle !== 'Spare' && <div aria-hidden="true" className="absolute inset-x-4 top-1/2 h-1 bg-slate-200" />}
                  {row.map((p, index) => {
                    const serial = occupied[p.code]
                    const taken = serial !== undefined
                    const selected = value === p.code
                    const column = row.length === 2 ? (index === 0 ? 'col-start-1' : 'col-start-5') : index === 2 ? 'col-start-4' : index === 3 ? 'col-start-5' : ''
                    return (
                      <button
                        key={p.code}
                        type="button"
                        role="radio"
                        data-code={p.code}
                        aria-checked={selected}
                        disabled={disabled || taken}
                        aria-label={`${p.label}, ${p.code}${taken ? `, has tyre ${serial}` : ''}`}
                        title={taken ? `${p.label}: tyre ${serial}` : p.label}
                        tabIndex={tabStop === p.code ? 0 : -1}
                        onClick={() => onChange(p.code)}
                        onKeyDown={(e) => move(e, p.code)}
                        className={`relative h-14 w-full min-w-[44px] rounded-lg border-2 font-mono text-xs font-semibold disabled:pointer-events-auto disabled:cursor-not-allowed ${FOCUS_RING} ${column} ${
                          axle === 'Spare' ? 'max-w-[4rem]' : ''
                        } ${
                          selected
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : taken
                              ? 'border-slate-200 bg-slate-100 text-slate-400 line-through'
                              : 'border-slate-300 bg-white text-slate-800 hover:border-indigo-400'
                        }`}
                      >
                        {p.code}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className="text-sm text-slate-700" data-testid="tyre-position-selected">
          {value.trim() ? `Selected: ${labelForCode(value.trim())}` : 'No position selected'}
        </p>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (typed) {
              setManual(false)
              if (value && !isKnownPositionCode(value)) onChange('')
            } else {
              setManual(true)
            }
          }}
          className={`min-h-[44px] rounded-lg px-2 text-sm font-semibold text-indigo-700 underline-offset-2 hover:underline disabled:opacity-60 ${FOCUS_RING}`}
        >
          {typed ? 'Choose from diagram' : 'Other position'}
        </button>
      </div>
    </div>
  )
}
