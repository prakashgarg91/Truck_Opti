
describe('AgencyTyresPage load failure and table region', () => {
    it('a failed load shows Could not load with Try again, never the permission panel, and retries', async () => {
        h.listTyres.mockRejectedValueOnce(new Error('network down'))
        await mountPage()
        expect(text()).toContain('Could not load tyres')
        expect(text()).not.toContain('Permission denied')
        expect(q('[data-testid="tyres-denied"]')).toBeNull()
        const retry = button(/try again/i)
        expect(retry).toBeDefined()
        await click(retry)
        expect(h.listTyres).toHaveBeenCalledTimes(2)
        expect(text()).not.toContain('Could not load tyres')
    })

    it('the tyre table sits in a width-bounded, keyboard-reachable scroll region so the page does not scroll sideways', async () => {
        await mountPage()
        const table = q('table') as HTMLTableElement
        expect(table).not.toBeNull()
        const region = table.parentElement as HTMLElement
        expect(region.getAttribute('role')).toBe('region')
        expect(region.tabIndex).toBe(0)
        expect(region.classList.contains('overflow-x-auto')).toBe(true)
        expect(region.classList.contains('max-w-full')).toBe(true)
    })
})
