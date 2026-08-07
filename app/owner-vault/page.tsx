'use client'

import { Suspense, useState, useEffect } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import Header from '../../components/Header'

export interface DigitalAsset {
  id: string
  asset_name: string
  asset_type: string
  created_at: string
}

const assetTypeLabels: Record<string, string> = {
  cryptocurrency: 'Cryptocurrency Wallet',
  social_media: 'Social Media Account',
  email: 'Email Account',
  cloud_storage: 'Cloud Storage',
  financial: 'Financial Account',
  digital_media: 'Digital Media',
  domain: 'Domain & Hosting',
  subscription: 'Subscription Service',
  other: 'Other Digital Asset',
}

export default function OwnerVaultPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-blue-600"></div>
      </div>
    }>
      <OwnerVaultContent />
    </Suspense>
  )
}

function OwnerVaultContent() {
  const { data: session, status, update } = useSession()
  const router = useRouter()
  const searchParams = useSearchParams()
  const isWelcome = searchParams?.get('welcome') === 'true'
  const lockedFeature = searchParams?.get('locked')

  const [assets, setAssets] = useState<DigitalAsset[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showWelcome, setShowWelcome] = useState(isWelcome)
  const [showLockedAlert, setShowLockedAlert] = useState(!!lockedFeature)
  const [confirmingKyc, setConfirmingKyc] = useState(false)

  useEffect(() => {
    if (status === 'loading') return

    if (!session) {
      router.push('/auth/signin')
      return
    }

    loadDashboardData()
  }, [session, status])

  const loadDashboardData = async () => {
    try {
      const res = await fetch('/api/assets')
      if (res.ok) {
        setAssets(await res.json())
      }
      setLoading(false)
    } catch (err) {
      setError('Failed to load dashboard data')
      setLoading(false)
    }
  }

  const handleConfirmKyc = async () => {
    setConfirmingKyc(true)
    try {
      const res = await fetch('/api/kyc/confirm', { method: 'POST' })
      if (res.ok) {
        await update()
      }
    } finally {
      setConfirmingKyc(false)
    }
  }

  if (status === 'loading' || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600">Loading your vault...</p>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-red-700 mb-2">Error Loading Dashboard</h2>
          <p className="text-gray-600 mb-4">{error}</p>
          <button
            className="px-6 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700"
            onClick={() => { setError(''); setLoading(true); loadDashboardData() }}
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  const mfaDone = !!session?.user.is_mfa_setup
  const kycDone = !!session?.user.is_kyc_verified
  const setupComplete = mfaDone && kycDone

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />

      {/* Welcome Banner for New Users */}
      {showWelcome && (
        <div className="bg-green-50 border-l-4 border-green-400 p-4">
          <div className="container mx-auto px-4">
            <div className="flex items-center justify-between">
              <div className="ml-3">
                <h3 className="text-sm font-medium text-green-800">
                  Welcome to Your Digital Legacy Vault!
                </h3>
                <p className="mt-1 text-sm text-green-700">
                  Your account has been created successfully. Complete MFA and identity verification below to start registering assets.
                </p>
              </div>
              <button
                type="button"
                className="text-green-400 hover:text-green-500"
                onClick={() => setShowWelcome(false)}
              >
                <span className="sr-only">Dismiss</span>
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Locked Feature Alert */}
      {showLockedAlert && lockedFeature && (
        <div className="bg-red-50 border-l-4 border-red-400 p-4">
          <div className="container mx-auto px-4">
            <div className="flex items-center justify-between">
              <div className="ml-3">
                <h3 className="text-sm font-medium text-red-800">Asset Management Locked</h3>
                <p className="mt-1 text-sm text-red-700">
                  Complete MFA setup and identity verification below to unlock asset management.
                </p>
              </div>
              <button
                type="button"
                className="text-red-400 hover:text-red-500"
                onClick={() => setShowLockedAlert(false)}
              >
                <span className="sr-only">Dismiss</span>
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hero Section */}
      <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white py-12">
        <div className="container mx-auto px-4 text-center">
          <h1 className="text-4xl font-bold mb-4">Your Digital Legacy, Secured</h1>
          <p className="text-xl text-blue-100">
            Register your digital assets and the instructions to access them — encrypted with a key only you hold.
          </p>
        </div>
      </div>

      {/* Main Dashboard */}
      <div className="container mx-auto px-4 py-8">
        <div className="grid lg:grid-cols-2 gap-8">

          {/* Left Column */}
          <div className="space-y-8">

            {/* Account Setup */}
            {!setupComplete && (
              <div className="bg-white rounded-lg shadow-sm p-6">
                <h2 className="text-xl font-semibold text-gray-900 mb-1">Complete Your Account Setup</h2>
                <p className="text-gray-600 mb-6">These two steps unlock asset registration.</p>

                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 rounded-lg border border-gray-200">
                    <div className="flex items-center">
                      <div className="flex-shrink-0 mr-4">
                        {mfaDone ? (
                          <svg className="w-6 h-6 text-green-500" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                          </svg>
                        ) : (
                          <div className="w-6 h-6 border-2 border-gray-300 rounded-full flex items-center justify-center">
                            <span className="text-xs text-gray-500">1</span>
                          </div>
                        )}
                      </div>
                      <div>
                        <h3 className="text-sm font-medium text-gray-900">Multi-Factor Authentication</h3>
                        <p className="text-sm text-gray-500">Secure your account with an authenticator app</p>
                      </div>
                    </div>
                    {!mfaDone && (
                      <Link href="/auth/setup-mfa" className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium whitespace-nowrap">
                        Set Up MFA
                      </Link>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-4 rounded-lg border border-gray-200">
                    <div className="flex items-center">
                      <div className="flex-shrink-0 mr-4">
                        {kycDone ? (
                          <svg className="w-6 h-6 text-green-500" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                          </svg>
                        ) : (
                          <div className="w-6 h-6 border-2 border-gray-300 rounded-full flex items-center justify-center">
                            <span className="text-xs text-gray-500">2</span>
                          </div>
                        )}
                      </div>
                      <div>
                        <h3 className="text-sm font-medium text-gray-900">Identity Verification</h3>
                        <p className="text-sm text-gray-500">Simulated for this MVP — no documents required</p>
                      </div>
                    </div>
                    {!kycDone && (
                      <button
                        onClick={handleConfirmKyc}
                        disabled={confirmingKyc}
                        className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium disabled:opacity-50 whitespace-nowrap"
                      >
                        {confirmingKyc ? 'Confirming...' : 'Confirm My Identity'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Account Dashboard */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 mb-4">Account Status</h2>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-gray-700">Multi-Factor Auth</span>
                  <span className={`px-3 py-1 rounded-full text-sm font-medium ${mfaDone ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'}`}>
                    {mfaDone ? '✓ Active' : 'Pending'}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-gray-700">Identity Verification</span>
                  <span className={`px-3 py-1 rounded-full text-sm font-medium ${kycDone ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'}`}>
                    {kycDone ? '✓ Verified' : 'Pending'}
                  </span>
                </div>
              </div>
            </div>

            {/* Registered Assets */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-xl font-semibold text-gray-900">Registered Assets</h2>
                  <p className="text-gray-600">Manage your digital legacy instructions</p>
                </div>
                {setupComplete && (
                  <Link
                    href="/add-asset"
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium whitespace-nowrap"
                  >
                    Add Asset
                  </Link>
                )}
              </div>

              {assets.length === 0 ? (
                <div className="text-center py-8 text-gray-500">
                  <svg className="w-16 h-16 mx-auto mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  <p>No assets registered yet</p>
                  <p className="text-sm">
                    {setupComplete ? 'Click "Add Asset" to secure your first digital asset' : 'Complete account setup above to get started'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {assets.slice(0, 5).map((asset) => (
                    <Link
                      key={asset.id}
                      href="/my-assets"
                      className="flex items-center justify-between p-3 border border-gray-200 rounded-lg hover:bg-gray-50"
                    >
                      <div>
                        <p className="font-medium text-gray-900">{asset.asset_name}</p>
                        <p className="text-sm text-gray-500">{assetTypeLabels[asset.asset_type] || asset.asset_type}</p>
                      </div>
                      <span className="text-gray-400">→</span>
                    </Link>
                  ))}
                  <Link href="/my-assets" className="block text-center text-blue-600 hover:text-blue-700 text-sm font-medium pt-2">
                    View all {assets.length} asset{assets.length === 1 ? '' : 's'}
                  </Link>
                </div>
              )}
            </div>
          </div>

          {/* Right Column */}
          <div className="space-y-8">

            {/* Why This Is Encrypted */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 mb-4">Why This Is Encrypted</h2>
              <p className="text-gray-600 mb-4">
                Every asset's instructions are encrypted on your device with a personal key before they're ever sent to our servers.
                Only you hold that key — we never see your unencrypted instructions, and no one else can decrypt them.
              </p>
              <div className="flex items-center space-x-3">
                <div className="w-6 h-6 bg-green-500 rounded-full flex items-center justify-center">
                  <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/>
                  </svg>
                </div>
                <span className="text-gray-700 font-medium">{assets.length} asset{assets.length === 1 ? '' : 's'} encrypted</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <footer className="bg-gray-900 text-white py-8 mt-16">
        <div className="container mx-auto px-4 text-center">
          <p className="text-gray-400">
            Securely protect your digital assets with DigitalLegacyVault.
          </p>
          <p className="text-gray-500 text-sm mt-2">
            All instructions are encrypted with your own personal key.
          </p>
        </div>
      </footer>
    </div>
  )
}
