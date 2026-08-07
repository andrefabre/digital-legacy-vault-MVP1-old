"use client"

import { useState, useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from 'next/link';
import Header from '../../components/Header';
import { VaultEncryption, KeyManager, AssetPayload } from '../../lib/encryption';

const assetTypes = [
  { value: "cryptocurrency", label: "Cryptocurrency Wallet" },
  { value: "social_media", label: "Social Media Account" },
  { value: "email", label: "Email Account" },
  { value: "cloud_storage", label: "Cloud Storage" },
  { value: "financial", label: "Financial Account" },
  { value: "digital_media", label: "Digital Media" },
  { value: "domain", label: "Domain & Hosting" },
  { value: "subscription", label: "Subscription Service" },
  { value: "other", label: "Other Digital Asset" },
];

interface DigitalAssetRecord {
  id: string;
  asset_name: string;
  asset_type: string;
  encrypted_instructions: string;
  created_at: string;
}

interface DecryptedAsset extends DigitalAssetRecord {
  decrypted: AssetPayload | null;
}

export default function MyAssetsPage() {

  const { data: session, status } = useSession();
  const router = useRouter();
  const [assets, setAssets] = useState<DecryptedAsset[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showDeleteId, setShowDeleteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (status === "loading") return;
    if (!session) {
      router.push("/auth/signin");
      return;
    }
    const hasCompletedOnboarding = session.user?.is_mfa_setup && session.user?.is_kyc_verified;
    if (!hasCompletedOnboarding) {
      router.push("/owner-vault?locked=assets");
      return;
    }

    async function fetchAssets() {
      setLoading(true);
      try {
        const res = await fetch('/api/assets');
        if (!res.ok) {
          setError('Failed to load assets');
          setLoading(false);
          return;
        }
        const data: DigitalAssetRecord[] = await res.json();
        const key = session!.user.id ? KeyManager.retrieveKey(session!.user.id) : null;

        const decryptedAssets: DecryptedAsset[] = data.map((asset) => {
          if (!key) return { ...asset, decrypted: null };
          try {
            const plaintext = VaultEncryption.decrypt(asset.encrypted_instructions, key);
            return { ...asset, decrypted: JSON.parse(plaintext) as AssetPayload };
          } catch {
            return { ...asset, decrypted: null };
          }
        });
        setAssets(decryptedAssets);
      } catch {
        setError('Failed to load assets');
      }
      setLoading(false);
    }
    fetchAssets();
  }, [session, status, router]);

  const metrics = assetTypes.map((type) => ({
    ...type,
    count: assets.filter((a) => a.asset_type === type.value).length,
  }));

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch('/api/assets', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        setAssets((prev) => prev.filter((a) => a.id !== id));
      }
    } finally {
      setShowDeleteId(null);
    }
  };

  const typeLabel = (value: string) => assetTypes.find((t) => t.value === value)?.label || value;

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
        <Header />

      {/* Breadcrumb */}
      <div className="bg-white border-b border-gray-100">
        <div className="container mx-auto px-4 py-3">
          <nav className="flex items-center space-x-2 text-sm">
            <Link href="/owner-vault" className="text-gray-500 hover:text-gray-700">Dashboard</Link>
            <svg className="w-4 h-4 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
            </svg>
            <span className="text-gray-900 font-medium">My Assets</span>
          </nav>
        </div>
      </div>

      {/* Main Content */}
      <div className="container mx-auto px-4 py-8">
        <div className="grid lg:grid-cols-3 gap-8">
          {/* Left Column - Metrics */}
          <div className="lg:col-span-1">
            <div className="bg-white rounded-lg shadow-sm p-6 sticky top-8">
              <h2 className="text-xl font-semibold text-gray-900 mb-4">Asset Metrics</h2>
              <div className="space-y-4">
                {metrics.map((m) => (
                  <div key={m.value} className="flex items-center justify-between">
                    <span className="text-gray-700">{m.label}</span>
                    <span className="font-bold text-blue-600">{m.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column - Asset Cards */}
          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-6">
              <h1 className="text-2xl font-bold text-gray-900">My Digital Assets</h1>
                <Link href="/add-asset" className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium" aria-label="Add a new digital asset">Add Asset</Link>
            </div>
            {error && (
              <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>
            )}
            {loading ? (
              <div className="text-center py-8 text-gray-500">Loading your assets...</div>
            ) : assets.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                <svg className="w-16 h-16 mx-auto mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <p>No assets registered yet</p>
                <p className="text-sm">Click "Add Asset" to secure your first digital asset</p>
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-6">
                {assets.map((asset) => (
                  <div key={asset.id} className="bg-white rounded-lg shadow p-6 flex flex-col justify-between">
                    <div>
                      <h3 className="text-lg font-semibold text-gray-900 mb-2">{asset.asset_name}</h3>
                      <p className="text-sm text-gray-600 mb-2">Type: <span className="font-medium text-blue-700">{typeLabel(asset.asset_type)}</span></p>
                      {asset.decrypted ? (
                        <>
                          {expandedId === asset.id ? (
                            <div className="text-sm text-gray-600 space-y-2">
                              {asset.decrypted.accountDetails && (
                                <p><span className="font-medium">Account details:</span> {asset.decrypted.accountDetails}</p>
                              )}
                              <p className="whitespace-pre-wrap"><span className="font-medium">Instructions:</span> {asset.decrypted.accessInstructions}</p>
                              <button
                                className="text-blue-600 hover:text-blue-700 text-sm font-medium"
                                onClick={() => setExpandedId(null)}
                              >
                                Hide
                              </button>
                            </div>
                          ) : (
                            <button
                              className="text-blue-600 hover:text-blue-700 text-sm font-medium"
                              onClick={() => setExpandedId(asset.id)}
                            >
                              View instructions
                            </button>
                          )}
                        </>
                      ) : (
                        <p className="text-sm text-red-600">Unable to decrypt on this device — your vault key isn't available in this browser.</p>
                      )}
                    </div>
                    <div className="flex items-center justify-end space-x-2 mt-4">
                        <Link
                          href={`/edit-asset/${asset.id}`}
                          className="px-3 py-1 bg-yellow-100 text-yellow-800 rounded hover:bg-yellow-200 text-sm font-medium"
                          aria-label={`Edit asset ${asset.asset_name}`}
                        >Edit</Link>
                      <button
                        className="px-3 py-1 bg-red-100 text-red-800 rounded hover:bg-red-200 text-sm font-medium"
                        onClick={() => setShowDeleteId(asset.id)}
                        aria-label={`Delete asset ${asset.asset_name}`}>Delete</button>
                    </div>
                    {showDeleteId === asset.id && (
                      <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded">
                        <p className="text-sm text-red-700 mb-2">Are you sure you want to delete this asset?</p>
                        <div className="flex space-x-2">
                          <button className="px-4 py-1 bg-red-600 text-white rounded" onClick={() => handleDelete(asset.id)}>Delete</button>
                          <button className="px-4 py-1 bg-gray-200 text-gray-700 rounded" onClick={() => setShowDeleteId(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Footer */}
      <footer className="bg-gray-900 text-white py-8 mt-16">
        <div className="container mx-auto px-4 text-center">
          <p className="text-gray-400">
            Secure your digital legacy with enterprise-grade encryption
          </p>
          <p className="text-gray-500 text-sm mt-2">
            All asset instructions are encrypted with your own personal key
          </p>
        </div>
      </footer>
    </div>
  );
}
