
describe('AgencyFuelPage truck retention and fills table', () => {
    it('keeps the selected truck after a successful save and resets the other fields', async () => {
        h.recordFuelLog.mockResolvedValue({ ok: true, logId: 'l-10', replay: false })
        await mountPage()
        await setValue(q('#fuel-truckId'), 't-2')
        await setValue(q('#fuel-filledOn'), '2026-11-20')
        await setValue(q('#fuel-litres'), '30')
        await setValue(q('#fuel-pricePerLitre'), '101.5')
        await setValue(q('#fuel-totalAmount'), '3045')
        await setValue(q('#fuel-odometerKm'), '2,500')
        await submitForm()
        expect(h.recordFuelLog).toHaveBeenCalledTimes(1)
        expect((q('#fuel-truckId') as HTMLSelectElement).value).toBe('t-2')
        expect((q('#fuel-litres') as HTMLInputElement).value).toBe('')
        expect((q('#fuel-odometerKm') as HTMLInputElement).value).toBe('')
        expect((q('#fuel-filledOn') as HTMLInputElement).value).toBe('')
    })

    it('the recent fills table sits in a keyboard-reachable scroll region with the Total column on one line', async () => {
        await mountPage()
        const table = Array.from((container as HTMLElement).querySelectorAll('table')).find((t) =>
            (t.querySelector('caption')?.textContent ?? '') === 'Fuel fills, most recent first',
        ) as HTMLTableElement
        expect(table).toBeTruthy()
        const region = table.parentElement as HTMLElement
        expect(region.getAttribute('role')).toBe('region')
        expect(region.tabIndex).toBe(0)
        expect(region.classList.contains('overflow-x-auto')).toBe(true)
        expect(region.classList.contains('max-w-full')).toBe(true)
        expect(table.classList.contains('whitespace-nowrap')).toBe(true)
    })
})
