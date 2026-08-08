'use client'

import { useState, useEffect, useRef } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Header from '../../components/Header'
import { VaultEncryption, KeyManager } from '../../lib/encryption'

const assetTypes = [
  { value: 'cryptocurrency', label: 'Cryptocurrency Wallet' },
  { value: 'social_media', label: 'Social Media Account' },
  { value: 'email', label: 'Email Account' },
  { value: 'cloud_storage', label: 'Cloud Storage' },
  { value: 'financial', label: 'Financial Account' },
  { value: 'digital_media', label: 'Digital Media' },
  { value: 'domain', label: 'Domain & Hosting' },
  { value: 'subscription', label: 'Subscription Service' },
  { value: 'other', label: 'Other Digital Asset' },
]

type Step = 'name' | 'type' | 'details' | 'instructions' | 'passwordWarning' | 'review' | 'saving' | 'done'

interface Answers {
  name: string
  type: string
  details: string
  instructions: string
}

interface ChatMessage {
  id: number
  from: 'bot' | 'user'
  content: React.ReactNode
}

// Rough heuristic — good enough to catch "password: hunter2" style slip-ups, not a security control
const PASSWORD_PATTERN = /\bpassword\b\s*(is|:|=)\s*\S+|\bpwd\b\s*[:=]\s*\S+/i

let msgSeq = 0
const nextMsgId = () => ++msgSeq

const typeLabel = (value: string) => assetTypes.find((t) => t.value === value)?.label || value

