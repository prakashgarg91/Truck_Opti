import { useEffect, useRef, useState } from 'react'
import { Package, Plus, Printer, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../../utils/logger'
import { toUserFacingErrorMessage } from '../../utils/userFacingError'
import { agencyConsignmentsApi } from '../../services/agencyConsignmentsApi'
import {
    CARTON_EDIT_STATES,
    checkCartonDrafts,
    downloadLabelsPdf,
    draftFromLine,
    emptyCartonDraft,
    lineText,
    MAX_CARTON_LINES,
    summaryText,
    type CartonDraft,
    type CartonField,
    type CartonsRead,
} from '../../lib/cartons'

// #70: master and child cartons on one LR. The section loads on demand: the lines, their revision
// and the label fields come from one read of this LR, and a save names the revision it started from.
// Cartons can change only before the truck leaves, because their labels are already on the boxes.

const FOCUS_RING =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const FIELD_KEY: Record<CartonField, keyof CartonDraft> = {
    description: 'description',
    carton_count: 'count',
    weight_kg: 'weightKg',
    length_cm: 'lengthCm',
    width_cm: 'widthCm',
    height_cm: 'heightCm',
    size: 'lengthCm',
}

const INPUTS: { key: keyof CartonDraft; label: string; hint?: string; mode?: 'numeric' | 'decimal' }[] = [
    { key: 'count', label: 'Cartons', mode: 'numeric' },
    { key: 'weightKg', label: 'Weight of one carton (kg)', hint: 'optional', mode: 'decimal' },
    { key: 'description', label: 'What is inside', hint: 'optional' },
    { key: 'lengthCm', label: 'Length (cm)', hint: 'optional', mode: 'decimal' },
    { key: 'widthCm', label: 'Width (cm)', hint: 'optional', mode: 'decimal' },
    { key: 'heightCm', label: 'Height (cm)', hint: 'optional', mode: 'decimal' },
]

export interface CartonsPanelProps {
    consignmentId: string
    grNumber: string
}

export default function CartonsPanel({ consignmentId, grNumber }: CartonsPanelProps) {
    const [open, setOpen] = useState(false)
    const [read, setRead] = useState<CartonsRead | null>(null)
    const [loading, setLoading] = useState(false)
    const [editing, setEditing] = useState(false)
    const [drafts, setDrafts] = useState<CartonDraft[]>([])
    const [saving, setSaving] = useState(false)
    const [printing, setPrinting] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [badField, setBadField] = useState<{ index: number; field: CartonField } | null>(null)
    // The revision the open editor was read at; a later read never changes what the save names.
    const [editRevision, setEditRevision] = useState<number | null>(null)
    const loadSeq = useRef(0)

    const idFor = (index: number, key: keyof CartonDraft) => `cartons-${consignmentId}-${index}-${key}`

    useEffect(() => {
        if (editing) document.getElementById(idFor(0, 'count'))?.focus()
        // idFor only depends on consignmentId
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing])

    useEffect(() => {
        if (badField) document.getElementById(idFor(badField.index - 1, FIELD_KEY[badField.field]))?.focus()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [badField])

    const load = async (): Promise<CartonsRead | null> => {
        const seq = ++loadSeq.current
        setLoading(true)
        try {
            const result = await agencyConsignmentsApi.readCartons(consignmentId)
            if (seq !== loadSeq.current) return null
            if (!result.ok) {
                setMessage(result.message)
                return null
            }
            setRead(result.read)
            return result.read
        } catch (e) {
            if (seq !== loadSeq.current) return null
            logger.error('[CartonsPanel] read failed:', e)
            setMessage(toUserFacingErrorMessage(e, 'Failed to load the cartons'))
            return null
        } finally {
            if (seq === loadSeq.current) setLoading(false)
        }
    }

    const toggle = async () => {
        setMessage(null)
        if (open) {
            loadSeq.current++
            setOpen(false)
            setEditing(false)
            setLoading(false)
            return
        }
        setOpen(true)
        await load()
    }

    const startEditing = async () => {
        setMessage(null)
        setBadField(null)
        // Open from a fresh read, so the save names the revision of exactly what is shown.
        const fresh = await load()
        if (!fresh) return
        if (!CARTON_EDIT_STATES.has(fresh.status)) {
            setMessage('Cartons can only change before the truck leaves. Their labels are already on the boxes.')
            return
        }
        setDrafts(fresh.lines.length > 0 ? fresh.lines.map(draftFromLine) : [emptyCartonDraft()])
        setEditRevision(fresh.revision)
        setEditing(true)
    }

    const update = (index: number, key: keyof CartonDraft, value: string) => {
        setDrafts((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
    }

    const handleSave = async () => {
        if (editRevision === null) return
        setMessage(null)
        setBadField(null)
        const checked = checkCartonDrafts(drafts)
        if (!checked.ok) {
            setMessage(checked.message)
            if (checked.field) setBadField({ index: checked.index, field: checked.field })
            return
        }
        setSaving(true)
        try {
            const result = await agencyConsignmentsApi.setCartons({ consignmentId, lines: checked.lines, expectedRevision: editRevision })
            if (result.ok) {
                toast.success(result.lines.length === 0 ? 'Cartons removed' : 'Cartons saved')
                setEditing(false)
                await load()
                return
            }
            setMessage(result.error === 'version_conflict' ? 'Someone else changed these cartons. The latest list is shown; make your change again.' : result.message)
            if (result.field && result.index) setBadField({ index: result.index, field: result.field })
            if (result.error === 'version_conflict' || result.error === 'cartons_locked') {
                setEditing(false)
                await load()
            }
        } catch (e) {
            logger.error('[CartonsPanel] save failed:', e)
            setMessage(toUserFacingErrorMessage(e, 'Failed to save the cartons'))
        } finally {
            setSaving(false)
        }
    }

    const handlePrint = async () => {
        setMessage(null)
        setPrinting(true)
        try {
            // Labels always print from a fresh read, never from what was on screen earlier.
            const fresh = await load()
            if (fresh && fresh.lines.length > 0) await downloadLabelsPdf(fresh)
        } catch (e) {
            logger.error('[CartonsPanel] labels failed:', e)
            setMessage(toUserFacingErrorMessage(e, 'Failed to make the labels'))
        } finally {
            setPrinting(false)
        }
    }

    const headingId = `cartons-heading-${consignmentId}`
    const editable = read !== null && CARTON_EDIT_STATES.has(read.status)

    return (
        <section aria-labelledby={headingId} data-testid={`cartons-${consignmentId}`} className="space-y-2 rounded-xl border border-slate-200 p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <h3 id={headingId} className="flex items-center gap-1 text-sm font-semibold text-slate-900">
                    <Package size={16} aria-hidden="true" /> Cartons and labels
                </h3>
                <button
                    type="button"
                    onClick={toggle}
                    aria-expanded={open}
                    aria-label={`${open ? 'Hide' : 'Show'} cartons for ${grNumber}`}
                    data-testid={`cartons-toggle-${consignmentId}`}
                    className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
                >
                    {open ? 'Hide cartons' : 'Show cartons'}
                </button>
            </div>

            {message && (
                <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</p>
            )}

            {open && loading && !read && <p className="text-sm text-slate-600">Loading cartons…</p>}

            {open && read && !editing && (
                <div className="space-y-2">
                    {read.lines.length === 0 ? (
                        <p className="text-sm text-slate-700">No cartons on this LR yet.</p>
                    ) : (
                        <>
                            <p className="text-sm font-medium text-slate-900" data-testid={`cartons-summary-${consignmentId}`}>{summaryText(read.lines)}</p>
                            <ul className="divide-y divide-slate-100" aria-label={`Cartons on ${grNumber}`}>
                                {read.lines.map((l, i) => (
                                    <li key={i} className="py-2 text-sm text-slate-800">{lineText(l)}</li>
                                ))}
                            </ul>
                        </>
                    )}
                    {!editable && <p className="text-xs text-slate-600">Cartons are locked once the truck leaves.</p>}
                    <div className="flex flex-col gap-2 sm:flex-row">
                        {editable && (
                            <button
                                type="button"
                                onClick={startEditing}
                                disabled={loading}
                                aria-label={`${read.lines.length > 0 ? 'Edit' : 'Add'} cartons for ${grNumber}`}
                                className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                            >
                                {read.lines.length > 0 ? 'Edit cartons' : 'Add cartons'}
                            </button>
                        )}
                        {read.lines.length > 0 && (
                            <button
                                type="button"
                                onClick={handlePrint}
                                disabled={printing}
                                aria-label={`Download carton labels for ${grNumber}`}
                                data-testid={`cartons-labels-${consignmentId}`}
                                className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                            >
                                <Printer size={16} aria-hidden="true" />
                                {printing ? 'Preparing…' : 'Carton labels (PDF)'}
                            </button>
                        )}
                    </div>
                </div>
            )}

            {open && editing && (
                <div className="space-y-3">
                    <p className="text-xs text-slate-600">
                        Enter each kind of box once with how many there are. Labels are numbered 1 of N across all lines.
                    </p>
                    {drafts.length === 0 && <p className="text-sm text-slate-700">No cartons. Saving will clear the list.</p>}
                    {drafts.map((d, i) => (
                        <fieldset key={i} className="space-y-2 rounded-xl border border-slate-200 p-3">
                            <legend className="px-1 text-sm font-semibold text-slate-900">Line {i + 1}</legend>
                            <div className="grid gap-2 sm:grid-cols-3">
                                {INPUTS.map(({ key, label, hint, mode }) => (
                                    <div key={key}>
                                        <label htmlFor={idFor(i, key)} className="block text-xs font-medium text-slate-700">
                                            {label} {hint && <span className="font-normal">({hint})</span>}
                                        </label>
                                        <input
                                            id={idFor(i, key)}
                                            value={d[key]}
                                            inputMode={mode}
                                            maxLength={key === 'description' ? 80 : 12}
                                            autoComplete="off"
                                            aria-invalid={badField?.index === i + 1 && FIELD_KEY[badField.field] === key}
                                            onChange={(e) => update(i, key, e.target.value)}
                                            className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                                        />
                                    </div>
                                ))}
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setDrafts((rows) => rows.filter((_, k) => k !== i))
                                    setBadField(null)
                                }}
                                disabled={saving}
                                aria-label={`Remove carton line ${i + 1}`}
                                className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                            >
                                <Trash2 size={16} aria-hidden="true" /> Remove
                            </button>
                        </fieldset>
                    ))}
                    <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                            type="button"
                            onClick={() => setDrafts((rows) => [...rows, emptyCartonDraft()])}
                            disabled={saving || drafts.length >= MAX_CARTON_LINES}
                            className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                        >
                            <Plus size={16} aria-hidden="true" /> Add line
                        </button>
                        <button
                            type="button"
                            onClick={handleSave}
                            disabled={saving}
                            className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
                        >
                            {saving ? 'Saving…' : 'Save cartons'}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setEditing(false)
                                setMessage(null)
                                setBadField(null)
                            }}
                            disabled={saving}
                            className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}
        </section>
    )
}
