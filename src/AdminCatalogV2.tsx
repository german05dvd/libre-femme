import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import './catalog-v2.css'

type Variant = {
  id: string
  sku: string
  size: string | null
  color: string | null
  color_hex: string | null
  sale_price: number
  is_active: boolean
}
type ProductImage = {
  id: string
  product_id: string
  variant_id: string | null
  color_hex: string | null
  storage_path: string
  alt_text: string | null
  position: number
}
type Product = {
  id: string
  name: string
  slug: string
  category: string | null
  description: string | null
  status: 'draft' | 'published' | 'archived'
  updated_at: string
  product_variants: Variant[]
  product_images: ProductImage[]
}
type ColorDraft = { name: string; hex: string }
type ImageScope = 'product' | 'color' | 'variant'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const cleanHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value) ? value : '#b78b79'

function CatalogLogin({ onSignedIn }: { onSignedIn: () => void }) {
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
    else onSignedIn()
  }

  return <main className="cv2-login">
    <a className="cv2-brand" href="/">LIBRE <i>femme</i></a>
    <span className="cv2-overline">ADMINISTRACIÓN · NUEVO CATÁLOGO</span>
    <h1>Un catálogo<br/>en orden.</h1>
    <p>Inicia sesión con tu cuenta de administración para continuar.</p>
    {!isSupabaseConfigured ? <p className="cv2-error">Supabase no está configurado en este entorno.</p> :
      <form onSubmit={submit} className="cv2-login-form">
        <label>Correo electrónico<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {error && <p className="cv2-error">{error}</p>}
        <button disabled={busy}>{busy ? 'Ingresando…' : 'Ingresar'} <span>↗</span></button>
      </form>}
    <a className="cv2-back" href="/">Volver a la tienda</a>
  </main>
}

