import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'

const ADMIN_CACHE_TTL = 6 * 60 * 60 * 1000
const adminCacheKey = (userId: string) => 'libre-admin-authorized-v1:' + userId

function readAdminCache(userId: string): boolean {
  try {
    const raw = sessionStorage.getItem(adminCacheKey(userId))
    if (!raw) return false
    const cached = JSON.parse(raw) as { authorized?: boolean; checkedAt?: number }
    if (cached.authorized !== true || !cached.checkedAt || Date.now() - cached.checkedAt > ADMIN_CACHE_TTL) {
      sessionStorage.removeItem(adminCacheKey(userId))
      return false
    }
    return true
  } catch {
    return false
  }
}

function writeAdminCache(userId: string, authorized: boolean) {
  try {
    if (authorized) sessionStorage.setItem(adminCacheKey(userId), JSON.stringify({ authorized: true, checkedAt: Date.now() }))
    else sessionStorage.removeItem(adminCacheKey(userId))
  } catch { /* Storage may be unavailable; the live session remains usable. */ }
}

export function useAdminAccess() {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionLoading, setSessionLoading] = useState(isSupabaseConfigured)
  const [authorized, setAuthorized] = useState(false)
  const [authorizationLoading, setAuthorizationLoading] = useState(false)

  useEffect(() => {
    if (!supabase) return
    let active = true
    const { data: listener } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return
      setSession(next)
      if (event === 'SIGNED_OUT' || event === 'USER_DELETED') {
        try {
          for (let index = sessionStorage.length - 1; index >= 0; index--) {
            const key = sessionStorage.key(index)
            if (key?.startsWith('libre-admin-authorized-v1:')) sessionStorage.removeItem(key)
          }
        } catch { /* Ignore unavailable storage. */ }
        setAuthorized(false)
      }
    })
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      setSession(error ? null : data.session)
      setSessionLoading(false)
    })
    return () => {
      active = false
      listener.subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    let active = true
    const userId = session?.user?.id
    if (!userId || !supabase) return
    if (readAdminCache(userId)) {
      void Promise.resolve().then(() => {
        if (!active) return
        setAuthorized(true)
        setAuthorizationLoading(false)
      })
      return () => { active = false }
    }
    void Promise.resolve().then(async () => {
      if (!active) return
      setAuthorizationLoading(true)
      const { data, error } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle()
      if (!active) return
      const isAdmin = !error && data?.role === 'admin'
      writeAdminCache(userId, isAdmin)
      setAuthorized(isAdmin)
      setAuthorizationLoading(false)
    })
    return () => { active = false }
  }, [session?.user?.id])

  async function signOut() {
    if (!supabase) return
    const userId = session?.user?.id
    const { error } = await supabase.auth.signOut()
    if (error) throw error
    if (userId) writeAdminCache(userId, false)
  }

  return {
    session,
    authorized,
    loading: sessionLoading || (Boolean(session) && authorizationLoading),
    signOut,
  }
}
