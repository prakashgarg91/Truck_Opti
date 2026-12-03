
describe('AgencyJobsPage Assign Driver dialog focus and keyboard', () => {
    const dialog = () => q('[role="dialog"][aria-labelledby="assign-driver-title"]') as HTMLElement | null
    const controls = () => Array.from(dialog()!.querySelectorAll<HTMLElement>('button:not([disabled])'))

    async function openAssign(): Promise<HTMLElement> {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_MEENA])
        await mountPage()
        const trigger = buttons(/Assign Driver/)[0] as HTMLElement
        trigger.focus()
        await click(trigger)
        return trigger
    }

    async function keydown(target: HTMLElement, key: string, shiftKey = false) {
        await act(async () => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
        })
    }

    it('is a modal dialog and moves focus inside it when it opens', async () => {
        await openAssign()
        expect(dialog()).not.toBeNull()
        expect(dialog()!.getAttribute('aria-modal')).toBe('true')
        expect(dialog()!.contains(document.activeElement)).toBe(true)
    })

    it('Escape closes the dialog and returns focus to the Assign Driver button', async () => {
        const trigger = await openAssign()
        await keydown(document.activeElement as HTMLElement, 'Escape')
        expect(dialog()).toBeNull()
        expect(document.activeElement).toBe(trigger)
    })

    it('Tab and Shift+Tab stay inside the dialog at both ends', async () => {
        await openAssign()
        const items = controls()
        const first = items[0]
        const last = items[items.length - 1]
        last.focus()
        await keydown(last, 'Tab')
        expect(document.activeElement).toBe(first)
        await keydown(first, 'Tab', true)
        expect(document.activeElement).toBe(last)
        expect(dialog()!.contains(document.activeElement)).toBe(true)
    })
})
