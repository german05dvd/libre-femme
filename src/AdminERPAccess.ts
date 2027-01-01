import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'

export function useAdminAccess() {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionLoading, setSessionLoading] = useState(isSupabaseConfigured)
  const [authorized, setAuthorized] = useState(false)
  const [authorizationLoading, setAuthorizationLoading] = useState(false)

  useEffect(() => {
    if (!supabase) return
    let active = true
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      if (active) setSession(next)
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
    void Promise.resolve().then(async () => {
      if (!session?.user || !supabase) {
        setAuthorized(false)
        setAuthorizationLoading(false)
        return
      }
      setAuthorizationLoading(true)
      const { data, error } = await supabase.from('profiles').select('role').eq('id', session.user.id).maybeSingle()
      if (!active) return
      setAuthorized(!error && data?.role === 'admin')
      setAuthorizationLoading(false)
    })
    return () => { active = false }
  }, [session])

  async function signOut() {
    if (!supabase) return
    const { error } = await supabase.auth.signOut()
    if (error) throw error
  }

  return {
    session,
    authorized,
    loading: sessionLoading || (Boolean(session) && authorizationLoading),
    signOut,
  }
}
