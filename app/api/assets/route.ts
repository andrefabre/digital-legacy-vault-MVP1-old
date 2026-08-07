import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth-options'
import { prisma } from '@/lib/db'

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const assets = await prisma.digitalAsset.findMany({
    where: { owner_id: session.user.id },
    orderBy: { created_at: 'desc' },
  })
  return NextResponse.json(assets)
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const data = await req.json()
  const newAsset = await prisma.digitalAsset.create({
    data: {
      asset_name: data.assetName,
      asset_type: data.assetType,
      owner_id: session.user.id,
      encrypted_instructions: data.encryptedInstructions,
    },
  })
  return NextResponse.json(newAsset)
}

export async function PUT(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const data = await req.json()
  const { id, assetName, assetType, encryptedInstructions } = data

  const existing = await prisma.digitalAsset.findUnique({ where: { id } })
  if (!existing || existing.owner_id !== session.user.id) {
    return NextResponse.json({ error: 'Asset not found' }, { status: 404 })
  }

  try {
    const updated = await prisma.digitalAsset.update({
      where: { id },
      data: {
        asset_name: assetName,
        asset_type: assetType,
        encrypted_instructions: encryptedInstructions,
      },
    })
    return NextResponse.json(updated)
  } catch (err) {
    return NextResponse.json({ error: 'Update failed' }, { status: 500 })
  }
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const data = await req.json()
  const { id } = data

  const existing = await prisma.digitalAsset.findUnique({ where: { id } })
  if (!existing || existing.owner_id !== session.user.id) {
    return NextResponse.json({ error: 'Asset not found' }, { status: 404 })
  }

  try {
    await prisma.digitalAsset.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: 'Delete failed' }, { status: 500 })
  }
}
