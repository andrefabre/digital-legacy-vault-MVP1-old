/**
 * Wipe the hosted demo database (all tenants, accounts and vaults), for a schema change or a fresh
 * start. Needs DATABASE_URL and an explicit --yes. Then run the seed again.
 *
 *   npm run demo:reset -- --yes   (reads apps/server/.env.demo)
 */
import './demo-env.ts'
import pg from 'pg'
import { ALL_TABLES } from '../db.ts'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('Set DATABASE_URL to the hosted demo database first.')
  process.exit(1)
}
const host = new URL(url).host
if (!process.argv.includes('--yes')) {
  console.error(`This deletes every tenant, account and vault in ${host}. Re-run with --yes to continue.`)
  process.exit(1)
}
const client = new pg.Client({ connectionString: url })
await client.connect()
await client.query(`drop table if exists ${ALL_TABLES.join(', ')} cascade`)
await client.end()
console.log(`Reset the demo database at ${host}. Run the seed next (see docs/hosted-demo.md).`)
