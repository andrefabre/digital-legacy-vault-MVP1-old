import Link from "next/link";

export default function HowItWorksPage() {
  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* Header Section */}
      <div className="bg-blue-700 text-white py-12">
        <div className="container mx-auto px-4 text-center">
          <h1 className="text-3xl md:text-4xl font-bold mb-4">Secure Your Digital Legacy with Confidence</h1>
          <p className="text-lg mb-6">A personal vault for registering your digital assets and the instructions to access them, protected with encryption only you can unlock.</p>
          <div className="flex justify-center gap-4">
            <Link href="/owner-vault" className="bg-white text-blue-700 px-6 py-2 rounded font-medium hover:bg-blue-50 transition-colors">Get Started Today</Link>
          </div>
        </div>
      </div>

      {/* What is MyDigitalLegacy Vault */}
      <section className="container mx-auto px-4 py-12 text-center">
        <h2 className="text-2xl font-semibold mb-4">What is MyDigitalLegacy Vault?</h2>
        <p className="text-gray-700 mb-8 max-w-2xl mx-auto">
          MyDigitalLegacy Vault is a secure personal vault that lets you register your most sensitive digital assets and the instructions for accessing them, all in one place. Your instructions are encrypted with a personal key only you hold, so no one else can read them.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white rounded-lg shadow p-6">
            <h3 className="font-semibold mb-2">Personal Key Encryption</h3>
            <p className="text-gray-600">Your digital assets are encrypted with a key generated and stored on your own device — never shared, never held by us.</p>
          </div>
          <div className="bg-white rounded-lg shadow p-6">
            <h3 className="font-semibold mb-2">Multi-Factor Authentication</h3>
            <p className="text-gray-600">A real TOTP-based authenticator flow adds a second layer of protection to your account.</p>
          </div>
          <div className="bg-white rounded-lg shadow p-6">
            <h3 className="font-semibold mb-2">Identity Verification</h3>
            <p className="text-gray-600">A lightweight identity confirmation step, simulated for this MVP, before you can start registering assets.</p>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section className="bg-gray-100 py-12">
        <div className="container mx-auto px-4 text-center">
          <h2 className="text-2xl font-semibold mb-4">How It Works</h2>
          <p className="text-gray-700 mb-8 max-w-2xl mx-auto">Getting your digital legacy in order takes just a few steps.</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="font-semibold mb-2">1. Set Up Your Account</h3>
              <ul className="text-gray-600 text-left list-disc list-inside">
                <li>Sign up and secure your account with MFA</li>
                <li>Confirm your identity (simulated for this MVP)</li>
              </ul>
            </div>
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="font-semibold mb-2">2. Register Your Assets</h3>
              <ul className="text-gray-600 text-left list-disc list-inside">
                <li>Add each digital asset with its type and access instructions</li>
                <li>Instructions are encrypted on your device before they're saved</li>
              </ul>
            </div>
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="font-semibold mb-2">3. Manage Your Vault</h3>
              <ul className="text-gray-600 text-left list-disc list-inside">
                <li>View, edit, or remove assets any time</li>
                <li>Only you can decrypt and read your instructions</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* How Our Security System Works */}
      <section className="container mx-auto px-4 py-12">
        <h2 className="text-2xl font-semibold mb-4 text-center">How Our Security System Works</h2>
        <p className="text-gray-700 mb-8 text-center max-w-2xl mx-auto">
          MyDigitalLegacy Vault encrypts your instructions client-side so that only you can ever read them:
        </p>
        <ol className="space-y-6 max-w-2xl mx-auto">
          <li>
            <span className="font-bold">1. Personal Key Generation:</span>
            <span className="text-gray-600"> A unique encryption key is generated and stored on your device the first time you register an asset.</span>
          </li>
          <li>
            <span className="font-bold">2. Client-Side Encryption:</span>
            <span className="text-gray-600"> When you add or edit an asset, your instructions are encrypted with that key before they're ever sent to our servers.</span>
          </li>
          <li>
            <span className="font-bold">3. Encrypted Storage:</span>
            <span className="text-gray-600"> We store only the encrypted data. We never see your unencrypted instructions.</span>
          </li>
          <li>
            <span className="font-bold">4. On-Demand Decryption:</span>
            <span className="text-gray-600"> When you view an asset, it's decrypted locally in your browser using your key — nowhere else.</span>
          </li>
        </ol>
      </section>

      {/* Privacy Section */}
      <section className="bg-gray-100 py-12">
        <div className="container mx-auto px-4 text-center">
          <h2 className="text-2xl font-semibold mb-4">Your Privacy is Our Priority</h2>
          <p className="text-gray-700 mb-8 max-w-2xl mx-auto">We implement industry-leading security measures to ensure your sensitive information remains confidential and protected at all times.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="font-semibold mb-2">Client-Side Encryption</h3>
              <p className="text-gray-600">All sensitive data is encrypted on your device before transmission, ensuring maximum privacy.</p>
            </div>
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="font-semibold mb-2">Multi-Factor Authentication</h3>
              <p className="text-gray-600">A TOTP authenticator app adds a second layer of protection beyond your password.</p>
            </div>
            <div className="bg-white rounded-lg shadow p-6">
              <h3 className="font-semibold mb-2">You Hold the Key</h3>
              <p className="text-gray-600">No one else — not even us — can decrypt your asset instructions without your key.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Call to Action */}
      <div className="bg-blue-700 text-white py-12 mt-auto">
        <div className="container mx-auto px-4 text-center">
          <h2 className="text-2xl font-semibold mb-4">Ready to Secure Your Digital Legacy?</h2>
          <p className="mb-6">Join MyDigitalLegacy Vault today and keep your most important digital assets organized and protected.</p>
          <div className="flex justify-center gap-4">
            <Link href="/auth/signup" className="bg-white text-blue-700 px-6 py-2 rounded font-medium hover:bg-blue-50 transition-colors">Start Your Vault</Link>
          </div>
        </div>
      </div>

      {/* Footer */}
      <footer className="bg-gray-900 text-white py-8">
        <div className="container mx-auto px-4 text-center">
          <p className="text-gray-400">Securely protect your digital assets with DigitalLegacyVault - Making your digital legacy secure and secure.</p>
          <p className="text-gray-500 text-sm mt-2">All data kept in secure servers 256-bit encryption</p>
        </div>
      </footer>
    </div>
  );
}
