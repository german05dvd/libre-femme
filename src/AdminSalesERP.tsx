import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import AdminNavigation from './AdminNavigation'
import AdminFeedback from './AdminFeedback'
import { useAdminAccess } from './AdminERPAccess'
import { supabase } from './lib/supabase'
import './admin-erp.css'

type Variant = {
  id: string
  product_id: string
  sku: string
  color: string | null
  color_hex: string | null
  size: string | null
  sale_price: number
  is_active: boolean
}
type Image = {
  id: string
  product_id: string
  variant_id: string | null
  color_hex: string | null
  storage_path: string
  position: number
}
type Product = {
  id: string
  name: string
  slug: string
  category: string | null
  description: string | null
  product_variants: Variant[]
  images: Image[]
}
type CartLine = { variant: Variant; product: Product; quantity: string }
type StockRow = { variant_id: string; quantity_on_hand: number; average_cost_usd: number }
type SaleLine = {
  id: string
  variant_id: string
  sku_snapshot: string
  product_name_snapshot: string
  color_snapshot: string | null
  size_snapshot: string | null
  quantity: number
  unit_sale_price_usd: number
  line_total_usd: number
}
type Sale = {
  id: string
  status: 'draft' | 'pending' | 'confirmed' | 'cancelled'
  notes: string | null
  created_at: string
  confirmed_at: string | null
  order_items: SaleLine[]
}
type Movement = {
  id: string
  created_at: string
  movement_type: string
  action: string
  product_name: string
  sku: string
  quantity: number
  total_usd: number | null
  note: string | null
}
const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0))
const localDateTime = () => {
  const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
  return date.toISOString().slice(0, 16)
}

export default function AdminSalesERP() {
  const { session, authorized, loading: accessLoading, signOut } = useAdminAccess()
  const [products, setProducts] = useState<Product[]>([])
  const [stock, setStock] = useState<StockRow[]>([])
  const [sales, setSales] = useState<Sale[]>([])
  const [movements, setMovements] = useState<Movement[]>([])
  const [tab, setTab] = useState<'sell' | 'history' | 'inventory'>('sell')
  const [search, setSearch] = useState('')
  const [cart, setCart] = useState<CartLine[]>([])
  const [saleDateTime, setSaleDateTime] = useState(localDateTime())
  const [saleNotes, setSaleNotes] = useState('')
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({})
  const [returnNotes, setReturnNotes] = useState<Record<string, string>>({})
  const [adjustVariant, setAdjustVariant] = useState('')
  const [adjustDirection, setAdjustDirection] = useState<'in' | 'out'>('in')
  const [adjustQuantity, setAdjustQuantity] = useState('1')
  const [adjustCost, setAdjustCost] = useState('')
  const [adjustNote, setAdjustNote] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const saleRequestId = useRef(crypto.randomUUID())
  const saleFingerprint = useRef('')
  const returnRequestIds = useRef<Record<string, { id: string; fingerprint: string }>>({})

  const load = useCallback(async () => {
    if (!supabase || !authorized) return
    setLoading(true)
    setError('')
    const [productResult, variantResult, stockResult, imageResult, orderResult, movementResult] = await Promise.all([
      supabase.from('products').select('id,name,slug,category,description').eq('status', 'published').order('name'),
      supabase.from('product_variants').select('id,product_id,sku,color,color_hex,size,sale_price,is_active').eq('is_active', true).order('sku'),
      supabase.from('inventory_stock').select('variant_id,quantity_on_hand,average_cost_usd'),
      supabase.from('product_images').select('id,product_id,variant_id,color_hex,storage_path,position').order('position'),
      supabase.from('orders').select('id,status,notes,created_at,confirmed_at,order_items(id,variant_id,sku_snapshot,product_name_snapshot,color_snapshot,size_snapshot,quantity,unit_sale_price_usd,line_total_usd)').order('created_at', { ascending: false }).limit(100),
      supabase.from('admin_inventory_register').select('id,created_at,movement_type,action,product_name,sku,quantity,total_usd,note').order('created_at', { ascending: false }).limit(100),
    ])
    const failure = productResult.error || variantResult.error || stockResult.error || imageResult.error || orderResult.error || movementResult.error
    if (failure) {
      setError('No se pudieron cargar las operaciones: ' + failure.message)
      setLoading(false)
      return
    }
    const variants = (variantResult.data ?? []) as Variant[]
    const images = (imageResult.data ?? []) as Image[]
    const variantsByProduct = new Map<string, Variant[]>()
    const imagesByProduct = new Map<string, Image[]>()
    for (const variant of variants) {
      const group = variantsByProduct.get(variant.product_id) ?? []
      group.push(variant)
      variantsByProduct.set(variant.product_id, group)
    }
    for (const image of images) {
      const group = imagesByProduct.get(image.product_id) ?? []
      group.push(image)
      imagesByProduct.set(image.product_id, group)
    }
    setProducts((productResult.data ?? []).map(product => ({
      ...product,
      product_variants: variantsByProduct.get(product.id) ?? [],
      images: imagesByProduct.get(product.id) ?? [],
    })) as Product[])
    setStock((stockResult.data ?? []) as StockRow[])
    setSales((orderResult.data ?? []) as unknown as Sale[])
    setMovements((movementResult.data ?? []) as Movement[])
    setLoading(false)
  }, [authorized])

  useEffect(() => { if (authorized) void Promise.resolve().then(load) }, [authorized, load])

  const stockByVariant = useMemo(() => new Map(stock.map(row => [row.variant_id, row.quantity_on_hand])), [stock])
  const totalUnits = stock.reduce((sum, row) => sum + Number(row.quantity_on_hand), 0)
  const inventoryValue = stock.reduce((sum, row) => sum + Number(row.quantity_on_hand) * Number(row.average_cost_usd), 0)
  const filteredProducts = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase()
    return products.filter(product => !normalized || [
      product.name, product.category ?? '',
      ...product.product_variants.map(variant => variant.sku),
      ...product.product_variants.map(variant => variant.color ?? ''),
      ...product.product_variants.map(variant => variant.size ?? ''),
    ].some(value => value.toLocaleLowerCase().includes(normalized)))
  }, [products, search])
  const cartUnits = cart.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0)
  const cartTotal = cart.reduce((sum, line) => sum + (Number(line.quantity) || 0) * Number(line.variant.sale_price), 0)
  const pendingCount = sales.filter(sale => sale.status === 'pending' || sale.status === 'draft').length

  function addToCart(product: Product, variant: Variant) {
    const available = stockByVariant.get(variant.id) ?? 0
    if (available <= 0) {
      setNotice('Esta variante está agotada y no se puede vender en este momento.')
      return
    }
    setCart(current => {
      const existing = current.find(line => line.variant.id === variant.id)
      if (existing) {
        return current.map(line => line.variant.id === variant.id
          ? { ...line, quantity: String(Math.min(available, Number(line.quantity) + 1)) }
          : line)
      }
      return [...current, { product, variant, quantity: '1' }]
    })
    setError('')
    setNotice('')
  }

  function updateCartQuantity(variantId: string, value: string) {
    const available = stockByVariant.get(variantId) ?? 0
    if (value.trim() !== '' && (!Number.isInteger(Number(value)) || Number(value) < 1)) return
    setCart(current => current.map(line => line.variant.id === variantId
      ? { ...line, quantity: value === '' ? '' : String(Math.min(available, Number(value))) }
      : line))
  }

  function lineImage(product: Product, variant: Variant) {
    const exact = product.images.find(image => image.variant_id === variant.id)
    const sharedColor = variant.color_hex
      ? product.images.find(image => image.variant_id === null && image.color_hex?.toLowerCase() === variant.color_hex?.toLowerCase())
      : undefined
    return exact ?? sharedColor ?? product.images.find(image => image.variant_id === null && !image.color_hex) ?? product.images[0]
  }

  async function registerSale() {
    if (!supabase || !cart.length) return
    const items = cart.map(line => ({ variant_id: line.variant.id, quantity: Number(line.quantity) }))
    if (cart.some(line => !Number.isInteger(Number(line.quantity)) || Number(line.quantity) < 1
      || Number(line.quantity) > (stockByVariant.get(line.variant.id) ?? 0))) {
      setError('Revisa las cantidades del carrito frente a las existencias disponibles.')
      return
    }
    setBusy('sale')
    setError('')
    setNotice('')
    const soldAt = new Date(saleDateTime).toISOString()
    const fingerprint = JSON.stringify({ soldAt, notes: saleNotes.trim() || null, items })
    if (saleFingerprint.current && saleFingerprint.current !== fingerprint) saleRequestId.current = crypto.randomUUID()
    saleFingerprint.current = fingerprint
    const { data, error: rpcError } = await supabase.rpc('register_sale', {
      p_request_id: saleRequestId.current,
      p_sold_at: soldAt,
      p_notes: saleNotes.trim() || null,
      p_items: items,
    })
    setBusy('')
    if (rpcError || !data) {
      setError('No se registró la venta. No se aplicó ningún descuento parcial: ' + (rpcError?.message ?? 'sin respuesta'))
      return
    }
    setNotice('Venta registrada y stock descontado. Operación ' + String(data).slice(0, 8) + '.')
    saleRequestId.current = crypto.randomUUID()
    saleFingerprint.current = ''
    setCart([])
    setSaleNotes('')
    setSaleDateTime(localDateTime())
    setTab('history')
    await load()
  }

  async function createReturn(sale: Sale) {
    if (!supabase) return
    const items = sale.order_items.map(item => ({
      order_item_id: item.id,
      quantity: Number(returnQuantities[item.id] || 0),
    })).filter(item => item.quantity > 0)
    if (!items.length || items.some(item => !Number.isInteger(item.quantity))) {
      setError('Indica una cantidad entera para al menos una línea.')
      return
    }
    const payload = JSON.stringify({ saleId: sale.id, items, notes: returnNotes[sale.id] ?? null })
    const previous = returnRequestIds.current[sale.id]
    const requestId = previous?.fingerprint === payload ? previous.id : crypto.randomUUID()
    returnRequestIds.current[sale.id] = { id: requestId, fingerprint: payload }
    setBusy('return-' + sale.id)
    setError('')
    setNotice('')
    const { error: rpcError } = await supabase.rpc('create_inventory_return', {
      p_request_id: requestId,
      p_order_id: sale.id,
      p_items: items,
      p_notes: returnNotes[sale.id] || null,
    })
    setBusy('')
    if (rpcError) {
      setError('No se pudo registrar la devolución: ' + rpcError.message)
      return
    }
    setReturnQuantities({})
    delete returnRequestIds.current[sale.id]
    setNotice('Devolución registrada y existencias repuestas con coste histórico.')
    await load()
  }

  async function adjustInventory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    const quantity = Number(adjustQuantity)
    const cost = Number(adjustCost)
    if (!adjustVariant || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(cost) || cost < 0 || !adjustNote.trim()) {
      setError('Completa variante, cantidad, coste y motivo.')
      return
    }
    setBusy('adjust')
    setError('')
    setNotice('')
    const { error: rpcError } = await supabase.rpc('record_inventory_adjustment', {
      p_request_id: crypto.randomUUID(),
      p_variant_id: adjustVariant,
      p_direction: adjustDirection,
      p_quantity: quantity,
      p_unit_cost_usd: cost,
      p_note: adjustNote.trim(),
    })
    setBusy('')
    if (rpcError) setError('No se pudo registrar el ajuste: ' + rpcError.message)
    else {
      setAdjustQuantity('1')
      setAdjustNote('')
      setNotice('Ajuste registrado en el libro de inventario.')
      await load()
    }
  }

  const imageUrl = (path: string) => supabase?.storage.from('product-images').getPublicUrl(path).data.publicUrl ?? ''

  if (accessLoading) return <main className="erp-login"><p>Comprobando acceso seguro…</p></main>
  if (!session) return <main className="erp-login"><h1>Inicia sesión</h1><p>Abre la administración para continuar.</p><a href="/admin">Ir al acceso</a></main>
  if (!authorized) return <main className="erp-login"><h1>Acceso restringido</h1><p>Esta cuenta no está habilitada para administrar el negocio.</p><button onClick={() => void signOut()}>Salir</button></main>

  return <main className="siv1-shell">
    <AdminNavigation active="sales" email={session.user.email ?? ''} onSignOut={() => void signOut()} />
    <div className="erp-module">
      <header className="erp-module-heading">
        <div><span className="erp-eyebrow">VENTA INTERNA · PUNTO DE VENTA</span><h1>Nueva venta</h1><p>Selecciona los artículos como en una tienda. Al registrar, el sistema guarda la operación y descuenta stock en un único proceso.</p></div>
        <div className="erp-heading-actions"><span className="erp-pill neutral">{pendingCount} pendiente(s) antiguos</span><button className="erp-button secondary" onClick={() => void load()} disabled={loading}>Actualizar</button></div>
      </header>
      <AdminFeedback error={error} notice={notice} />
      <div className="erp-tabs">
        <button type="button" className={tab === 'sell' ? 'active' : ''} onClick={() => setTab('sell')}>Nueva venta</button>
        <button type="button" className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>Historial</button>
        <button type="button" className={tab === 'inventory' ? 'active' : ''} onClick={() => setTab('inventory')}>Inventario y ajustes</button>
      </div>

      {tab === 'sell' && <>
        <section className="erp-card">
          <div className="erp-step-heading"><span>01</span><div><h2>Datos de la venta</h2><p>Configura la fecha y hora; la nota es opcional.</p></div></div>
          <div className="erp-form-grid two">
            <label>Fecha y hora<input type="datetime-local" value={saleDateTime} onChange={event => setSaleDateTime(event.target.value)} required/></label>
            <label>Nota (opcional)<textarea rows={2} value={saleNotes} onChange={event => setSaleNotes(event.target.value)} placeholder="Detalle interno de la venta"/></label>
          </div>
        </section>
        <section className="erp-sales-layout">
        <div className="erp-sales-catalog">
          <div className="erp-card">
            <div className="erp-step-heading"><span>02</span><div><h2>Elige productos</h2><p>Solo aparecen artículos publicados en la tienda.</p></div></div>
            <label className="erp-search"><span>Buscar en el catálogo</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Producto, SKU, color o talla"/></label>
            {loading ? <p className="erp-empty-cell">Cargando productos…</p> : <div className="erp-shop-grid">
              {filteredProducts.map(product => {
                const cover = product.images.find(image => image.variant_id === null && !image.color_hex) ?? product.images[0]
                return <article className="erp-shop-product" key={product.id}>
                  <div className="erp-shop-image">{cover ? <img src={imageUrl(cover.storage_path)} alt={product.name} loading="lazy"/> : <span>LF</span>}</div>
                  <div className="erp-shop-product-copy"><span>{product.category || 'Colección'}</span><h3>{product.name}</h3><small>{product.product_variants.length} variantes</small></div>
                  <div className="erp-shop-variants">
                    {product.product_variants.map(variant => {
                      const available = stockByVariant.get(variant.id) ?? 0
                      const onCart = cart.find(line => line.variant.id === variant.id)
                      const image = lineImage(product, variant)
                      return <div className="erp-shop-variant" key={variant.id}>
                        {image && <img src={imageUrl(image.storage_path)} alt="" loading="lazy"/>}
                        <span><strong>{variant.color || 'Color único'} · {variant.size || 'Talla única'}</strong><small>{variant.sku} · {money(Number(variant.sale_price))}</small></span>
                        <span className={available > 0 ? 'erp-stock-count available' : 'erp-stock-count'}>{available > 0 ? available + ' disp.' : 'Agotado'}</span>
                        <button type="button" className="erp-button tiny secondary" disabled={available <= 0 || (Number(onCart?.quantity ?? 0) >= available)} onClick={() => addToCart(product, variant)}>{onCart ? '＋' : 'Añadir'}</button>
                      </div>
                    })}
                  </div>
                </article>
              })}
              {!filteredProducts.length && <p className="erp-empty-cell">No hay productos publicados para esta búsqueda.</p>}
            </div>}
          </div>
        </div>
        <aside className="erp-cart-panel">
          <div className="erp-card erp-cart-sticky">
            <div className="erp-step-heading"><span>03</span><div><h2>Carrito de venta</h2><p>{cartUnits} unidades · {cart.length} variantes</p></div></div>
            <div className="erp-cart-lines">
              {cart.map(line => <div className="erp-cart-line" key={line.variant.id}>
                <div><strong>{line.product.name}</strong><small>{line.variant.sku} · {line.variant.color || ''} {line.variant.size || ''}</small></div>
                <input type="number" aria-label={'Cantidad ' + line.variant.sku} min="1" max={stockByVariant.get(line.variant.id) ?? 0} step="1" value={line.quantity} onChange={event => updateCartQuantity(line.variant.id, event.target.value)}/>
                <strong>{money(Number(line.quantity) * Number(line.variant.sale_price))}</strong>
                <button type="button" className="erp-icon-button" onClick={() => setCart(current => current.filter(item => item.variant.id !== line.variant.id))} aria-label="Quitar línea">×</button>
              </div>)}
              {!cart.length && <p className="erp-empty-cell">Añade variantes desde el catálogo para preparar la venta.</p>}
            </div>
            <div className="erp-cart-total"><span>Total venta</span><strong>{money(cartTotal)}</strong></div>
            <button type="button" className="erp-button primary large full" disabled={!cart.length || busy === 'sale' || !saleDateTime || cart.some(line => !Number.isInteger(Number(line.quantity)) || Number(line.quantity) < 1 || Number(line.quantity) > (stockByVariant.get(line.variant.id) ?? 0))} onClick={() => void registerSale()}>{busy === 'sale' ? 'Registrando venta…' : 'Registrar venta'}</button>
            <p className="erp-footnote">La operación se guarda con sus SKU, precios y variantes. El stock se descuenta una sola vez al confirmar.</p>
          </div>
        </aside>
      </section></>}

      {tab === 'history' && <section className="erp-card">
        <div className="erp-step-heading"><span>03</span><div><h2>Ventas registradas</h2><p>Historial de operaciones y devoluciones.</p></div></div>
        <div className="erp-history-list">
          {sales.map(sale => {
            const total = sale.order_items.reduce((sum, item) => sum + Number(item.line_total_usd), 0)
            return <article className="erp-history-entry" key={sale.id}>
              <div className="erp-history-row sale">
                <span><strong>{new Date(sale.created_at).toLocaleString('es')}</strong><small>{sale.order_items.length} líneas · {sale.order_items.reduce((sum, item) => sum + item.quantity, 0)} unidades</small></span>
                <span><strong>{money(total)}</strong><small>{sale.notes || 'Sin notas'}</small></span>
                <span className={'erp-pill ' + (sale.status === 'confirmed' ? 'good' : 'neutral')}>{sale.status === 'confirmed' ? 'Confirmada' : sale.status === 'cancelled' ? 'Cancelada' : 'Pendiente'}</span>
              </div>
              <div className="erp-sale-lines">
                <div className="erp-table-wrap"><table className="erp-data-table compact"><thead><tr><th>Producto / SKU</th><th>Unidades</th><th>Precio</th><th>Total</th></tr></thead><tbody>
                  {sale.order_items.map(item => <tr key={item.id}><td>{item.product_name_snapshot}<small>{item.sku_snapshot} · {item.color_snapshot || ''} {item.size_snapshot || ''}</small></td><td>{item.quantity}</td><td>{money(item.unit_sale_price_usd)}</td><td>{money(item.line_total_usd)}</td></tr>)}
                </tbody></table></div>
                {sale.status === 'confirmed' && <div className="erp-return-panel"><strong>Registrar devolución parcial</strong><div className="erp-return-lines">
                  {sale.order_items.map(item => <label key={item.id}>{item.sku_snapshot}<input type="number" min="0" max={item.quantity} step="1" value={returnQuantities[item.id] ?? ''} onChange={event => setReturnQuantities(current => ({ ...current, [item.id]: event.target.value }))}/></label>)}
                </div><input value={returnNotes[sale.id] ?? ''} onChange={event => setReturnNotes(current => ({ ...current, [sale.id]: event.target.value }))} placeholder="Motivo de devolución"/><button type="button" className="erp-button secondary" disabled={busy === 'return-' + sale.id} onClick={() => void createReturn(sale)}>{busy === 'return-' + sale.id ? 'Registrando…' : 'Registrar devolución'}</button></div>}
              </div>
            </article>
          })}
          {!sales.length && <p className="erp-empty-cell">Todavía no hay ventas registradas.</p>}
        </div>
      </section>}

      {tab === 'inventory' && <div className="erp-card">
        <div className="erp-step-heading"><span>04</span><div><h2>Existencias</h2><p>Consulta el stock y registra correcciones justificadas.</p></div></div>
        <div className="erp-stat-strip"><article><span>Unidades actuales</span><strong>{totalUnits}</strong></article><article><span>Variantes con saldo</span><strong>{stock.filter(row => row.quantity_on_hand > 0).length}</strong></article><article><span>Valor a coste medio</span><strong>{money(inventoryValue)}</strong></article></div>
        <div className="erp-table-wrap"><table className="erp-data-table"><thead><tr><th>Producto / SKU</th><th>Existencias</th><th>Coste medio</th><th>Valor</th></tr></thead><tbody>
          {products.flatMap(product => product.product_variants.map(variant => {
            const balance = stock.find(row => row.variant_id === variant.id)
            if (!balance) return null
            return <tr key={variant.id}><td>{product.name}<small>{variant.sku} · {variant.color || ''} {variant.size || ''}</small></td><td>{balance.quantity_on_hand}</td><td>{money(balance.average_cost_usd)}</td><td>{money(balance.quantity_on_hand * balance.average_cost_usd)}</td></tr>
          }))}
        </tbody></table></div>
        <form className="erp-adjust-form" onSubmit={adjustInventory}>
          <strong>Registrar ajuste de inventario</strong>
          <label>Variante<select value={adjustVariant} onChange={event => { setAdjustVariant(event.target.value); setAdjustCost(String(stock.find(row => row.variant_id === event.target.value)?.average_cost_usd ?? 0)) }} required><option value="">Seleccionar SKU</option>{products.flatMap(product => product.product_variants.map(variant => <option key={variant.id} value={variant.id}>{product.name} · {variant.sku}</option>))}</select></label>
          <label>Tipo<select value={adjustDirection} onChange={event => setAdjustDirection(event.target.value as 'in' | 'out')}><option value="in">Entrada / sobrante</option><option value="out">Salida / merma</option></select></label>
          <label>Cantidad<input type="number" min="1" step="1" value={adjustQuantity} onChange={event => setAdjustQuantity(event.target.value)} required/></label>
          <label>Coste unitario USD<input type="number" min="0" step="0.0001" value={adjustCost} onChange={event => setAdjustCost(event.target.value)} disabled={adjustDirection === 'out'} required/></label>
          <label>Motivo<input value={adjustNote} onChange={event => setAdjustNote(event.target.value)} required/></label>
          <button className="erp-button secondary" disabled={busy === 'adjust'}>{busy === 'adjust' ? 'Guardando…' : 'Registrar ajuste'}</button>
        </form>
        <div className="erp-history-list compact">{movements.slice(0, 30).map(movement => <div className="erp-history-row" key={movement.id}><span><strong>{movement.product_name} · {movement.sku}</strong><small>{new Date(movement.created_at).toLocaleString('es')} · {movement.movement_type}</small></span><strong>{movement.action === 'entrada' ? '+' : '−'}{movement.quantity} ud.</strong></div>)}</div>
      </div>}
    </div>
  </main>
}
