/**
 * Generate PLATFORM_SECRETS for the hosted demo: the OPAQUE server setup and the Share C escrow key
 * pair. Paste the printed value into Render's environment settings and keep a copy somewhere safe;
 * it never goes in the repo. Changing it later breaks every existing login and Share C.
 *
 *   npm run demo:secrets
 */
import { ready } from '@vault/crypto-sdk'
import * as opaque from '@serenity-kit/opaque'
import { encodeSecrets, generateSecrets } from '../context.ts'

await Promise.all([ready(), opaque.ready])
console.log(encodeSecrets(generateSecrets()))
