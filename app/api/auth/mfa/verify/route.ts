import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth-options'
import { prisma } from '@/lib/db'
import { verifyToken } from '@/lib/totp'

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
  }

  const { token } = await request.json()
  if (!token) {
    return NextResponse.json({ message: 'Verification code is required' }, { status: 400 })
  }

  const user = await prisma.user.findUnique({ where: { id: session.user.id } })
  if (!user?.mfa_secret) {
    return NextResponse.json({ message: 'No MFA setup in progress' }, { status: 400 })
  }

  if (!verifyToken(user.mfa_secret, token)) {
    return NextResponse.json({ message: 'Invalid verification code' }, { status: 400 })
  }

  await prisma.user.update({
    where: { id: session.user.id },
    data: { is_mfa_setup: true },
  })

  return NextResponse.json({ message: 'MFA enabled' })
}