function NewProductPanel({ onCreated, onCancel, duplicate }: {
  onCreated: () => void; onCancel: () => void; duplicate?: Product | null
}) {
  const [name, setName] = useState(duplicate ? duplicate.name + ' — copia' : '')
  const [category, setCategory] = useState(duplicate?.category ?? '')
  const [description, setDescription] = useState(duplicate?.description ?? '')
  const [sizes, setSizes] = useState(duplicate ? [...new Set(duplicate.product_variants.map(v => v.size).filter((v): v is string => Boolean(v)))].join(', ') : '')
  const [colors, setColors] = useState<ColorDraft[]>(duplicate
    ? [...new Map(duplicate.product_variants.filter(v => v.color).map(v => [v.color!.toLowerCase(), { name: v.color!, hex: cleanHex(v.color_hex ?? '') }])).values()]
    : [{ name: '', hex: '#b78b79' }])
  const [basePrice, setBasePrice] = useState(duplicate ? String(duplicate.product_variants[0]?.sale_price ?? '') : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const sizeList = useMemo(() => [...new Set(sizes.split(',').map(s => s.trim()).filter(Boolean))], [sizes])
  const colorList = colors.filter(c => c.name.trim())
  const matrix = useMemo(() => (colorList.length ? colorList : [{ name: '', hex: '#b78b79' }]).flatMap(color => (sizeList.length ? sizeList : ['']).map(size => ({ color, size }))), [colorList, sizeList])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    if (!name.trim() || !basePrice || Number(basePrice) < 0 || matrix.length === 0) {
      setError('Completa el nombre, un precio válido y al menos un color o una combinación.')
      return
    }
    setBusy(true); setError('')
    const slug = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const variants = matrix.map(({ color, size }) => ({
      color: color.name.trim() || null,
      color_hex: color.name.trim() ? color.hex : null,
      size: size || null,
      sale_price: Number(basePrice),
      is_active: true,
    }))
    const { error: createError } = await supabase.rpc('create_catalog_product', {
      p_name: name.trim(), p_slug: slug, p_category: category.trim(), p_description: description.trim(), p_variants: variants,
    })
    setBusy(false)
    if (createError) {
      setError(createError.message.includes('function') ? 'La base todavía no tiene aplicada la migración del catálogo nuevo. No se guardó ningún cambio.' : 'No se pudo crear el producto: ' + createError.message)
      return
    }
    onCreated()
  }

  return <section className="cv2-editor">
    <div className="cv2-section-head"><div><span className="cv2-overline">{duplicate ? 'DUPLICAR PRODUCTO' : 'NUEVO REGISTRO'}</span><h2>{duplicate ? 'Crear una copia' : 'Crear producto'}</h2></div><button className="cv2-quiet" type="button" onClick={onCancel}>Cerrar ×</button></div>
    <form onSubmit={submit}>
      <div className="cv2-form-grid">
        <label>Nombre del producto<input value={name} onChange={e => setName(e.target.value)} placeholder="Ej. Vestido Alba" required /></label>
        <label>Categoría<input value={category} onChange={e => setCategory(e.target.value)} placeholder="Vestidos, tops…" /></label>
        <label className="cv2-wide">Descripción<textarea value={description} onChange={e => setDescription(e.target.value)} rows={3} placeholder="Detalles del producto" /></label>
        <label className="cv2-wide">Tallas <span className="cv2-hint">Separadas por coma. Déjalo vacío si el producto no usa tallas.</span><input value={sizes} onChange={e => setSizes(e.target.value)} placeholder="XS, S, M, L, XL" /></label>
      </div>
      <div className="cv2-colors-head"><div><h3>Colores</h3><p>Agrega cada color y su tono de referencia.</p></div><button type="button" className="cv2-outline" onClick={() => setColors([...colors, { name: '', hex: '#b78b79' }])}>+ Añadir color</button></div>
      <div className="cv2-color-list">{colors.map((color, index) => <div className="cv2-color-row" key={index}>
        <input aria-label="Nombre del color" placeholder="Nombre del color" value={color.name} onChange={e => setColors(colors.map((c, i) => i === index ? { ...c, name: e.target.value } : c))}/>
        <input aria-label="Tono del color" type="color" value={cleanHex(color.hex)} onChange={e => setColors(colors.map((c, i) => i === index ? { ...c, hex: e.target.value } : c))}/>
        {colors.length > 1 && <button type="button" className="cv2-remove" onClick={() => setColors(colors.filter((_, i) => i !== index))}>Quitar</button>}
      </div>)}</div>
      <div className="cv2-price-row"><label>Precio de venta por variante (USD)<input type="number" min="0" step="0.01" value={basePrice} onChange={e => setBasePrice(e.target.value)} placeholder="38.00" required/></label><p>Este precio se asigna inicialmente a todas las combinaciones. Podrás diferenciarlos después.</p></div>
      <div className="cv2-matrix">
        <div className="cv2-matrix-title"><h3>Vista previa de variantes</h3><span>{matrix.length} combinaciones</span></div>
        {matrix.length ? <div className="cv2-matrix-list">{matrix.map((item, i) => <div key={i}><span className="cv2-swatch" style={{ background: item.color.hex }}/><span>{item.color.name}</span><span>{item.size || 'Talla única'}</span><small>SKU automático al guardar</small></div>)}</div> : <p className="cv2-hint">Añade al menos un color para generar variantes.</p>}
      </div>
      {error && <p className="cv2-error">{error}</p>}
      <div className="cv2-editor-actions"><button className="cv2-primary" disabled={busy || !matrix.length}>{busy ? 'Creando…' : 'Crear producto en borrador'} <span>↗</span></button><p>Los SKU los asigna el servidor. El producto queda como borrador y no se publica automáticamente.</p></div>
    </form>
  </section>
}

