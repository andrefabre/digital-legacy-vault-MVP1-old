/** Delete the local prototype database (apps/server/.data). */
import { existsSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { dataDir } from './common.ts'

if (basename(dataDir) !== '.data') {
  console.error(`Refusing to delete ${dataDir}: only a directory named .data can be reset.`)
  process.exit(1)
}
if (existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true })
console.log(`Reset local data at ${dataDir}`)