export default function AddAssetChatPage() {
  const { data: session, status } = useSession()
  const router = useRouter()

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [step, setStep] = useState<Step>('name')
  const [textValue, setTextValue] = useState('')
  const [typing, setTyping] = useState(false)
  const [answers, setAnswers] = useState<Answers>({ name: '', type: '', details: '', instructions: '' })

  const startedRef = useRef(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (status === 'loading') return
    if (!session) {
      router.push('/auth/signin')
      return
    }
    if (!startedRef.current) {
      startedRef.current = true
      say('Hi! Let’s register a new digital asset. What would you like to call it? (e.g. "My Bitcoin Wallet" or "Primary Gmail")', 300)
    }
  }, [session, status, router])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, typing])

  useEffect(() => {
    if (step === 'name' || step === 'details' || step === 'instructions') {
      inputRef.current?.focus()
    }
  }, [step])

  const pushMessage = (from: 'bot' | 'user', content: React.ReactNode) => {
    setMessages((prev) => [...prev, { id: nextMsgId(), from, content }])
  }

  const say = (content: React.ReactNode, delay = 500) => {
    setTyping(true)
    setTimeout(() => {
      setTyping(false)
      pushMessage('bot', content)
    }, delay)
  }

  const handleNameSubmit = () => {
    const value = textValue.trim()
    if (value.length < 2) {
      pushMessage('user', textValue || '(empty)')
      setTextValue('')
      say('That name’s a little short — give me something you’ll recognize later, like "Chase Checking" or "Instagram".')
      return
    }
    pushMessage('user', value)
    setTextValue('')
    setAnswers((a) => ({ ...a, name: value }))
    setStep('type')
    say('Got it. What type of asset is this?')
  }

  const handleTypeSelect = (type: { value: string; label: string }) => {
    pushMessage('user', type.label)
    setAnswers((a) => ({ ...a, type: type.value }))
    setStep('details')
    say('Any account details worth noting — username, email, wallet address? This is optional, so just type "skip" if there’s nothing to add.')
  }

  const handleDetailsSubmit = () => {
    const value = textValue.trim()
    pushMessage('user', value || 'skip')
    setTextValue('')
    const details = /^skip$/i.test(value) ? '' : value
    setAnswers((a) => ({ ...a, details }))
    setStep('instructions')
    say('Now the important part — what does someone need to know to access this? Include recovery steps, 2FA notes, or where to find more info. Please don’t include an actual password.')
  }

  const handleInstructionsSubmit = () => {
    const value = textValue.trim()
    if (value.length < 10) {
      pushMessage('user', textValue || '(empty)')
      setTextValue('')
      say('Could you add a bit more detail? A note that short won’t be much help later.')
      return
    }
    pushMessage('user', value)
    setTextValue('')

    if (PASSWORD_PATTERN.test(value)) {
      setAnswers((a) => ({ ...a, instructions: value }))
      setStep('passwordWarning')
      say('⚠️ That looks like it might contain an actual password. We’d recommend removing it — whoever reads these instructions shouldn’t need a live password. Want to edit it, or keep it as is?')
      return
    }

    goToReview({ ...answers, instructions: value })
  }

  const goToReview = (finalAnswers: Answers) => {
    setAnswers(finalAnswers)
    setStep('review')
    say(
      <div className="space-y-3">
        <p>Here&rsquo;s what I&rsquo;ve got — look right?</p>
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm space-y-1">
          <p><span className="font-medium">Name:</span> {finalAnswers.name}</p>
          <p><span className="font-medium">Type:</span> {typeLabel(finalAnswers.type)}</p>
          {finalAnswers.details && <p><span className="font-medium">Account details:</span> {finalAnswers.details}</p>}
          <p className="whitespace-pre-wrap"><span className="font-medium">Instructions:</span> {finalAnswers.instructions}</p>
        </div>
        <div className="flex gap-2 pt-1">
          <button
            onClick={() => handleSave(finalAnswers)}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium"
          >
            Save Asset
          </button>
          <button
            onClick={() => resetChat()}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium"
          >
            Start Over
          </button>
        </div>
      </div>,
      600
    )
  }

  const handleSave = async (finalAnswers: Answers) => {
    if (!session?.user?.id) return
    setStep('saving')
    pushMessage('user', 'Save Asset')
    setTyping(true)
    try {
      const payload = JSON.stringify({ accountDetails: finalAnswers.details, accessInstructions: finalAnswers.instructions })
      const key = KeyManager.getOrCreateKey(session.user.id)
      const encryptedInstructions = VaultEncryption.encrypt(payload, key)

      const res = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetName: finalAnswers.name,
          assetType: finalAnswers.type,
          encryptedInstructions,
        }),
      })

      setTyping(false)
      if (res.ok) {
        setStep('done')
        say(
          <div className="space-y-3">
            <p>✅ Saved and encrypted — <span className="font-medium">{finalAnswers.name}</span> is in your vault.</p>
            <div className="flex gap-2 pt-1">
              <Link href="/my-assets" className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium">
                View My Assets
              </Link>
              <button
                onClick={() => resetChat()}
                className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium"
              >
                Add Another
              </button>
            </div>
          </div>,
          200
        )
      } else {
        setStep('review')
        say(
          <div className="space-y-3">
            <p>Hmm, that didn&rsquo;t save. Want to try again?</p>
            <button
              onClick={() => handleSave(finalAnswers)}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium"
            >
              Retry Save
            </button>
          </div>,
          200
        )
      }
    } catch (err) {
      setTyping(false)
      setStep('review')
      say('Something went wrong saving that on this end. Mind trying again?', 200)
    }
  }

  const resetChat = () => {
    setMessages([])
    setAnswers({ name: '', type: '', details: '', instructions: '' })
    setTextValue('')
    setStep('name')
    say('Let’s add another asset. What would you like to call it?', 300)
  }

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (step === 'name') handleNameSubmit()
    else if (step === 'details') handleDetailsSubmit()
    else if (step === 'instructions') handleInstructionsSubmit()
  }

  const placeholderFor = (s: Step) => {
    switch (s) {
      case 'name': return 'e.g. My Bitcoin Wallet'
      case 'details': return 'Username, email, wallet address… or "skip"'
      case 'instructions': return 'How would someone access this?'
      default: return ''
    }
  }

  const isTextStep = step === 'name' || step === 'details' || step === 'instructions'

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <Header />
      {/* Breadcrumb */}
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
            <span className="text-gray-900 font-medium">Add Asset</span>
          </nav>
        </div>
      </div>

      <div className="container mx-auto px-4 py-8 flex-1 flex flex-col">
        <div className="max-w-2xl w-full mx-auto flex-1 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h1 className="text-2xl font-bold text-gray-900">Add a Digital Asset</h1>
            <Link href="/my-assets" className="text-gray-500 hover:text-gray-700 text-sm">
              ← Back to My Assets
            </Link>
          </div>

          <div className="bg-white rounded-lg shadow-sm flex-1 flex flex-col overflow-hidden" style={{ minHeight: '28rem' }}>
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.from === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-2 text-sm ${
                      m.from === 'user'
                        ? 'bg-blue-600 text-white rounded-br-sm'
                        : 'bg-gray-100 text-gray-900 rounded-bl-sm'
                    }`}
                  >
                    {m.content}
                  </div>
                </div>
              ))}
              {typing && (
                <div className="flex justify-start">
                  <div className="bg-gray-100 text-gray-500 rounded-2xl rounded-bl-sm px-4 py-2 text-sm">
                    <span className="inline-flex gap-1">
                      <span className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                      <span className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                      <span className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                    </span>
                  </div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            {/* Input area */}
            <div className="border-t border-gray-200 p-4">
              {step === 'type' && (
                <div className="flex flex-wrap gap-2">
                  {assetTypes.map((t) => (
                    <button
                      key={t.value}
                      onClick={() => handleTypeSelect(t)}
                      className="px-3 py-2 border border-gray-300 rounded-full text-sm hover:bg-blue-50 hover:border-blue-400 hover:text-blue-700"
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              )}

              {step === 'passwordWarning' && (
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => {
                      pushMessage('user', 'Let me edit it')
                      setStep('instructions')
                      say('No problem — go ahead and re-type the instructions without the password.')
                    }}
                    className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium"
                  >
                    Let me edit it
                  </button>
                  <button
                    onClick={() => {
                      pushMessage('user', 'Keep it as is')
                      goToReview(answers)
                    }}
                    className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium"
                  >
                    Keep it as is
                  </button>
                </div>
              )}

              {isTextStep && (
                <form onSubmit={handleTextSubmit} className="flex gap-2">
                  <input
                    ref={inputRef}
                    type="text"
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    placeholder={placeholderFor(step)}
                    className="flex-1 px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    className="px-5 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium"
                  >
                    Send
                  </button>
                </form>
              )}

              {(step === 'review' || step === 'saving' || step === 'done') && (
                <p className="text-xs text-gray-400 text-center">
                  {step === 'saving' ? 'Saving…' : 'Use the buttons above to continue'}
                </p>
              )}
            </div>
          </div>

          <div className="mt-4 flex items-start space-x-2 text-xs text-gray-500">
            <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd"/>
            </svg>
            <p>Your answers are encrypted on this device with your personal key before they&rsquo;re sent anywhere.</p>
          </div>
        </div>
      </div>
    </div>
  )
}
