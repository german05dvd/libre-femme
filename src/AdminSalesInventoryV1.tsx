import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import AdminNavigation from './AdminNavigation'
import AdminFeedback from './AdminFeedback'
import './sales-inventory-v1.css'

type Variant = { id: string; sku: string; size: string | null; color: string | null; sale_price: number; is_active: boolean; products: { name: string } | null }
type Stock = { variant_id: string; quantity_on_hand: number; average_cost_usd: number; product_variants: Variant | null }
type OrderItem = { id: string; variant_id: string; sku_snapshot: string; product_name_snapshot: string; size_snapshot: string | null; color_snapshot: string | null; quantity: number; unit_sale_price_usd: number; unit_cost_usd: number | null; line_total_usd: number }
type Order = { id: string; status: 'draft' | 'pending' | 'confirmed' | 'cancelled'; source: string; customer_name: string | null; customer_phone: string | null; notes: string | null; created_at: string; confirmed_at: string | null; order_items: OrderItem[] }
type Movement = { id: string; created_at: string; movement_type: string; action: string; product_name: string; sku: string; size: string | null; color: string | null; quantity: number; unit_price_usd: number | null; total_usd: number | null; note: string | null }
type Tab = 'sales' | 'inventory'
const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(n || 0))
const statusText: Record<Order['status'], string> = { draft: 'Borrador', pending: 'Pendiente', confirmed: 'Confirmada', cancelled: 'Cancelada' }
const movementText: Record<string, string> = { purchase_receipt: 'Entrada de compra', sale: 'Venta', adjustment_in: 'Ajuste / devolución de entrada', adjustment_out: 'Ajuste de salida' }

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setBusy(true); setError('')
    const { error: e } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (e) setError('No se pudo iniciar sesión. Comprueba tus datos.')
    else onDone()
  }
  return <main className="siv1-login"><a href="/" className="siv1-brand">LIBRE <i>femme</i></a><span>ADMINISTRACIÓN · VENTAS E INVENTARIO</span><h1>Control de<br/>operaciones.</h1><p>Inicia sesión con tu cuenta de administración.</p>{!isSupabaseConfigured ? <p className="admin-feedback admin-feedback-error">Supabase no está configurado.</p> : <form onSubmit={submit}><label>Correo<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required/></label><label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required/></label>{error && <p className="admin-feedback admin-feedback-error">{error}</p>}<button className="admin-submit" disabled={busy}>{busy ? 'Ingresando…' : 'Ingresar'}</button></form>}<a href="/">Volver a la tienda</a></main>
}