function CatalogWorkspace({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [products, setProducts] = useState<Product[]>([])
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [selected, setSelected] = useState<Product | null>(null)
  const [creating, setCreating] = useState(false)
  const [duplicate, setDuplicate] = useState<Product | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [variantPrices, setVariantPrices] = useState<Record<string, string>>({})
  const [variantEdits, setVariantEdits] = useState<Record<string, { color: string; colorHex: string; size: string }>>({})
  const [newVariantColor, setNewVariantColor] = useState('')
  const [newVariantSize, setNewVariantSize] = useState('')
  const [newVariantPrice, setNewVariantPrice] = useState('')
  const [imageScope, setImageScope] = useState<ImageScope>('product')
  const [imageColor, setImageColor] = useState('')
  const [imageVariant, setImageVariant] = useState('')
  const [imageFiles, setImageFiles] = useState<File[]>([])

  const load = useCallback(async () => {
    if (!supabase) return
    setLoading(true); setError('')
    const { data, error: loadError } = await supabase.from('products')
      .select('id,name,slug,category,description,status,updated_at,product_variants(id,sku,size,color,color_hex,sale_price,is_active),product_images(id,product_id,variant_id,color_hex,storage_path,alt_text,position)')
      .order('updated_at', { ascending: false })
    if (loadError) setError('No se pudo cargar el catálogo: ' + loadError.message)
    else {
      const rows = (data ?? []) as Product[]
      setProducts(rows)
      setSelected(current => current ? rows.find(product => product.id === current.id) ?? current : null)
    }
    setLoading(false)
  }, [])

  useEffect(() => { void Promise.resolve().then(load) }, [load])

  const filtered = useMemo(() => products.filter(p => {
    const q = query.trim().toLowerCase()
    const matches = !q || [p.name, p.category ?? '', ...p.product_variants.map(v => v.sku), ...p.product_variants.map(v => v.color ?? '')].some(v => v.toLowerCase().includes(q))
    return matches && (status === 'all' || p.status === status)
  }), [products, query, status])

  async function changeStatus(product: Product, next: Product['status']) {
    if (!supabase) return
    setSaving(true); setError(''); setNotice('')
    const { error: updateError } = await supabase.from('products').update({ status: next }).eq('id', product.id)
    if (updateError) setError(updateError.message)
    else { setNotice(next === 'published' ? 'Producto publicado.' : next === 'archived' ? 'Producto archivado.' : 'Producto devuelto a borrador.'); setSelected({ ...product, status: next }); await load() }
    setSaving(false)
  }

  async function saveDetails(event: FormEvent) {
    event.preventDefault()
    if (!supabase || !selected) return
    setSaving(true); setError(''); setNotice('')
    const { error: updateError } = await supabase.from('products').update({
      name: selected.name.trim(), category: selected.category?.trim() || null, description: selected.description?.trim() || null,
    }).eq('id', selected.id)
    if (updateError) setError(updateError.message)
    else { setNotice('Datos del producto actualizados.'); await load(); setSelected(null) }
    setSaving(false)
  }

  async function saveVariant(variant: Variant, activeOverride?: boolean) {
    if (!supabase) return
    const rawPrice = variantPrices[variant.id] ?? String(variant.sale_price)
    const price = Number(rawPrice)
    if (!Number.isFinite(price) || price < 0) { setError('Introduce un precio válido en USD.'); return }
    setSaving(true); setError(''); setNotice('')
    const edit = variantEdits[variant.id] ?? { color: variant.color ?? '', size: variant.size ?? '' }
    const { error: saveError } = await supabase.rpc('update_catalog_variant', {
      p_variant_id: variant.id,
      p_color: edit.color.trim() || null,
      p_color_hex: edit.color.trim() ? edit.colorHex : null,
      p_size: edit.size.trim() || null,
      p_sale_price: price,
      p_is_active: activeOverride ?? variant.is_active,
    })
    if (saveError) setError('No se pudo actualizar la variante: ' + saveError.message)
    else { setNotice('Precio actualizado.'); await load() }
    setSaving(false)
  }

  async function addVariant(event: FormEvent) {
    event.preventDefault()
    if (!supabase || !selected) return
    if (!newVariantColor.trim() && !newVariantSize.trim()) { setError('Indica un color, una talla o ambos.'); return }
    const price = Number(newVariantPrice)
    if (!Number.isFinite(price) || price < 0) { setError('Introduce un precio válido en USD.'); return }
    setSaving(true); setError(''); setNotice('')
    const { error: addError } = await supabase.rpc('add_catalog_variant', {
      p_product_id: selected.id,
      p_color: newVariantColor.trim() || null,
      p_color_hex: null,
      p_size: newVariantSize.trim() || null,
      p_sale_price: price,
    })
    if (addError) setError('No se pudo añadir la variante: ' + addError.message)
    else {
      setNotice('Variante añadida con SKU generado por el servidor.')
      setNewVariantColor(''); setNewVariantSize('')
      await load()
    }
    setSaving(false)
  }

  async function uploadImages() {
    if (!supabase || !selected || imageFiles.length === 0) return
    setSaving(true); setError(''); setNotice('')
    let position = Math.max(-1, ...selected.product_images.map(i => i.position)) + 1
    let done = 0
    for (const file of imageFiles) {
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type) || file.size > 10 * 1024 * 1024) {
        setError(file.name + ': usa JPEG, PNG, WebP o AVIF de máximo 10 MB.')
        break
      }
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
      const path = selected.id + '/' + crypto.randomUUID() + '.' + ext
      const { error: storageError } = await supabase.storage.from('product-images').upload(path, file, { contentType: file.type, upsert: false })
      if (storageError) { setError('No se pudo subir ' + file.name + ': ' + storageError.message); break }
      const chosenVariant = imageScope === 'variant' ? imageVariant : null
      const chosenColor = imageScope === 'color' ? imageColor : null
      const { error: recordError } = await supabase.from('product_images').insert({
        product_id: selected.id, variant_id: chosenVariant || null, color_hex: chosenColor || null,
        storage_path: path, alt_text: selected.name, position,
      })
      if (recordError) {
        await supabase.storage.from('product-images').remove([path])
        setError('El archivo se subió, pero no se pudo vincular a la variante/foto: ' + recordError.message)
        break
      }
      done++; position++
    }
    setImageFiles([])
    setSaving(false)
    if (done) { setNotice(done + ' fotografía(s) añadida(s).'); await load() }
  }

  async function removeImage(image: ProductImage) {
    if (!supabase || !selected || !window.confirm('¿Eliminar esta fotografía?')) return
    setSaving(true); setError(''); setNotice('')
    const { error: rowError } = await supabase.from('product_images').delete().eq('id', image.id)
    if (rowError) {
      setError('No se pudo quitar la fotografía del catálogo: ' + rowError.message)
      setSaving(false)
      return
    }
    const { error: storageError } = await supabase.storage.from('product-images').remove([image.storage_path])
    if (storageError) setError('La fotografía ya no está vinculada al catálogo, pero quedó un archivo pendiente de limpieza: ' + storageError.message)
    else setNotice('Fotografía eliminada.')
    await load()
    setSaving(false)
  }

  const imageUrl = (path: string) => supabase?.storage.from('product-images').getPublicUrl(path).data.publicUrl ?? ''

  return <main className="cv2-shell">
    <aside className="cv2-sidebar">
      <a className="cv2-brand" href="/">LIBRE <i>femme</i></a>
      <span className="cv2-side-label">ESPACIO DE TRABAJO</span>
      <div className="cv2-side-active"><span>◈</span> Catálogo</div>
      <a className="cv2-side-link" href="/admin/entries-v1">↳ Entradas</a>
      <a className="cv2-side-link" href="/admin/sales-inventory-v1">↳ Ventas e inventario</a>
      <a className="cv2-side-link" href="/admin/finance-v1">↳ Finanzas</a>
      <div className="cv2-side-note">Nueva administración<br/>Fase 2 · Catálogo</div>
      <button className="cv2-signout" onClick={onSignOut}>Cerrar sesión</button>
    </aside>
    <section className="cv2-main">
      <header className="cv2-topbar"><div><span className="cv2-overline">LIBRE FEMME · ADMIN</span><h1>Catálogo</h1><p>Productos, variantes e imágenes en un solo lugar.</p></div><div className="cv2-user">{email}</div></header>
      {(error || notice) && <div className={error ? 'cv2-alert cv2-alert-error' : 'cv2-alert'}>{error || notice}</div>}
      {creating && <NewProductPanel onCancel={() => { setCreating(false); setDuplicate(null) }} onCreated={async () => { setCreating(false); setDuplicate(null); setNotice('Producto creado. El servidor asignó los SKU.'); await load() }} duplicate={duplicate}/>}
      <div className="cv2-toolbar"><div className="cv2-search"><span>⌕</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar producto, color o SKU…"/></div><select value={status} onChange={e => setStatus(e.target.value)}><option value="all">Todos los estados</option><option value="draft">Borradores</option><option value="published">Publicados</option><option value="archived">Archivados</option></select><button className="cv2-primary" onClick={() => { setSelected(null); setDuplicate(null); setCreating(true) }}>+ Nuevo producto</button></div>
      <div className="cv2-list-head"><span>{filtered.length} PRODUCTOS</span><span>ESTADO · VARIANTES · PRECIO</span></div>
      {loading ? <p className="cv2-empty">Cargando catálogo…</p> : filtered.length === 0 ? <p className="cv2-empty">No encontramos productos con esos filtros.</p> : <div className="cv2-product-list">
        {filtered.map(product => {
          const variants = product.product_variants ?? []
          const cover = [...(product.product_images ?? [])].sort((a,b) => a.position-b.position)[0]
          const prices = variants.map(v => Number(v.sale_price)).filter(Number.isFinite)
          return <article className="cv2-product-row" key={product.id}>
            <div className="cv2-product-visual">{cover ? <img src={imageUrl(cover.storage_path)} alt={product.name}/> : <span>LF</span>}</div>
            <div className="cv2-product-info"><h2>{product.name}</h2><p>{product.category || 'Sin categoría'} · {variants.length} variantes</p><small>{variants.slice(0, 4).map(v => v.sku).join(' · ')}{variants.length > 4 ? ' · +' + (variants.length - 4) : ''}</small></div>
            <div className="cv2-product-meta"><span className={'cv2-status cv2-status-' + product.status}>{product.status === 'published' ? 'Publicado' : product.status === 'archived' ? 'Archivado' : 'Borrador'}</span><strong>{prices.length ? money.format(Math.min(...prices)) : 'Sin precio'}</strong></div>
            <div className="cv2-row-actions"><button onClick={() => { setSelected(product); setCreating(false); setImageScope('product'); setImageColor(''); setImageVariant(''); setImageFiles([]) }}>Abrir</button><button onClick={() => { setSelected(null); setDuplicate(product); setCreating(true) }}>Duplicar</button></div>
          </article>
        })}
      </div>}
      {selected && <section className="cv2-detail">
        <div className="cv2-section-head"><div><span className="cv2-overline">DETALLE DEL PRODUCTO</span><h2>{selected.name}</h2></div><button className="cv2-quiet" onClick={() => setSelected(null)}>Cerrar ×</button></div>
        <form className="cv2-form-grid" onSubmit={saveDetails}>
          <label>Nombre<input value={selected.name} onChange={e => setSelected({ ...selected, name: e.target.value })} required/></label>
          <label>Categoría<input value={selected.category ?? ''} onChange={e => setSelected({ ...selected, category: e.target.value })}/></label>
          <label className="cv2-wide">Descripción<textarea rows={3} value={selected.description ?? ''} onChange={e => setSelected({ ...selected, description: e.target.value })}/></label>
          <div className="cv2-wide"><button className="cv2-primary" disabled={saving}>Guardar datos</button></div>
        </form>
        <div className="cv2-detail-block"><div className="cv2-colors-head"><div><h3>Variantes</h3><p>Los SKU son permanentes y no se editan desde el panel.</p></div></div>
          <div className="cv2-variant-table">{selected.product_variants.map(v => {
            const edit = variantEdits[v.id] ?? { color: v.color ?? '', colorHex: cleanHex(v.color_hex ?? ''), size: v.size ?? '' }
            return <div key={v.id}>
              <span className="cv2-swatch" style={{ background: cleanHex(v.color_hex ?? '') }}/>
              <input className="cv2-variant-attribute" aria-label={'Color ' + v.sku} placeholder="Color" value={edit.color} onChange={e => setVariantEdits(current => ({ ...current, [v.id]: { ...edit, color: e.target.value } }))}/>
              <input className="cv2-variant-color" aria-label={'Tono ' + v.sku} type="color" value={edit.colorHex} onChange={e => setVariantEdits(current => ({ ...current, [v.id]: { ...edit, colorHex: e.target.value } }))}/>
              <input className="cv2-variant-attribute" aria-label={'Talla ' + v.sku} placeholder="Talla" value={edit.size} onChange={e => setVariantEdits(current => ({ ...current, [v.id]: { ...edit, size: e.target.value } }))}/>
              <code>{v.sku}</code>
              <input className="cv2-variant-price" aria-label={'Precio USD ' + v.sku} type="number" min="0" step="0.01" value={variantPrices[v.id] ?? String(v.sale_price)} onChange={e => setVariantPrices(current => ({ ...current, [v.id]: e.target.value }))}/>
              <button className="cv2-variant-save" type="button" disabled={saving} onClick={() => void saveVariant(v)}>Guardar</button>
              <button className="cv2-variant-save" type="button" disabled={saving} onClick={() => void saveVariant(v, !v.is_active)}>{v.is_active ? 'Desactivar' : 'Activar'}</button>
              <small>{v.is_active ? 'Activa' : 'Inactiva'}</small>
            </div>
          })}</div>
          <form className="cv2-add-variant" onSubmit={addVariant}>
            <strong>Añadir variante</strong>
            <input aria-label="Color de nueva variante" placeholder="Color (opcional)" value={newVariantColor} onChange={e => setNewVariantColor(e.target.value)}/>
            <input aria-label="Talla de nueva variante" placeholder="Talla (opcional)" value={newVariantSize} onChange={e => setNewVariantSize(e.target.value)}/>
            <label>Precio USD<input aria-label="Precio de nueva variante" type="number" min="0" step="0.01" value={newVariantPrice} onChange={e => setNewVariantPrice(e.target.value)} required/></label>
            <button className="cv2-outline" type="submit" disabled={saving}>+ Añadir variante</button>
            <small>El servidor asigna un SKU nuevo. Las variantes existentes no se eliminan.</small>
          </form>
        </div>
        <div className="cv2-detail-block"><div className="cv2-colors-head"><div><h3>Fotografías</h3><p>Generales, compartidas por color o específicas de un SKU.</p></div></div>
          <div className="cv2-image-controls"><label>Alcance<select value={imageScope} onChange={e => setImageScope(e.target.value as ImageScope)}><option value="product">General del producto</option><option value="color">Compartida por color</option><option value="variant">Variante / SKU</option></select></label>
            {imageScope === 'color' && <label>Color<select value={imageColor} onChange={e => setImageColor(e.target.value)}><option value="">Seleccionar color</option>{[...new Map(selected.product_variants.filter(v => v.color_hex).map(v => [v.color_hex!, { hex:v.color_hex!, name:v.color || v.color_hex! }])).values()].map(c => <option key={c.hex} value={c.hex}>{c.name}</option>)}</select></label>}
            {imageScope === 'variant' && <label>Variante<select value={imageVariant} onChange={e => setImageVariant(e.target.value)}><option value="">Seleccionar SKU</option>{selected.product_variants.map(v => <option key={v.id} value={v.id}>{v.sku} · {v.color || ''} {v.size || ''}</option>)}</select></label>}
          </div>
          <div className="cv2-upload"><input type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple onChange={e => setImageFiles(Array.from(e.target.files ?? []))}/><button className="cv2-outline" disabled={saving || !imageFiles.length || (imageScope === 'color' && !imageColor) || (imageScope === 'variant' && !imageVariant)} onClick={() => void uploadImages()}>Subir {imageFiles.length || ''} foto(s)</button><small>JPEG, PNG, WebP o AVIF · máximo 10 MB por archivo.</small></div>
          <div className="cv2-gallery">{selected.product_images.map(image => <figure key={image.id}><img src={imageUrl(image.storage_path)} alt={image.alt_text || selected.name}/><figcaption>{image.variant_id ? 'SKU: ' + (selected.product_variants.find(v => v.id === image.variant_id)?.sku ?? 'variante') : image.color_hex ? 'Color ' + image.color_hex : 'General'}<button onClick={() => void removeImage(image)} disabled={saving}>Eliminar</button></figcaption></figure>)}</div>
        </div>
        <div className="cv2-detail-actions"><span>Publicación: {selected.status === 'published' ? 'Visible en tienda' : selected.status === 'archived' ? 'Archivado' : 'Borrador'}</span>{selected.status !== 'published' ? <button className="cv2-primary" disabled={saving || !selected.product_variants.some(v => v.is_active)} onClick={() => void changeStatus(selected, 'published')}>Publicar producto ↗</button> : <button className="cv2-outline" disabled={saving} onClick={() => void changeStatus(selected, 'draft')}>Retirar de la tienda</button>}{selected.status !== 'archived' && <button className="cv2-remove" disabled={saving} onClick={() => void changeStatus(selected, 'archived')}>Archivar</button>}</div>
      </section>}
    </section>
  </main>
}

