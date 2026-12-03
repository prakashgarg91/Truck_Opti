const fs = require('fs')
const f = 'E:/scratch/truckopti-journey4/scripts/staging/hosted_journey.browser.mjs'
let s = fs.readFileSync(f, 'utf8')
const rep = (a, b, n = 1) => {
  const c = s.split(a).length - 1
  if (c !== n) throw new Error(`count ${c} != ${n}: ${a.slice(0, 80)}`)
  s = s.split(a).join(b)
}
// 1. page heading by exact accessible name, waits for the right page
rep("async function openTab(ctx, id) {",
"/** Waits for the page's own heading by exact name (the first h1/h2 can belong to the page before this one). */\nasync function pageHeading(ctx, name) {\n  await ctx.page.getByRole('heading', { name, exact: true }).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })\n  return name\n}\n\nasync function openTab(ctx, id) {")
rep("      await heading(ctx, /^Reports$/)\n      await ctx.page.getByRole('tablist'", "      await pageHeading(ctx, 'Reports')\n      await ctx.page.getByRole('tablist'")
rep("        await heading(ctx, /^Reports$/)\n        return `${await clean(ctx)}; ${await noHScroll(ctx)}`", "        await pageHeading(ctx, 'Reports')\n        return `${await clean(ctx)}; ${await noHScroll(ctx)}`")
rep("      await heading(ctx, /Truck availability/)\n", "      await pageHeading(ctx, 'Truck availability')\n", 2)
// 2. wait for the suggest trigger rather than counting it at once
rep("        const trigger = p.getByRole('button', { name: 'Suggest trucks for all', exact: true })\n        if ((await trigger.count()) === 0) throw",
"        const trigger = p.getByRole('button', { name: 'Suggest trucks for all', exact: true })\n        await trigger.first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT }).catch(() => {})\n        if ((await trigger.count()) === 0) throw")
// 3. filter test on a state that has rows on staging: Blocked (one truck, insurance expired)
rep("    await step('n9.02', 'availability: the state filter shows only the chosen state and All brings every row back', ctx, async () => {",
    "    await step('n9.02', 'availability: the state filter shows only the chosen state (Blocked) and All brings every row back', ctx, async () => {")
rep("      await group.getByRole('button', { name: /^Reserved/ }).click({ timeout: STEP_TIMEOUT })\n      const pressed = await group.getByRole('button', { name: /^Reserved/ }).getAttribute('aria-pressed')",
    "      await group.getByRole('button', { name: /^Blocked/ }).click({ timeout: STEP_TIMEOUT })\n      const pressed = await group.getByRole('button', { name: /^Blocked/ }).getAttribute('aria-pressed')")
rep("      if (pressed !== 'true') throw new Error('the Reserved filter is not pressed after the click')\n      if (onlyReserved.length === 0 || wrong.length) throw new Error(`Reserved filter shows ${onlyReserved.length} row(s), ${wrong.length} not reserved`)",
    "      if (pressed !== 'true') throw new Error('the Blocked filter is not pressed after the click')\n      if (onlyReserved.length === 0 || wrong.length) throw new Error(`Blocked filter shows ${onlyReserved.length} row(s), ${wrong.length} not blocked`)")
rep("      const wrong = onlyReserved.filter((r) => r.state !== 'Reserved')", "      const wrong = onlyReserved.filter((r) => r.state !== 'Blocked')")
rep("      return `Reserved: ${onlyReserved.length} row(s) (${onlyReserved.map((r) => r.rc).join(', ')}); All: ${back} row(s)`",
    "      return `Blocked: ${onlyReserved.length} row(s) (${onlyReserved.map((r) => r.rc).join(', ')}); All: ${back} row(s)`")
fs.writeFileSync(f, s)
console.log('patched')
