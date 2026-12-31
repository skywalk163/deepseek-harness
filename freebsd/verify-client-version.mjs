// Verify the client bundle embeds the repository version so the General
// Settings "Version and updates" row is not suppressed (process.env fallback).
import { readFileSync } from 'node:fs'

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const bundle = readFileSync(new URL('../packages/client/ui-settings-general/lib/client.js', import.meta.url), 'utf8')

if (bundle.includes('{}.DSH_CLIENT_VERSION')) {
  console.error('client bundle still has empty DSH_CLIENT_VERSION fallback')
  process.exit(1)
}
if (!bundle.includes(JSON.stringify(version))) {
  console.error(`client bundle does not embed version ${version}`)
  process.exit(1)
}
console.log(`client-version OK: ${version}`)