export default function AdminCatalogV2() {
  const [session, setSession] = useState<Session | null>(null)
  const [authorized, setAuthorized] = useState(false)
  const [checking, setChecking] = useState(Boolean(supabase))

  const check = useCallback(async (current: Session | null) => {
    setSession(current)
    if (!current || !supabase) { setAuthorized(false); setChecking(false); return }
    const { data, error } = await supabase.from('profiles').select('role').eq('id', current.user.id).maybeSingle()
    setAuthorized(!error && data?.role === 'admin')
    setChecking(false)
  }, [])

  useEffect(() => {
    if (!supabase) return
    let alive = true
    void supabase.auth.getSession().then(({ data }) => { if (alive) void check(data.session) })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => { if (alive) void check(next) })
    return () => { alive = false; listener.subscription.unsubscribe() }
  }, [check])

  async function signOut() {
    if (supabase) await supabase.auth.signOut()
    setSession(null); setAuthorized(false)
  }

  if (checking) return <main className="cv2-login"><span className="cv2-overline">LIBRE FEMME</span><p>Comprobando acceso…</p></main>
  if (!session) return <CatalogLogin onSignedIn={() => { void supabase?.auth.getSession().then(({ data }) => void check(data.session)) }}/>
  if (!authorized) return <main className="cv2-login"><span className="cv2-overline">ACCESO RESTRINGIDO</span><h1>Cuenta sin permisos.</h1><p>Esta cuenta no está habilitada como administradora.</p><button className="cv2-primary" onClick={() => void signOut()}>Cerrar sesión</button></main>
  return <CatalogWorkspace email={session.user.email ?? ''} onSignOut={() => void signOut()}/>
}
