const { editFile } = require('./lib.cjs')
editFile(process.argv[2], [
[`        h.listFuelLogs.mockRejectedValueOnce(new UserFacingError('Failed to load fuel logs'))
        await mountPage()
        const alert = q('[role="alert"]')
        expect(alert?.textContent).toContain('Failed to load fuel logs')
        h.listFuelLogs.mockResolvedValueOnce(LOGS)
        await click(button(/retry/i))`,
`        h.listFuelLogs.mockRejectedValueOnce(new UserFacingError('Failed to load fuel logs'))
        await mountPage()
        const alert = q('[role="alert"]')
        expect(alert?.textContent).toContain('Could not load fuel logs')
        expect(text()).not.toContain('Permission denied')
        expect(q('[data-testid="fuel-denied"]')).toBeNull()
        h.listFuelLogs.mockResolvedValueOnce(LOGS)
        await click(button(/try again/i))`],
])
