/**
 * Browser WebAuthn calls. The PRF extension output is returned to the caller for local key
 * derivation; client-core strips it from anything sent to the server.
 */
import { passkeyPrfSalt, type WebAuthnResponseJSON } from '@vault/client-core'

const toBuf = (b64u: string): ArrayBuffer => {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64u.length / 4) * 4, '='))
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out.buffer
}

const toB64u = (b: ArrayBuffer | ArrayBufferView): string => {
  const u = b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
  let s = ''
  for (const x of u) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials

interface PrfResults {
  prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } }
}

function prfOutputOf(cred: PublicKeyCredential): Uint8Array | null {
  const first = (cred.getClientExtensionResults() as PrfResults).prf?.results?.first
  return first ? new Uint8Array(first) : null
}

function prfEnabled(cred: PublicKeyCredential): boolean {
  const prf = (cred.getClientExtensionResults() as PrfResults).prf
  return !!(prf?.enabled || prf?.results?.first)
}

/** Extension results as JSON, with the PRF output removed (it stays on the device). */
function extensionJSON(cred: PublicKeyCredential): Record<string, unknown> {
  const ext = cred.getClientExtensionResults() as Record<string, unknown> & PrfResults
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(ext)) if (k !== 'prf') out[k] = v
  if (ext.prf) out.prf = { enabled: !!ext.prf.enabled }
  return out
}

function salt(tenantId: string) {
  const s = passkeyPrfSalt(tenantId)
  return s.buffer.slice(s.byteOffset, s.byteOffset + s.byteLength) as ArrayBuffer
}

/** Create a passkey from the server's registration options, asking for PRF support. */
export async function createPasskey(options: Record<string, any>, tenantId: string): Promise<{ response: WebAuthnResponseJSON; prfOutput: Uint8Array | null }> {
  const publicKey: PublicKeyCredentialCreationOptions = {
    ...options,
    challenge: toBuf(options.challenge),
    user: { ...options.user, id: toBuf(options.user.id) },
    excludeCredentials: (options.excludeCredentials ?? []).map((c: any) => ({ ...c, id: toBuf(c.id) })),
    extensions: { ...(options.extensions ?? {}), prf: { eval: { first: salt(tenantId) } } } as AuthenticationExtensionsClientInputs,
  } as PublicKeyCredentialCreationOptions
  const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null
  if (!cred) throw new Error('Passkey creation was cancelled.')
  const r = cred.response as AuthenticatorAttestationResponse
  let prfOutput = prfOutputOf(cred)
  if (!prfOutput && prfEnabled(cred)) {
    // Some authenticators only evaluate PRF on get(), not create(). Ask once more for this credential.
    prfOutput = await evaluatePrf(options.rp.id, tenantId, cred.id).catch(() => null)
  }
  return {
    prfOutput,
    response: {
      id: cred.id,
      rawId: toB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment,
      response: {
        clientDataJSON: toB64u(r.clientDataJSON),
        attestationObject: toB64u(r.attestationObject),
        transports: r.getTransports?.() ?? [],
      },
      clientExtensionResults: extensionJSON(cred),
    },
  }
}

async function evaluatePrf(rpId: string, tenantId: string, credentialId: string): Promise<Uint8Array | null> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId,
      allowCredentials: [{ type: 'public-key', id: toBuf(credentialId) }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: salt(tenantId) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null
  return cred ? prfOutputOf(cred) : null
}

/** Sign in with a discoverable passkey; also returns the PRF output if the authenticator supports it. */
export async function getPasskey(options: Record<string, any>, tenantId: string): Promise<{ response: WebAuthnResponseJSON; prfOutput: Uint8Array | null }> {
  const publicKey: PublicKeyCredentialRequestOptions = {
    ...options,
    challenge: toBuf(options.challenge),
    allowCredentials: (options.allowCredentials ?? []).map((c: any) => ({ ...c, id: toBuf(c.id) })),
    extensions: { ...(options.extensions ?? {}), prf: { eval: { first: salt(tenantId) } } } as AuthenticationExtensionsClientInputs,
  } as PublicKeyCredentialRequestOptions
  const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null
  if (!cred) throw new Error('Passkey sign-in was cancelled.')
  const r = cred.response as AuthenticatorAssertionResponse
  return {
    prfOutput: prfOutputOf(cred),
    response: {
      id: cred.id,
      rawId: toB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment,
      response: {
        clientDataJSON: toB64u(r.clientDataJSON),
        authenticatorData: toB64u(r.authenticatorData),
        signature: toB64u(r.signature),
        userHandle: r.userHandle ? toB64u(r.userHandle) : undefined,
      },
      clientExtensionResults: extensionJSON(cred),
    },
  }
}

/** Already signed in: tap a passkey that can unlock this vault and return its PRF output. */
export async function prfForUnlock(rpId: string, tenantId: string, credentialIds: string[]): Promise<{ credentialId: string; prfOutput: Uint8Array }> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId,
      allowCredentials: credentialIds.map((id) => ({ type: 'public-key' as const, id: toBuf(id) })),
      userVerification: 'required',
      extensions: { prf: { eval: { first: salt(tenantId) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null
  const prfOutput = cred && prfOutputOf(cred)
  if (!cred || !prfOutput) throw new Error("This passkey can't unlock the vault on this device. Use your password.")
  return { credentialId: cred.id, prfOutput }
}
