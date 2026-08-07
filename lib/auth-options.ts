import { AuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { prisma } from './db'

export const authOptions: AuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null
        }

        const user = await prisma.user.findUnique({
          where: { email: credentials.email },
        })

        if (!user) {
          return null
        }

        const isValid = await bcrypt.compare(credentials.password, user.password)
        if (!isValid) {
          return null
        }

        return {
          id: user.id,
          email: user.email,
          name: user.email.split('@')[0],
          role: user.role,
          is_kyc_verified: user.is_kyc_verified,
          is_mfa_setup: user.is_mfa_setup,
        }
      },
    }),
  ],
  session: {
    strategy: 'jwt',
  },
  callbacks: {
    async jwt({ token }) {
      if (!token.sub) return token

      const user = await prisma.user.findUnique({ where: { id: token.sub } })
      if (user) {
        token.role = user.role
        token.is_kyc_verified = user.is_kyc_verified
        token.is_mfa_setup = user.is_mfa_setup
      }

      return token
    },
    async session({ session, token }) {
      if (token) {
        session.user.id = token.sub!
        session.user.role = token.role
        session.user.is_kyc_verified = token.is_kyc_verified
        session.user.is_mfa_setup = token.is_mfa_setup
      }
      return session
    },
  },
  pages: {
    signIn: '/auth/signin',
  },
}
