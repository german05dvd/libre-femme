import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import './finance-v1.css'

type Summary = {
  gross_sales_usd: number
  returned_sales_usd: number
  net_sales_usd: number
  net_cost_of_sales_usd: number
  gross_profit_usd: number
  landed_purchases_usd: number
  inventory_value_usd: number
  confirmed_orders: number
  received_purchases: number
  units_on_hand: number
}
type Sale = {
  order_id: string
  confirmed_at: string
  source: string
  customer_name: string | null
  units_sold: number
  units_returned: number
  gross_sales_usd: number
  returned_sales_usd: number
  net_sales_usd: number
  net_cost_of_sales_usd: number
  gross_profit_usd: number
}
type Purchase = {
  purchase_id: string
  purchase_date: string
  reference: string | null
  supplier_name: string | null
  units_received: number
  merchandise_cost_usd: number
  allocated_expenses_usd: number
  landed_cost_usd: number
}
type Inventory = {
  variant_id: string
  sku: string
  product_name: string
  color: string | null
  size: string | null
  quantity_on_hand: number
  average_cost_usd: number
  inventory_value_usd: number
}
type Tab = 'sales' | 'purchases' | 'inventory'

const dateExclusive = (date: string) => new Date(Date.parse(date + 'T00:00:00.000Z') + 86_400_000).toISOString()
const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0))
const localDate = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
const firstOfMonth = () => { const d = new Date(); return localDate(new Date(d.getFullYear(), d.getMonth(), 1)) }
const today = () => localDate(new Date())

function FinanceLogin() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setBusy(true); setError('')
    const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (authError) setError('No se pudo iniciar sesión. Comprueba tus datos.')
  }
  return <main className="fin1-login">
    <a className="fin1-brand" href="/">LIBRE <i>femme</i></a>
    <span>ADMINISTRACIÓN · FINANZAS</span>
    <h1>Lectura financiera.</h1>
    <p>Inicia sesión con tu cuenta de administración.</p>
    {!isSupabaseConfigured ? <p className="admin-feedback admin-feedback-error">Supabase no está configurado.</p> :
      <form onSubmit={submit}>
        <label>Correo electrónico<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {error && <p className="admin-feedback admin-feedback-error">{error}</p>}
        <button className="admin-submit" disabled={busy}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
      </form>}
    <a href="/">Volver a la tienda</a>
  </main>
}

