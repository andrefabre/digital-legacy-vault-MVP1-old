import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

const prisma = new PrismaClient()

async function main() {
  console.log('🌱 Seeding development database...')

  // Create a fully onboarded test owner
  const ownerPassword = await bcrypt.hash('owner123', 12)
  const owner = await prisma.user.upsert({
    where: { email: 'owner@test.com' },
    update: {},
    create: {
      email: 'owner@test.com',
      password: ownerPassword,
      role: 'Owner',
      is_kyc_verified: true,
      is_mfa_setup: true,
    },
  })

  // Create a fresh, not-yet-onboarded test owner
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

  console.log('✅ Test owner created:', { email: owner.email, role: owner.role })
  console.log('✅ New (unverified) owner created:', { email: newOwner.email, role: newOwner.role })

  console.log('\n📝 Test Accounts:')
  console.log('Owner (onboarded): owner@test.com / owner123')
  console.log('Owner (new, needs MFA+KYC): new-owner@test.com / newowner123')
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })