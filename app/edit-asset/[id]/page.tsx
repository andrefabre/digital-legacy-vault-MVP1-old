'use client'

import { useState, useEffect } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter, useParams } from 'next/navigation'
import Link from 'next/link'
import Header from '../../../components/Header'
import { VaultEncryption, KeyManager, AssetPayload } from '../../../lib/encryption'

const assetTypes = [
  { value: 'cryptocurrency', label: 'Cryptocurrency Wallet' },
  { value: 'social_media', label: 'Social Media Account' },
  { value: 'email', label: 'Email Account' },
  { value: 'cloud_storage', label: 'Cloud Storage' },
  { value: 'financial', label: 'Financial Account' },
  { value: 'digital_media', label: 'Digital Media' },
  { value: 'domain', label: 'Domain & Hosting' },
  { value: 'subscription', label: 'Subscription Service' },
  { value: 'other', label: 'Other Digital Asset' }
]

export default function EditAssetPage() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const params = useParams<{ id: string }>()
  const assetId = params.id

  const [assetName, setAssetName] = useState('')
  const [assetType, setAssetType] = useState('')
  const [accessInstructions, setAccessInstructions] = useState('')
  const [accountDetails, setAccountDetails] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (status === 'loading') return
    if (!session) {
      router.push('/auth/signin')
      return
    }

    async function loadAsset() {
      try {
        const res = await fetch('/api/assets')
        if (!res.ok) {
          setError('Failed to load asset')
          setLoading(false)
          return
        }
        const assets = await res.json()
        const asset = assets.find((a: any) => a.id === assetId)
        if (!asset) {
          setError('Asset not found')
          setLoading(false)
          return
        }

        const key = session!.user.id ? KeyManager.retrieveKey(session!.user.id) : null
        if (!key) {
          setError("Unable to decrypt on this device — your vault key isn't available in this browser.")
          setLoading(false)
          return
        }

        try {
          const plaintext = VaultEncryption.decrypt(asset.encrypted_instructions, key)
          const payload = JSON.parse(plaintext) as AssetPayload
          setAssetName(asset.asset_name)
          setAssetType(asset.asset_type)
          setAccountDetails(payload.accountDetails)
          setAccessInstructions(payload.accessInstructions)
        } catch {
          setError('Failed to decrypt this asset')
        }
      } catch {
        setError('Failed to load asset')
      }
      setLoading(false)
    }
    loadAsset()
  }, [session, status, router, assetId])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!session?.user?.id) return
    setSaving(true)
    setError('')

    try {
      const key = KeyManager.getOrCreateKey(session.user.id)
      const payload = JSON.stringify({ accountDetails, accessInstructions })
      const encryptedInstructions = VaultEncryption.encrypt(payload, key)

      const res = await fetch('/api/assets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: assetId,
          assetName,
          assetType,
          encryptedInstructions,
        })
      })

      if (res.ok) {
        router.push('/my-assets')
      } else {
        setError('Failed to save changes')
        setSaving(false)
      }
    } catch {
      setError('Failed to save changes')
      setSaving(false)
    }
  }

  if (status === 'loading' || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600">Loading asset...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <div className="bg-white border-b border-gray-100">
        <div className="container mx-auto px-4 py-3">
          <nav className="flex items-center space-x-2 text-sm">
            <Link href="/owner-vault" className="text-gray-500 hover:text-gray-700">Dashboard</Link>
            <svg className="w-4 h-4 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd"/>
            </svg>
            <Link href="/my-assets" className="text-gray-500 hover:text-gray-700">My Assets</Link>
            <svg className="w-4 h-4 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd"/>
            </svg>
            <span className="text-gray-900 font-medium">Edit Asset</span>
          </nav>
        </div>
      </div>
      <div className="container mx-auto px-4 py-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-white rounded-lg shadow-sm p-8">
            <div className="flex items-center justify-between mb-6">
              <h1 className="text-2xl font-bold text-gray-900">Edit Digital Asset</h1>
              <Link href="/my-assets" className="text-gray-500 hover:text-gray-700">
                ← Back to My Assets
              </Link>
            </div>

            {error && (
              <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
                {error}
              </div>
            )}

            {!error.startsWith('Unable to decrypt') && !error.startsWith('Asset not found') && (
              <form onSubmit={handleSubmit} className="space-y-6">
                <div className="grid md:grid-cols-2 gap-6">
                  <div>
                    <label htmlFor="assetName" className="block text-sm font-medium text-gray-700 mb-2">
                      Asset Name *
                    </label>
                    <input
                      id="assetName"
                      type="text"
                      required
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      value={assetName}
                      onChange={(e) => setAssetName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="assetType" className="block text-sm font-medium text-gray-700 mb-2">
                      Asset Type *
                    </label>
                    <select
                      id="assetType"
                      required
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      value={assetType}
                      onChange={(e) => setAssetType(e.target.value)}
                    >
                      {assetTypes.map((type) => (
                        <option key={type.value} value={type.value}>
                          {type.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="accountDetails" className="block text-sm font-medium text-gray-700 mb-2">
                    Account Details
                  </label>
                  <textarea
                    id="accountDetails"
                    rows={3}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
                    value={accountDetails}
                    onChange={(e) => setAccountDetails(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="accessInstructions" className="block text-sm font-medium text-gray-700 mb-2">
                    Access Instructions *
                  </label>
                  <textarea
                    id="accessInstructions"
                    rows={6}
                    required
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
                    value={accessInstructions}
                    onChange={(e) => setAccessInstructions(e.target.value)}
                  />
                </div>
                <div className="flex items-center justify-between pt-4">
                  <Link
                    href="/my-assets"
                    className="px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 font-medium"
                  >
                    Cancel
                  </Link>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-8 py-3 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {saving ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