export default function AdminFinanceV1() {
  const [session, setSession] = useState<Session | null>(null)
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured)
  const [authorized, setAuthorized] = useState(false)
  const [startDate, setStartDate] = useState(firstOfMonth)
  const [endDate, setEndDate] = useState(today)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [sales, setSales] = useState<Sale[]>([])
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [inventory, setInventory] = useState<Inventory[]>([])
  const [tab, setTab] = useState<Tab>('sales')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!supabase) return
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => setSession(next))
    void supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthLoading(false) })
    return () => listener.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    let alive = true
    async function check() {
      if (!session?.user || !supabase) { setAuthorized(false); return }
      const { data, error: authError } = await supabase.from('profiles').select('role').eq('id', session.user.id).maybeSingle()
      if (alive) setAuthorized(!authError && data?.role === 'admin')
    }
    void check()
    return () => { alive = false }
  }, [session])

  const load = useCallback(async () => {
    if (!supabase || !authorized) return
    if (!startDate || !endDate || endDate < startDate) {
      setError('Selecciona un periodo válido.'); return
    }
    setLoading(true); setError(''); setNotice('')
    const [summaryResult, salesResult, purchaseResult, inventoryResult] = await Promise.all([
      supabase.rpc('admin_financial_summary', { p_start_date: startDate, p_end_date: endDate }),
      supabase.from('admin_financial_sales').select('*').gte('confirmed_at', startDate).lt('confirmed_at', dateExclusive(endDate)).order('confirmed_at', { ascending: false }).limit(500),
      supabase.from('admin_financial_purchases').select('*').gte('purchase_date', startDate).lte('purchase_date', endDate).order('purchase_date', { ascending: false }).limit(500),
      supabase.from('admin_financial_inventory').select('*').order('inventory_value_usd', { ascending: false }).limit(500),
    ])
    const failures = [summaryResult.error, salesResult.error, purchaseResult.error, inventoryResult.error].filter(Boolean).map(e => e!.message)
    if (failures.length) {
      setError('No se pudieron cargar todos los informes: ' + failures.join(' · '))
      setSummary(null); setSales([]); setPurchases([]); setInventory([])
    } else {
      setSummary(((summaryResult.data ?? []) as unknown as Summary[])[0] ?? null)
      setSales((salesResult.data ?? []) as unknown as Sale[])
      setPurchases((purchaseResult.data ?? []) as unknown as Purchase[])
      setInventory((inventoryResult.data ?? []) as unknown as Inventory[])
      setNotice('Informes actualizados. Los indicadores agregados se calculan en PostgreSQL.')
    }
    setLoading(false)
  }, [authorized, startDate, endDate])

  useEffect(() => { void Promise.resolve().then(load) }, [load])

  const filteredSales = useMemo(() => sales.filter(row => [row.customer_name, row.order_id, row.source].some(v => String(v ?? '').toLowerCase().includes(search.toLowerCase()))), [sales, search])
  const filteredPurchases = useMemo(() => purchases.filter(row => [row.reference, row.supplier_name, row.purchase_id].some(v => String(v ?? '').toLowerCase().includes(search.toLowerCase()))), [purchases, search])
  const filteredInventory = useMemo(() => inventory.filter(row => [row.sku, row.product_name, row.color, row.size].some(v => String(v ?? '').toLowerCase().includes(search.toLowerCase()))), [inventory, search])

  if (authLoading) return <main className="fin1-login"><p>Comprobando sesión…</p></main>
  if (!session) return <FinanceLogin />
  if (!authorized) return <main className="fin1-login"><h1>Acceso restringido</h1><p>Esta cuenta no tiene permisos de administración.</p><button className="admin-secondary" onClick={() => void supabase?.auth.signOut()}>Cerrar sesión</button></main>

  return <main className="fin1-shell">
    <header className="fin1-header">
      <a href="/" className="fin1-brand">LIBRE <i>femme</i></a>
      <div><span>ADMINISTRACIÓN</span><strong>Finanzas y analítica</strong></div>
      <nav><a href="/admin/catalog-v2">Catálogo</a><a href="/admin/entries-v1">Entradas</a><a href="/admin/sales-inventory-v1">Ventas e inventario</a><button onClick={() => void supabase?.auth.signOut()}>Salir</button></nav>
    </header>
    <section className="fin1-intro">
      <div><span>CONTROL FINANCIERO · FASE 5</span><h1>Finanzas y analítica.</h1><p>Resultados derivados de compras recibidas, ventas confirmadas, devoluciones y coste FIFO.</p></div>
      <button className="admin-secondary" onClick={() => void load()} disabled={loading}>{loading ? 'Actualizando…' : 'Actualizar informes'}</button>
    </section>
    <section className="fin1-period">
      <label>Desde<input type="date" value={startDate} max={endDate} onChange={e => setStartDate(e.target.value)} /></label>
      <label>Hasta<input type="date" value={endDate} min={startDate} onChange={e => setEndDate(e.target.value)} /></label>
      <button className="admin-submit" onClick={() => void load()} disabled={loading || !startDate || !endDate || endDate < startDate}>Aplicar periodo</button>
    </section>
    {(error || notice) && <p className={error ? 'admin-feedback admin-feedback-error' : 'admin-feedback'} role="status">{error || notice}</p>}
    {summary && <>
      <section className="fin1-metrics">
        <article><span>Ventas brutas</span><strong>{money(summary.gross_sales_usd)}</strong><small>Antes de devoluciones</small></article>
        <article><span>Ventas netas</span><strong>{money(summary.net_sales_usd)}</strong><small>{summary.confirmed_orders} ventas confirmadas · periodo</small></article>
        <article><span>Margen bruto</span><strong>{money(summary.gross_profit_usd)}</strong><small>Tras devoluciones y coste FIFO</small></article>
        <article><span>Coste de ventas neto</span><strong>{money(summary.net_cost_of_sales_usd)}</strong><small>Coste histórico FIFO</small></article>
        <article><span>Compras recibidas</span><strong>{money(summary.landed_purchases_usd)}</strong><small>{summary.received_purchases} compras · periodo</small></article>
        <article><span>Valor actual del inventario</span><strong>{money(summary.inventory_value_usd)}</strong><small>{summary.units_on_hand} unidades · coste medio</small></article>
        <article><span>Devoluciones</span><strong>{money(summary.returned_sales_usd)}</strong><small>Descontadas de ventas brutas</small></article>
      </section>
      <p className="fin1-disclaimer">El margen bruto no es beneficio neto ni flujo de caja. Las ventas confirmadas no prueban que el cliente haya pagado. No se incluyen pagos, cuentas por cobrar ni gastos operativos generales porque esos registros aún no existen en el sistema.</p>
    </>}
    <div className="fin1-tabs">
      <button className={tab === 'sales' ? 'active' : ''} onClick={() => { setTab('sales'); setSearch('') }}>Ventas</button>
      <button className={tab === 'purchases' ? 'active' : ''} onClick={() => { setTab('purchases'); setSearch('') }}>Compras</button>
      <button className={tab === 'inventory' ? 'active' : ''} onClick={() => { setTab('inventory'); setSearch('') }}>Inventario</button>
    </div>
    <label className="fin1-search">Buscar en el detalle<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Cliente, referencia, proveedor o SKU" /></label>
    {loading ? <p>Cargando informes…</p> : tab === 'sales' ? <section className="admin-section">
      <div className="admin-section-heading"><div><p className="admin-kicker">VENTAS CONFIRMADAS</p><h2>Detalle por operación</h2></div></div>
      <div className="admin-table-wrap"><table className="admin-data-table"><thead><tr><th>Fecha</th><th>Pedido</th><th>Cliente</th><th>Unidades</th><th>Venta neta</th><th>Coste FIFO</th><th>Margen bruto</th></tr></thead><tbody>
        {filteredSales.map(row => <tr key={row.order_id}><td>{new Date(row.confirmed_at).toLocaleDateString('es-ES')}</td><td>{row.order_id.slice(0, 8)}</td><td>{row.customer_name || 'Sin nombre'}</td><td>{row.units_sold - row.units_returned}</td><td>{money(row.net_sales_usd)}</td><td>{money(row.net_cost_of_sales_usd)}</td><td>{money(row.gross_profit_usd)}</td></tr>)}
        {!filteredSales.length && <tr><td colSpan={7}>No hay ventas para este periodo o búsqueda.</td></tr>}
      </tbody></table></div>
      <p className="fin1-footnote">El resumen superior es exacto para todo el periodo. El detalle muestra hasta 500 operaciones recientes.</p>
    </section> : tab === 'purchases' ? <section className="admin-section">
      <div className="admin-section-heading"><div><p className="admin-kicker">ENTRADAS RECIBIDAS</p><h2>Coste de adquisición</h2></div></div>
      <div className="admin-table-wrap"><table className="admin-data-table"><thead><tr><th>Fecha</th><th>Referencia</th><th>Proveedor</th><th>Unidades</th><th>Mercancía</th><th>Gastos asignados</th><th>Coste total</th></tr></thead><tbody>
        {filteredPurchases.map(row => <tr key={row.purchase_id}><td>{row.purchase_date}</td><td>{row.reference || row.purchase_id.slice(0, 8)}</td><td>{row.supplier_name || 'Sin proveedor'}</td><td>{row.units_received}</td><td>{money(row.merchandise_cost_usd)}</td><td>{money(row.allocated_expenses_usd)}</td><td>{money(row.landed_cost_usd)}</td></tr>)}
        {!filteredPurchases.length && <tr><td colSpan={7}>No hay compras recibidas para este periodo o búsqueda.</td></tr>}
      </tbody></table></div>
      <p className="fin1-footnote">Solo se incluyen compras recibidas; borradores y compras canceladas quedan fuera.</p>
    </section> : <section className="admin-section">
      <div className="admin-section-heading"><div><p className="admin-kicker">VALORACIÓN ACTUAL</p><h2>Inventario por SKU</h2></div></div>
      <div className="admin-table-wrap"><table className="admin-data-table"><thead><tr><th>SKU</th><th>Producto</th><th>Color / talla</th><th>Unidades</th><th>Coste medio</th><th>Valor</th></tr></thead><tbody>
        {filteredInventory.map(row => <tr key={row.variant_id}><td>{row.sku}</td><td>{row.product_name}</td><td>{[row.color, row.size].filter(Boolean).join(' / ') || '—'}</td><td>{row.quantity_on_hand}</td><td>{money(row.average_cost_usd)}</td><td>{money(row.inventory_value_usd)}</td></tr>)}
        {!filteredInventory.length && <tr><td colSpan={6}>No hay variantes para esta búsqueda.</td></tr>}
      </tbody></table></div>
      <p className="fin1-footnote">Valor de saldo actual a coste medio, independiente del periodo seleccionado.</p>
    </section>}
    <footer className="fin1-footer">LIBRE femme · Reportes de solo lectura · USD</footer>
  </main>
}
