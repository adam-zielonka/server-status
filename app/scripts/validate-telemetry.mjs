// Node >=24 strips the validator's TypeScript types; no build or private data output.
// Usage: validate-telemetry.mjs <file> [telemetry|history|settings]
import process from 'node:process'
import console from 'node:console'
import { readFileSync } from 'node:fs'
import { validEndpoint } from '../src/lib/validation.ts'

const [file, endpoint = 'telemetry', ...extra] = process.argv.slice(2)
let valid = false
try {
  valid =
    !!file &&
    !extra.length &&
    ['telemetry', 'history', 'settings'].includes(endpoint) &&
    validEndpoint(endpoint, JSON.parse(readFileSync(file, 'utf8')))
} catch {
  // Do not expose filenames, snapshot contents or parser errors.
}
console.log(valid ? 'PASS' : 'FAIL')
process.exitCode = valid ? 0 : 1
