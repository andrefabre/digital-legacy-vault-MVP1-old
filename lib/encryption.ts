import CryptoJS from 'crypto-js'

/**
 * The plaintext shape encrypted into DigitalAsset.encrypted_instructions
 */
export interface AssetPayload {
  accountDetails: string
  accessInstructions: string
}

/**
 * MyDigitalLegacy Vault - Single-Key Encryption
 *
 * Each Owner holds one key that encrypts and decrypts their own asset
 * instructions. The key never leaves the client (see KeyManager below).
 */
export class VaultEncryption {

  /**
   * Generate a new encryption key for an Owner
   */
  static generateKey(): string {
    return CryptoJS.lib.WordArray.random(256 / 8).toString()
  }

  /**
   * Encrypt digital asset instructions with the Owner's key
   */
  static encrypt(instructions: string, key: string): string {
    try {
      const encrypted = CryptoJS.AES.encrypt(instructions, key).toString()
      const keyHash = CryptoJS.SHA256(key).toString()

      return JSON.stringify({
        data: encrypted,
        keyHash,
        version: '1.0',
      })
    } catch (error) {
      throw new Error('Encryption failed')
    }
  }

  /**
   * Decrypt digital asset instructions with the Owner's key
   */
  static decrypt(encryptedInstructions: string, key: string): string {
    try {
      const encryptedData = JSON.parse(encryptedInstructions)

      const keyHash = CryptoJS.SHA256(key).toString()
      if (keyHash !== encryptedData.keyHash) {
        throw new Error('Invalid encryption key')
      }

      const decryptedBytes = CryptoJS.AES.decrypt(encryptedData.data, key)
      const decrypted = decryptedBytes.toString(CryptoJS.enc.Utf8)

      if (!decrypted) {
        throw new Error('Decryption failed - invalid key')
      }

      return decrypted
    } catch (error) {
      throw new Error('Decryption failed: ' + (error instanceof Error ? error.message : String(error)))
    }
  }
}

/**
 * Client-side key storage (MVP simulation).
 * In production, use secure key storage rather than localStorage.
 */
export class KeyManager {

  /**
   * Store the Owner's key in browser localStorage, scoped to their user id
   */
  static storeKey(userId: string, key: string): void {
    if (typeof window !== 'undefined') {
      localStorage.setItem(`dlv_key_${userId}`, key)
    }
  }

  /**
   * Retrieve the Owner's key from browser localStorage
   */
  static retrieveKey(userId: string): string | null {
    if (typeof window !== 'undefined') {
      return localStorage.getItem(`dlv_key_${userId}`)
    }
    return null
  }

  /**
   * Get the Owner's key, generating and storing a new one if none exists yet
   */
  static getOrCreateKey(userId: string): string {
    const existing = this.retrieveKey(userId)
    if (existing) return existing

    const key = VaultEncryption.generateKey()
    this.storeKey(userId, key)
    return key
  }

  /**
   * Clear the Owner's key from browser storage
   */
  static clearKey(userId: string): void {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(`dlv_key_${userId}`)
    }
  }
}
