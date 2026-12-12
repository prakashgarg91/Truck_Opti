// `npm run test:journey:video`: the local journey with every browser context recorded, then turned into
// Clipy local bundles (evidence/journey/clipy/INDEX.md). Same as test:journey otherwise.
process.env.JOURNEY_VIDEO = '1'
await import('./run.mjs')
