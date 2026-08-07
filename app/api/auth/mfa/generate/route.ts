import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth-options'
import { prisma } from '@/lib/db'
import { generateSecret, buildOtpAuthUrl } from '@/lib/totp'

export async function POST() {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
  }

  const secret = generateSecret()

  // Stored as pending until confirmed via /api/auth/mfa/verify
  await prisma.user.update({
    where: { id: session.user.id },
    data: { mfa_secret: secret },
  })

  return NextResponse.json({
    secret,
    qrCodeUrl: buildOtpAuthUrl(secret, session.user.email ?? ''),
  })
}
