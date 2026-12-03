const { editFile } = require('./lib.cjs')
editFile(process.argv[2], [
[`const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
`, `const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
// Shown for any read failure that is not a real refusal, so a network or server error never reads as a role problem.
const LOAD_FAILED = 'Could not load fuel logs. Check your connection and try again.'
`],
[`      const message = toUserFacingErrorMessage(err, 'Failed to load fuel logs')
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(message)`,
`      const message = toUserFacingErrorMessage(err, LOAD_FAILED)
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(LOAD_FAILED)`],
[`          <button type="button" onClick={() => { setLoading(true); load() }} className={\`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold \${FOCUS_RING}\`}>
            Retry
          </button>`,
`          <button type="button" onClick={() => { setLoading(true); load() }} className={\`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold \${FOCUS_RING}\`}>
            Try again
          </button>`],
[`        setForm(EMPTY_FORM)
        setIdemKey(newKey())`,
`        // Keep the truck: a fleet usually logs several fills for one vehicle in a row. Other fields reset.
        setForm({ ...EMPTY_FORM, truckId: form.truckId })
        setIdemKey(newKey())`],
[`          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <caption className="sr-only">Fuel fills, most recent first</caption>`,
`          <div role="region" tabIndex={0} aria-labelledby="fuel-history-heading" className="w-full max-w-full overflow-x-auto">
            <table className="min-w-full whitespace-nowrap text-left text-sm">
              <caption className="sr-only">Fuel fills, most recent first</caption>`],
])
