import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { VaultEncryption, AssetPayload } from '../lib/encryption'

const prisma = new PrismaClient()

// Fixed id/key so reseeding is idempotent and the demo key below stays valid
// across resets. Client-side encryption means the DB alone can't render
// these readable — see the localStorage command printed at the end.
const SEED_OWNER_ID = 'seed-owner-onboarded'
const SEED_OWNER_DEMO_KEY = 'demo-seed-key-do-not-use-in-production'

const sampleAssets: { assetName: string; assetType: string; payload: AssetPayload }[] = [
  {
    assetName: 'Personal Bitcoin Wallet',
    assetType: 'cryptocurrency',
    payload: {
      accountDetails: 'Wallet address: bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
      accessInstructions: 'Recovery seed phrase is written on paper inside the fireproof safe in the home office, top drawer. The safe combination is with our lawyer, Jane Ostrander.',
    },
  },
  {
    assetName: 'Primary Gmail Account',
    assetType: 'email',
    payload: {
      accountDetails: 'alex.owner@gmail.com',
      accessInstructions: 'Recovery phone number is my cell. Backup codes are printed and stored in the top drawer of my desk in a white envelope labeled "Google backup codes".',
    },
  },
  {
    assetName: 'Google Drive / Photos',
    assetType: 'cloud_storage',
    payload: {
      accountDetails: 'Same login as Primary Gmail Account above',
      accessInstructions: 'All family photos since 2015 are in the "Family" shared folder. Also contains scanned copies of insurance documents in the "Admin" folder.',
    },
  },
  {
    assetName: 'Vanguard Brokerage Account',
    assetType: 'financial',
    payload: {
      accountDetails: 'Account number ends in 4471',
      accessInstructions: 'Login uses MFA via authenticator app on my phone. Financial advisor is Priya Shah at Vanguard, direct line on file with our accountant.',
    },
  },
  {
    assetName: 'Instagram',
    assetType: 'social_media',
    payload: {
      accountDetails: '@alex.owner.photography',
      accessInstructions: 'Would like this account memorialized rather than deleted — it has years of photography work I want kept up.',
    },
  },
]

async function main() {
  console.log('🌱 Seeding development database...')

  // Create a fully onboarded test owner, pre-populated with sample assets
  const ownerPassword = await bcrypt.hash('owner123', 12)
  const owner = await prisma.user.upsert({
    where: { email: 'owner@test.com' },
    update: {},
    create: {
      id: SEED_OWNER_ID,
      email: 'owner@test.com',
      password: ownerPassword,
      role: 'Owner',
      is_kyc_verified: true,
      is_mfa_setup: true,
    },
  })

  // Reset this owner's assets so reseeding is idempotent
  await prisma.digitalAsset.deleteMany({ where: { owner_id: owner.id } })
  for (const asset of sampleAssets) {
    await prisma.digitalAsset.create({
      data: {
        owner_id: owner.id,
        asset_name: asset.assetName,
        asset_type: asset.assetType,
        encrypted_instructions: VaultEncryption.encrypt(JSON.stringify(asset.payload), SEED_OWNER_DEMO_KEY),
      },
    })
  }

  // Create a fresh, not-yet-onboarded test owner (no assets — shows the setup flow)
  const newOwnerPassword = await bcrypt.hash('newowner123', 12)
  const newOwner = await prisma.user.upsert({
    where: { email: 'new-owner@test.com' },
    update: {},
    create: {
      email: 'new-owner@test.com',
      password: newOwnerPassword,
      role: 'Owner',
      is_kyc_verified: false,
      is_mfa_setup: false,
    },
  })

  console.log(`✅ Test owner created: ${owner.email} with ${sampleAssets.length} sample assets`)
  console.log(`✅ New (unverified) owner created: ${newOwner.email}`)

  console.log('\n📝 Test Accounts:')
  console.log('Owner (onboarded, has sample assets): owner@test.com / owner123')
  console.log('Owner (new, needs MFA+KYC): new-owner@test.com / newowner123')

  console.log('\n🔑 The sample assets are encrypted client-side, so a fresh browser has no key to')
  console.log('   read them. To see them decrypted, sign in as owner@test.com, open DevTools')
  console.log('   console on the vault, and run:')
  console.log(`   localStorage.setItem('dlv_key_${owner.id}', '${SEED_OWNER_DEMO_KEY}')`)
  console.log('   then refresh the page.')
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })