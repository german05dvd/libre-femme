import { useCallback, useEffect, useMemo, useState } from 'react'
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
  status: 'draft' | 'published' | 'archived'
  product_variants: Variant[]
  stock_units: number
  images: Image[]
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export default function AdminCatalogERP() {
  const { session, authorized, loading: accessLoading, signOut } = useAdminAccess()
  const [products, setProducts] = useState<Product[]>([])
  const [query, setQuery] = useState('')
  const [visibility, setVisibility] = useState<'all' | 'visible' | 'hidden'>('all')
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    if (!supabase || !authorized) return
    setLoading(true)
    setError('')
    const [productResult, variantResult, stockResult, imageResult] = await Promise.all([
      supabase.from('products').select('id,name,slug,category,description,status,updated_at').order('name'),
      supabase.from('product_variants').select('id,product_id,sku,color,size,sale_price,is_active').order('sku'),
      supabase.from('inventory_stock').select('variant_id,quantity_on_hand'),
      supabase.from('product_images').select('id,product_id,variant_id,color_hex,storage_path,position').order('position'),
    ])
    const failed = productResult.error || variantResult.error || stockResult.error || imageResult.error
    if (failed) {
      setError('No se pudo cargar el catálogo: ' + failed.message)
      setProducts([])
      setLoading(false)
      return
    }
    const variants = (variantResult.data ?? []) as Variant[]
    const stock = new Map((stockResult.data ?? []).map(row => [row.variant_id, Number(row.quantity_on_hand)]))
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
    setProducts((productResult.data ?? []).map(row => {
      const productVariants = variantsByProduct.get(row.id) ?? []
      return {
        ...row,
        status: row.status as Product['status'],
        product_variants: productVariants,
        stock_units: productVariants.reduce((sum, variant) => sum + (stock.get(variant.id) ?? 0), 0),
        images: imagesByProduct.get(row.id) ?? [],
      }
    }) as Product[])
    setLoading(false)
  }, [authorized])

  useEffect(() => { if (authorized) void Promise.resolve().then(load) }, [authorized, load])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    return products.filter(product => {
      const matchesQuery = !normalized || [
        product.name, product.category ?? '', product.slug,
        ...product.product_variants.map(variant => variant.sku),
        ...product.product_variants.map(variant => variant.color ?? ''),
      ].some(value => value.toLocaleLowerCase().includes(normalized))
      const matchesVisibility = visibility === 'all'
        || (visibility === 'visible' && product.status === 'published')
        || (visibility === 'hidden' && product.status !== 'published')
      return matchesQuery && matchesVisibility
    })
  }, [products, query, visibility])

  async function toggleVisibility(product: Product) {
    if (!supabase) return
    const nextStatus = product.status === 'published' ? 'draft' : 'published'
    setBusyId(product.id)
    setError('')
    setNotice('')
    const { error: updateError } = await supabase.from('products').update({ status: nextStatus }).eq('id', product.id)
    if (updateError) setError('No se pudo cambiar la visibilidad: ' + updateError.message)
    else {
      setProducts(current => current.map(item => item.id === product.id ? { ...item, status: nextStatus } : item))
      setNotice(nextStatus === 'published' ? 'El producto ya se muestra en la tienda.' : 'El producto se ha ocultado de la tienda. El inventario no ha cambiado.')
    }
    setBusyId('')
  }

  const imageUrl = (path: string) => supabase?.storage.from('product-images').getPublicUrl(path).data.publicUrl ?? ''
  const visibleCount = products.filter(product => product.status === 'published').length
  const hiddenCount = products.length - visibleCount

  if (accessLoading) return <main className="erp-login"><p>Comprobando acceso seguro…</p></main>
  if (!session) return <main className="erp-login"><h1>Inicia sesión</h1><p>Abre la administración para continuar.</p><a href="/admin">Ir al acceso</a></main>
  if (!authorized) return <main className="erp-login"><h1>Acceso restringido</h1><p>Esta cuenta no está habilitada para administrar el negocio.</p><button onClick={() => void signOut()}>Salir</button></main>

  return <main className="cv2-shell">
    <AdminNavigation active="catalog" email={session.user.email ?? ''} onSignOut={() => void signOut()} />
    <div className="erp-module">
      <header className="erp-module-heading">
        <div><span className="erp-eyebrow">PUBLICACIÓN · CANAL DE VENTA</span><h1>Catálogo de tienda</h1><p>Controla qué productos ve el cliente. La visibilidad es independiente de las existencias.</p></div>
        <button className="erp-button secondary" type="button" onClick={() => void load()} disabled={loading}>{loading ? 'Actualizando…' : 'Actualizar'}</button>
      </header>
      <AdminFeedback error={error} notice={notice} />
      <section className="erp-stat-strip">
        <article><span>Productos</span><strong>{products.length}</strong></article>
        <article><span>Visibles en tienda</span><strong>{visibleCount}</strong></article>
        <article><span>Ocultos</span><strong>{hiddenCount}</strong></article>
      </section>
      <section className="erp-toolbar">
        <label className="erp-search"><span>Buscar</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Producto, categoría o SKU"/></label>
        <label className="erp-filter"><span>Mostrar</span><select value={visibility} onChange={event => setVisibility(event.target.value as typeof visibility)}><option value="all">Todos</option><option value="visible">Visibles</option><option value="hidden">Ocultos</option></select></label>
        <span className="erp-result-count">{filtered.length} productos</span>
      </section>
      {loading ? <div className="erp-empty">Cargando catálogo…</div> : filtered.length === 0 ? <div className="erp-empty">No hay productos para este filtro.</div> : (
        <section className="erp-product-list" aria-label="Productos">
          {filtered.map(product => {
            const cover = product.images.find(image => image.variant_id === null && image.color_hex === null) ?? product.images[0]
            const liveVariants = product.product_variants.filter(variant => variant.is_active)
            const prices = liveVariants.map(variant => Number(variant.sale_price))
            return <article className="erp-product-row" key={product.id}>
              <div className="erp-product-image">{cover ? <img src={imageUrl(cover.storage_path)} alt={product.name} loading="lazy"/> : <span>LF</span>}</div>
              <div className="erp-product-main">
                <h2>{product.name}</h2>
                <p>{product.category || 'Sin categoría'} · {liveVariants.length} variantes activas</p>
                <small>{liveVariants.slice(0, 5).map(variant => variant.sku).join(' · ')}{liveVariants.length > 5 ? ' · +' + (liveVariants.length - 5) : ''}</small>
              </div>
              <div className="erp-product-facts">
                <span className={product.stock_units > 0 ? 'erp-pill good' : 'erp-pill neutral'}>{product.stock_units > 0 ? 'Con existencias' : 'Sin existencias'}</span>
                <strong>{prices.length ? money.format(Math.min(...prices)) : 'Sin precio'}</strong>
                <small>{product.stock_units} unidades físicas</small>
              </div>
              <div className="erp-publish-control">
                <span>{product.status === 'published' ? 'Visible en tienda' : 'Oculto'}</span>
                <button
                  type="button"
                  className={product.status === 'published' ? 'erp-toggle on' : 'erp-toggle'}
                  role="switch"
                  aria-checked={product.status === 'published'}
                  aria-label={(product.status === 'published' ? 'Ocultar ' : 'Mostrar ') + product.name}
                  disabled={busyId === product.id}
                  onClick={() => void toggleVisibility(product)}
                ><span/></button>
              </div>
            </article>
          })}
        </section>
      )}
      <p className="erp-footnote">Ocultar un producto no borra sus variantes, fotos, compras ni historial. Un producto visible puede seguir apareciendo en la tienda aunque no tenga existencias, con la disponibilidad indicada por variante.</p>
    </div>
  </main>
}