export default function AdminSalesInventoryV1() {
  const [session, setSession] = useState<Session | null>(null)
  const [authorized, setAuthorized] = useState(false)
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured)
  const [tab, setTab] = useState<Tab>('sales')
  const [orders, setOrders] = useState<Order[]>([])
  const [variants, setVariants] = useState<Variant[]>([])
  const [stock, setStock] = useState<Stock[]>([])
  const [movements, setMovements] = useState<Movement[]>([])
  const [customer, setCustomer] = useState('')
  const [phone, setPhone] = useState('')
  const [notes, setNotes] = useState('')
  const [selectedVariant, setSelectedVariant] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [price, setPrice] = useState('')
  const [orderId, setOrderId] = useState('')
  const [search, setSearch] = useState('')
  const [adjustVariant, setAdjustVariant] = useState('')
  const [adjustDirection, setAdjustDirection] = useState<'in' | 'out'>('in')
  const [adjustQuantity, setAdjustQuantity] = useState('1')
  const [adjustCost, setAdjustCost] = useState('')
  const [adjustNote, setAdjustNote] = useState('')
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({})
  const [returnNotes, setReturnNotes] = useState<Record<string, string>>({})
  const [returnRequestIds, setReturnRequestIds] = useState<Record<string, { requestId: string; fingerprint: string }>>({})
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(true)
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
      const { data, error: e } = await supabase.from('profiles').select('role').eq('id', session.user.id).maybeSingle()
      if (alive) setAuthorized(!e && data?.role === 'admin')
    }
    void check()
    return () => { alive = false }
  }, [session])

  const load = useCallback(async () => {
    if (!supabase || !authorized) return
    setLoading(true)
    const [o, v, s, m] = await Promise.all([
      supabase.from('orders').select('id,status,source,customer_name,customer_phone,notes,created_at,confirmed_at,order_items(id,variant_id,sku_snapshot,product_name_snapshot,size_snapshot,color_snapshot,quantity,unit_sale_price_usd,unit_cost_usd,line_total_usd)').order('created_at', { ascending: false }).limit(150),
      supabase.from('product_variants').select('id,sku,size,color,sale_price,is_active,products(name)').eq('is_active', true).order('sku'),
      supabase.from('inventory_stock').select('variant_id,quantity_on_hand,average_cost_usd,product_variants(id,sku,size,color,sale_price,is_active,products(name))').order('variant_id'),
      supabase.from('admin_inventory_register').select('id,created_at,movement_type,action,product_name,sku,size,color,quantity,unit_price_usd,total_usd,note').order('created_at', { ascending: false }).limit(150),
    ])
    const failures = [o.error, v.error, s.error, m.error].filter(Boolean).map(e => e!.message)
    setError(failures.length ? 'Carga incompleta: ' + failures.join(' · ') : '')
    setOrders((o.data ?? []) as unknown as Order[])
    setVariants((v.data ?? []) as unknown as Variant[])
    setStock((s.data ?? []) as unknown as Stock[])
    setMovements((m.data ?? []) as unknown as Movement[])
    setLoading(false)
  }, [authorized])

  useEffect(() => { void Promise.resolve().then(load) }, [load])

  const filteredStock = useMemo(() => stock.filter(row => {
    const v = row.product_variants
    const q = search.trim().toLowerCase()
    return !q || [v?.sku, v?.products?.name, v?.color, v?.size].some(x => String(x ?? '').toLowerCase().includes(q))
  }), [stock, search])
  const totalUnits = stock.reduce((n, row) => n + Number(row.quantity_on_hand), 0)
  const inventoryValue = stock.reduce((n, row) => n + Number(row.quantity_on_hand) * Number(row.average_cost_usd), 0)
  const pendingOrders = orders.filter(o => o.status === 'pending').length

  async function createDraft(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setBusy('create'); setError(''); setNotice('')
    const { data, error: e } = await supabase.from('orders').insert({ source: 'manual', customer_name: customer.trim() || null, customer_phone: phone.trim() || null, notes: notes.trim() || null }).select('id').single()
    setBusy('')
    if (e || !data) setError('No se pudo crear el borrador: ' + (e?.message ?? 'sin respuesta'))
    else { setOrderId(data.id); setCustomer(''); setPhone(''); setNotes(''); setNotice('Borrador creado. Ahora agrega sus variantes.'); await load() }
  }

  async function addLine(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    const order = orders.find(o => o.id === orderId)
    const variant = variants.find(v => v.id === selectedVariant)
    const qty = Number(quantity), unitPrice = Number(price)
    if (!order || !['draft', 'pending'].includes(order.status) || !variant || !Number.isInteger(qty) || qty < 1 || !Number.isFinite(unitPrice) || unitPrice < 0) {
      setError('Revisa el pedido, la variante, la cantidad y el precio.'); return
    }
    setBusy('line'); setError(''); setNotice('')
    const { error: e } = await supabase.from('order_items').upsert({
      order_id: order.id, variant_id: variant.id, sku_snapshot: variant.sku,
      product_name_snapshot: variant.products?.name ?? 'Producto', size_snapshot: variant.size,
      color_snapshot: variant.color, quantity: qty, unit_sale_price_usd: unitPrice,
    }, { onConflict: 'order_id,variant_id' })
    setBusy('')
    if (e) setError('No se pudo guardar la línea: ' + e.message)
    else { setNotice('Línea guardada. Si ya existía el SKU, se reemplazó la cantidad y el precio.'); await load() }
  }

  async function changeStatus(order: Order, next: 'pending' | 'confirmed' | 'cancelled') {
    if (!supabase) return
    const message = next === 'confirmed' ? '¿Confirmar la venta? Se validará el stock y se descontará una sola vez.' : next === 'cancelled' ? '¿Cancelar este pedido en borrador o pendiente?' : '¿Marcar el pedido como pendiente?'
    if (!window.confirm(message)) return
    setBusy(order.id); setError(''); setNotice('')
    const result = next === 'confirmed'
      ? await supabase.rpc('confirm_order', { p_order_id: order.id })
      : await supabase.from('orders').update({ status: next }).eq('id', order.id)
    setBusy('')
    if (result.error) setError('No se pudo cambiar el estado: ' + result.error.message)
    else { setNotice(next === 'confirmed' ? 'Venta confirmada. El inventario se actualizó.' : next === 'pending' ? 'Pedido pendiente de confirmación.' : 'Pedido cancelado.'); await load() }
  }

  async function createReturn(order: Order) {
    if (!supabase) return
    const items = order.order_items.map(item => ({ order_item_id: item.id, quantity: Number(returnQuantities[item.id] || 0) })).filter(item => item.quantity > 0)
    if (!items.length || items.some(item => !Number.isInteger(item.quantity))) { setError('Indica al menos una cantidad entera para devolver.'); return }
    if (!window.confirm('¿Registrar la devolución? Se añadirá un movimiento compensatorio y se conservará la venta original.')) return
    const payloadFingerprint = JSON.stringify({ orderId: order.id, items, notes: returnNotes[order.id] || null })
    const previousRequest = returnRequestIds[order.id]
    const requestId = previousRequest?.fingerprint === payloadFingerprint ? previousRequest.requestId : crypto.randomUUID()
    setReturnRequestIds(old => ({ ...old, [order.id]: { requestId, fingerprint: payloadFingerprint } }))
    setBusy('return-' + order.id); setError(''); setNotice('')
    const { error: e } = await supabase.rpc('create_inventory_return', { p_request_id: requestId, p_order_id: order.id, p_items: items, p_notes: returnNotes[order.id] || null })
    setBusy('')
    if (e) setError('No se pudo registrar la devolución: ' + e.message)
    else {
      setNotice('Devolución registrada y stock repuesto con coste histórico.')
      setReturnQuantities({})
      setReturnRequestIds(old => { const next = { ...old }; delete next[order.id]; return next })
      await load()
    }
  }

  async function adjustInventory(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    const variant = variants.find(v => v.id === adjustVariant)
    const qty = Number(adjustQuantity), cost = Number(adjustCost)
    if (!variant || !Number.isInteger(qty) || qty < 1 || !Number.isFinite(cost) || cost < 0 || !adjustNote.trim()) { setError('Completa una variante, cantidad, coste y motivo válidos.'); return }
    const requestId = crypto.randomUUID()
    setBusy('adjust'); setError(''); setNotice('')
    const { error: e } = await supabase.rpc('record_inventory_adjustment', {
      p_request_id: requestId, p_variant_id: variant.id, p_direction: adjustDirection,
      p_quantity: qty, p_unit_cost_usd: cost, p_note: adjustNote.trim(),
    })
    setBusy('')
    if (e) setError('No se pudo registrar el ajuste: ' + e.message)
    else { setNotice('Ajuste registrado en el libro de inventario.'); setAdjustQuantity('1'); setAdjustNote(''); await load() }
  }

  if (authLoading) return <main className="siv1-login"><p>Comprobando sesión…</p></main>
  if (!session) return <Login onDone={() => {}} />
  if (!authorized) return <main className="siv1-login"><h1>Acceso restringido</h1><p>Esta cuenta no tiene permisos de administración.</p><button className="admin-secondary" onClick={() => void supabase?.auth.signOut()}>Cerrar sesión</button></main>

  return <main className="siv1-shell">
    <AdminNavigation active="sales" onSignOut={() => void supabase?.auth.signOut()} />
    <section className="siv1-intro"><div><span>OPERACIÓN COMERCIAL</span><h1>Ventas e inventario.</h1><p>Ventas confirmadas, devoluciones trazables y existencias respaldadas por movimientos.</p></div><button className="admin-secondary" onClick={() => void load()} disabled={loading}>{loading ? 'Actualizando…' : 'Actualizar datos'}</button></section>
    <AdminFeedback error={error} notice={notice} />
    <div className="siv1-tabs"><button className={tab === 'sales' ? 'active' : ''} onClick={() => setTab('sales')}>Ventas <b>{pendingOrders}</b></button><button className={tab === 'inventory' ? 'active' : ''} onClick={() => setTab('inventory')}>Inventario</button></div>
    {tab === 'sales' ? <>
      <section className="admin-section"><div className="admin-section-heading"><div><p className="admin-kicker">01 · DATOS DEL PEDIDO</p><h2>Crear venta o pedido</h2></div></div><form className="admin-inline-form" onSubmit={createDraft}><label>Cliente<input value={customer} onChange={e => setCustomer(e.target.value)} placeholder="Nombre del cliente"/></label><label>Teléfono<input value={phone} onChange={e => setPhone(e.target.value)} placeholder="Contacto"/></label><label className="admin-field-wide">Notas<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Referencia, entrega, origen…"/></label><button className="admin-submit" disabled={busy === 'create'}>{busy === 'create' ? 'Creando…' : 'Crear borrador'}</button></form></section>
      <section className="admin-section"><div className="admin-section-heading"><div><p className="admin-kicker">02 · ARTÍCULOS Y PRECIOS</p><h2>Añadir o actualizar variante</h2></div></div><form className="admin-inline-form" onSubmit={addLine}><label>Pedido<select value={orderId} onChange={e => setOrderId(e.target.value)} required><option value="">Selecciona pedido editable</option>{orders.filter(o => ['draft','pending'].includes(o.status)).map(o => <option value={o.id} key={o.id}>{o.customer_name || 'Sin nombre'} · {o.id.slice(0,8)} · {statusText[o.status]}</option>)}</select></label><label>Variante / SKU<select value={selectedVariant} onChange={e => { const id = e.target.value; setSelectedVariant(id); setPrice(String(variants.find(v => v.id === id)?.sale_price ?? '')) }} required><option value="">Selecciona variante</option>{variants.map(v => <option value={v.id} key={v.id}>{v.sku} · {v.products?.name ?? 'Producto'} · {v.color ?? ''} {v.size ?? ''}</option>)}</select></label><label>Cantidad<input type="number" min="1" step="1" value={quantity} onChange={e => setQuantity(e.target.value)} required/></label><label>Precio unitario USD<input type="number" min="0" step="0.01" value={price} onChange={e => setPrice(e.target.value)} required/></label><button className="admin-submit" disabled={busy === 'line'}>{busy === 'line' ? 'Guardando…' : 'Guardar línea'}</button></form><p className="admin-footnote">El precio queda guardado como fotografía de la operación. El stock no se descuenta hasta confirmar.</p></section>
      <section className="admin-section"><div className="admin-section-heading"><div><p className="admin-kicker">03 · ESTADO Y CONFIRMACIÓN</p><h2>Pedidos y ventas</h2></div><span className="admin-status">{orders.length} registros</span></div>{loading ? <p className="admin-empty">Cargando…</p> : orders.length === 0 ? <p className="admin-empty">Todavía no hay ventas.</p> : <div className="admin-record-list">{orders.map(order => { const items = order.order_items ?? []; const total = items.reduce((n, item) => n + Number(item.line_total_usd), 0); return <article className="admin-record" key={order.id}><div className="admin-record-head"><div><h3>{order.customer_name || 'Cliente sin nombre'}</h3><p>{order.customer_phone || 'Sin teléfono'} · {new Date(order.created_at).toLocaleString('es')}</p><p>Venta {order.id.slice(0,8)} · {order.source === 'whatsapp' ? 'WhatsApp' : 'Manual'}</p></div><span className={'admin-status ' + (order.status === 'confirmed' ? 'admin-status-published' : order.status === 'cancelled' ? 'admin-status-archived' : 'admin-status-draft')}>{statusText[order.status]}</span></div>{order.notes && <p className="admin-footnote">{order.notes}</p>}{items.length ? <div className="admin-table-wrap"><table className="admin-data-table"><thead><tr><th>Producto / SKU</th><th>Cant.</th><th>Precio</th><th>Subtotal</th><th>Stock</th></tr></thead><tbody>{items.map(item => <tr key={item.id}><td>{item.product_name_snapshot} · {item.sku_snapshot}{item.color_snapshot ? ' · ' + item.color_snapshot : ''}{item.size_snapshot ? ' · ' + item.size_snapshot : ''}</td><td>{item.quantity}</td><td>{money(item.unit_sale_price_usd)}</td><td>{money(item.line_total_usd)}</td><td>{stock.find(s => s.variant_id === item.variant_id)?.quantity_on_hand ?? 0}</td></tr>)}</tbody></table></div> : <p className="admin-footnote">Sin líneas. Añade variantes antes de pasar a pendiente.</p>}<div className="admin-record-metrics"><span>Total venta <strong>{money(total)}</strong></span>{order.confirmed_at && <span>Confirmada <strong>{new Date(order.confirmed_at).toLocaleString('es')}</strong></span>}</div>{order.status === 'draft' && <button className="admin-secondary" disabled={busy === order.id || !items.length} onClick={() => void changeStatus(order, 'pending')}>Marcar pendiente</button>}{order.status === 'pending' && <div className="admin-product-actions"><button className="admin-submit" disabled={busy === order.id || !items.length} onClick={() => void changeStatus(order, 'confirmed')}>{busy === order.id ? 'Confirmando…' : 'Confirmar venta y descontar stock'}</button><button className="admin-secondary admin-danger-action" disabled={busy === order.id} onClick={() => void changeStatus(order, 'cancelled')}>Cancelar</button></div>}{order.status === 'confirmed' && <div className="siv1-return"><strong>Devolución parcial o total</strong><div className="siv1-return-lines">{items.map(item => <label key={item.id}>{item.sku_snapshot} · vendidas {item.quantity}<input type="number" min="0" max={item.quantity} step="1" value={returnQuantities[item.id] ?? ''} onChange={e => setReturnQuantities(old => ({ ...old, [item.id]: e.target.value }))} placeholder="Cantidad a devolver"/></label>)}</div><input value={returnNotes[order.id] ?? ''} onChange={e => setReturnNotes(old => ({ ...old, [order.id]: e.target.value }))} placeholder="Motivo o nota de devolución"/><button className="admin-secondary" disabled={busy === 'return-' + order.id} onClick={() => void createReturn(order)}>{busy === 'return-' + order.id ? 'Registrando…' : 'Registrar devolución'}</button></div>}</article> })}</div>}</section>
    </> : <>
      <section className="admin-section"><div className="admin-section-heading"><div><p className="admin-kicker">POSICIÓN ACTUAL</p><h2>Existencias</h2></div></div><div className="admin-register-summary"><article><span>Variantes con balance</span><strong>{stock.length}</strong></article><article><span>Unidades disponibles</span><strong>{totalUnits}</strong></article><article><span>Valor de inventario al coste medio</span><strong>{money(inventoryValue)}</strong></article></div><label className="siv1-search">Buscar por producto, SKU, color o talla<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar inventario…"/></label>{loading ? <p className="admin-empty">Cargando existencias…</p> : <div className="admin-table-wrap"><table className="admin-data-table"><thead><tr><th>Producto / SKU</th><th>Variante</th><th>Stock</th><th>Coste medio</th><th>Valor stock</th><th>Precio</th></tr></thead><tbody>{filteredStock.map(row => { const v = row.product_variants; return <tr key={row.variant_id}><td>{v?.products?.name ?? 'Producto'}<br/><small>{v?.sku}</small></td><td>{[v?.color, v?.size].filter(Boolean).join(' · ') || 'Talla única'}</td><td><strong>{row.quantity_on_hand}</strong></td><td>{money(row.average_cost_usd)}</td><td>{money(row.quantity_on_hand * row.average_cost_usd)}</td><td>{money(v?.sale_price ?? 0)}</td></tr> })}</tbody></table></div>}</section>
      <section className="admin-section"><div className="admin-section-heading"><div><p className="admin-kicker">CONTROL DE EXISTENCIAS</p><h2>Ajuste de inventario</h2></div></div><form className="admin-inline-form" onSubmit={adjustInventory}><label>Variante<select value={adjustVariant} onChange={e => { setAdjustVariant(e.target.value); setAdjustCost(String(stock.find(row => row.variant_id === e.target.value)?.average_cost_usd ?? 0)) }} required><option value="">Selecciona SKU</option>{variants.map(v => <option key={v.id} value={v.id}>{v.sku} · {v.products?.name ?? 'Producto'}</option>)}</select></label><label>Tipo<select value={adjustDirection} onChange={e => { const next = e.target.value as 'in' | 'out'; setAdjustDirection(next); if (next === 'out') setAdjustCost(String(stock.find(row => row.variant_id === adjustVariant)?.average_cost_usd ?? 0)) }}><option value="in">Entrada / sobrante</option><option value="out">Salida / merma</option></select></label><label>Cantidad<input type="number" min="1" step="1" value={adjustQuantity} onChange={e => setAdjustQuantity(e.target.value)} required/></label><label>Coste unitario USD<input type="number" min="0" step="0.0001" value={adjustCost} onChange={e => setAdjustCost(e.target.value)} disabled={adjustDirection === 'out'} required/></label><label className="admin-field-wide">Motivo<input value={adjustNote} onChange={e => setAdjustNote(e.target.value)} placeholder="Conteo físico, merma, corrección… " required/></label><button className="admin-submit" disabled={busy === 'adjust'}>{busy === 'adjust' ? 'Registrando…' : 'Registrar ajuste'}</button></form><p className="admin-footnote">Cada ajuste queda registrado como movimiento inmutable. Las salidas consumen capas FIFO y no pueden dejar el stock negativo.</p></section>
      <section className="admin-section"><div className="admin-section-heading"><div><p className="admin-kicker">AUDITORÍA</p><h2>Movimientos recientes</h2></div><span className="admin-status">{movements.length} movimientos</span></div>{loading ? <p className="admin-empty">Cargando…</p> : <div className="admin-record-list">{movements.map(m => <article className="admin-record" key={m.id}><div className="admin-record-head"><div><h3>{m.product_name} · {m.sku}</h3><p>{new Date(m.created_at).toLocaleString('es')} · {movementText[m.movement_type] ?? m.movement_type}</p></div><span className={'admin-status ' + (m.action === 'entrada' ? 'admin-status-published' : 'admin-status-archived')}>{m.action === 'entrada' ? '+' : '−'}{m.quantity} ud.</span></div><div className="admin-record-metrics"><span>Variante <strong>{[m.color, m.size].filter(Boolean).join(' · ') || 'Talla única'}</strong></span><span>Valor <strong>{money(m.total_usd ?? 0)}</strong></span></div>{m.note && <p className="admin-footnote">{m.note}</p>}</article>)}</div>}</section>
    </>}
    <footer className="siv1-footer">Las ventas y movimientos confirmados no se borran. Las devoluciones y correcciones se registran como movimientos compensatorios. Moneda: USD.</footer>
  </main>
}
