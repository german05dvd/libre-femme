import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import AdminNavigation from './AdminNavigation'
import AdminFeedback from './AdminFeedback'
import './admin-dashboard.css'

type Metrics = { products: number; variants: number; openPurchases: number; openOrders: number }
const emptyMetrics: Metrics = { products: 0, variants: 0, openPurchases: 0, openOrders: 0 }
const steps = [
  { n: '01', title: 'Catálogo', desc: 'Crea productos, define variantes y organiza las fotografías.', action: 'Gestionar productos', href: '/admin/catalog-v2' },
  { n: '02', title: 'Entradas', desc: 'Registra compras, cantidades recibidas y costes asociados.', action: 'Registrar mercancía', href: '/admin/entries-v1' },
  { n: '03', title: 'Ventas e inventario', desc: 'Prepara pedidos, confirma ventas y controla existencias.', action: 'Abrir operaciones', href: '/admin/sales-inventory-v1' },
  { n: '04', title: 'Finanzas', desc: 'Consulta ventas netas, coste FIFO, margen y valoración.', action: 'Ver resultados', href: '/admin/finance-v1' },
  { n: '05', title: 'Caja y flujo', desc: 'Registra cobros, reembolsos, gastos y movimientos de cuenta.', action: 'Gestionar caja', href: '/admin/cashflow-v1' },
]

function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    setBusy(true); setError('')
    const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (authError) setError('No se pudo iniciar sesión. Comprueba tus datos.')
  }
  return <main className="erp-login">
    <a href="/" className="erp-login-brand">LIBRE <i>femme</i></a>
    <span className="erp-eyebrow">ESPACIO PRIVADO</span>
    <h1>Gestión del negocio</h1>
    <p>Accede al centro de operaciones de LIBRE femme.</p>
    {!isSupabaseConfigured ? <p className="erp-login-error">Supabase no está configurado en este entorno.</p> : <form onSubmit={submit}>
      <label>Correo electrónico<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
      <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
      {error && <p className="erp-login-error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? 'Ingresando…' : 'Entrar al ERP'} <span>↗</span></button>
    </form>}
    <a className="erp-login-back" href="/">Volver a la tienda</a>
  </main>
}

export default function AdminDashboard() {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionLoading, setSessionLoading] = useState(isSupabaseConfigured)
  const [authorized, setAuthorized] = useState(false)
  const [authorizationLoading, setAuthorizationLoading] = useState(false)
  const [metrics, setMetrics] = useState<Metrics>(emptyMetrics)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!supabase) return
    let active = true
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => { if (active) setSession(next) })
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return
      setSession(sessionError ? null : data.session)
      setSessionLoading(false)
    })
    return () => { active = false; listener.subscription.unsubscribe() }
  }, [])

  useEffect(() => {
    let active = true
    async function checkAccess() {
      if (!session?.user || !supabase) { setAuthorized(false); setAuthorizationLoading(false); return }
      setAuthorizationLoading(true)
      const { data, error: profileError } = await supabase.from('profiles').select('role').eq('id', session.user.id).maybeSingle()
      if (!active) return
      setAuthorized(!profileError && data?.role === 'admin')
      setAuthorizationLoading(false)
    }
    void checkAccess()
    return () => { active = false }
  }, [session])

  const loadMetrics = useCallback(async () => {
    if (!supabase || !authorized) return
    setLoading(true); setError('')
    const [products, variants, purchases, orders] = await Promise.all([
      supabase.from('products').select('id', { count: 'exact', head: true }),
      supabase.from('product_variants').select('id', { count: 'exact', head: true }).eq('is_active', true),
      supabase.from('purchases').select('id', { count: 'exact', head: true }).in('status', ['draft', 'ordered']),
      supabase.from('orders').select('id', { count: 'exact', head: true }).in('status', ['draft', 'pending']),
    ])
    const failure = products.error || variants.error || purchases.error || orders.error
    if (failure) { setError('No se pudo actualizar el resumen operativo. Comprueba los permisos y vuelve a intentarlo.'); setLoading(false); return }
    setMetrics({ products: products.count ?? 0, variants: variants.count ?? 0, openPurchases: purchases.count ?? 0, openOrders: orders.count ?? 0 })
    setLoading(false)
  }, [authorized])
  useEffect(() => { if (authorized) void Promise.resolve().then(loadMetrics) }, [authorized, loadMetrics])

  async function signOut() {
    if (!supabase) return
    const { error: signOutError } = await supabase.auth.signOut()
    if (signOutError) setError('No se pudo cerrar la sesión. Inténtalo de nuevo.')
  }

  if (sessionLoading || (session && authorizationLoading)) return <main className="erp-login"><span className="erp-eyebrow">LIBRE FEMME</span><p>Comprobando acceso seguro…</p></main>
  if (!session) return <Login />
  if (!authorized) return <main className="erp-login"><span className="erp-eyebrow">ACCESO RESTRINGIDO</span><h1>Cuenta sin permisos.</h1><p>Esta cuenta no está habilitada para administrar el negocio.</p><button onClick={() => void signOut()}>Cerrar sesión</button></main>

  return <main className="erp-dashboard">
    <AdminNavigation active="overview" email={session.user.email ?? ''} onSignOut={() => void signOut()} />
    <div className="erp-dashboard-main">
      <header className="erp-dashboard-heading">
        <div><span className="erp-eyebrow">LIBRE FEMME · CENTRO DE OPERACIONES</span><h1>Resumen operativo</h1><p>El negocio, organizado de principio a fin. Sigue el flujo para mantener catálogo, inventario, ventas y caja sincronizados.</p></div>
        <button className="erp-refresh" type="button" onClick={() => void loadMetrics()} disabled={loading}>{loading ? 'Actualizando…' : 'Actualizar datos'}</button>
      </header>
      <AdminFeedback error={error} />
      <section className="erp-metrics" aria-label="Indicadores principales">
        <article><span>Productos registrados</span><strong>{loading ? '—' : metrics.products}</strong><small>Catálogo general</small></article>
        <article><span>Variantes activas</span><strong>{loading ? '—' : metrics.variants}</strong><small>Combinaciones disponibles para operar</small></article>
        <article><span>Entradas abiertas</span><strong>{loading ? '—' : metrics.openPurchases}</strong><small>Borradores y compras ordenadas</small></article>
        <article><span>Pedidos por gestionar</span><strong>{loading ? '—' : metrics.openOrders}</strong><small>Borradores y pedidos pendientes</small></article>
      </section>
      <section className="erp-workflow">
        <div className="erp-section-heading"><div><span className="erp-eyebrow">SECUENCIA DE TRABAJO</span><h2>Del producto al dinero.</h2></div><p>Estos son los cinco pasos que conectan la operación completa.</p></div>
        <div className="erp-workflow-grid">{steps.map(step => <article className="erp-workflow-card" key={step.n}>
          <span className="erp-step-number">{step.n}</span><h3>{step.title}</h3><p>{step.desc}</p><a href={step.href}>{step.action}<span aria-hidden="true">↗</span></a>
        </article>)}</div>
      </section>
      <footer className="erp-dashboard-footer">LIBRE femme · Operación en USD</footer>
    </div>
  </main>
}
