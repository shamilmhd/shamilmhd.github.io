import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()
export const supabaseFunctionUrl = url ? `${url}/functions/v1/google-drive` : ''
export const supabasePublicAnonKey = anonKey || ''

export const isSupabaseConfigured = Boolean(url && anonKey)

const authStorage = {
  getItem(key: string) {
    const stored = window.localStorage.getItem(key)
    if (!stored) return null

    try {
      const session = JSON.parse(stored) as Record<string, unknown>
      delete session.provider_token
      delete session.provider_refresh_token
      const safeSession = JSON.stringify(session)
      window.localStorage.setItem(key, safeSession)
      return safeSession
    } catch {
      return stored
    }
  },
  setItem(key: string, value: string) {
    try {
      const session = JSON.parse(value) as Record<string, unknown>
      delete session.provider_token
      delete session.provider_refresh_token
      window.localStorage.setItem(key, JSON.stringify(session))
    } catch {
      window.localStorage.setItem(key, value)
    }
  },
  removeItem(key: string) {
    window.localStorage.removeItem(key)
  },
}

export const supabase = isSupabaseConfigured
  ? createClient(url!, anonKey!, { auth: { storage: authStorage } })
  : null

let pendingGoogleRefreshToken: string | null = null

if (supabase) {
  // Subscribe immediately after client creation: OAuth provider tokens are emitted once.
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') pendingGoogleRefreshToken = null
    if (session?.provider_refresh_token) pendingGoogleRefreshToken = session.provider_refresh_token
  })
}

export function consumeGoogleRefreshToken(): string | null {
  const token = pendingGoogleRefreshToken
  pendingGoogleRefreshToken = null
  return token
}
