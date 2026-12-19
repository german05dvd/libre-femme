import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import { parseCsv, parseXlsx, readZipFiles } from './lib/entry-import'
import './entries-v1.css'

type Variant = {
  id: string; sku: string; size: string | null; color: string | null; color_hex: string | null
  sale_price: number; weight_lb: number | null; products: { id: string; name: string } | null
}
type Supplier = { id: string; name: string; is_active: boolean }
type EntryLine = {
  variantId: string; sku: string; productId: string; productName: string
  color: string | null; colorHex: string | null; size: string | null; weight: number | null
  quantity: string; unitCost: string; salePrice: string
}
type ExpenseDraft = { id: string; category: 'agency' | 'freight' | 'customs' | 'other'; description: string; amount: string; method: 'purchase_value' | 'weight' | 'quantity' }
type PurchaseHistory = {
  id: string; reference: string | null; supplier_id: string | null; status: 'draft' | 'ordered' | 'received' | 'cancelled'
  purchase_date: string; notes: string | null; suppliers: { name: string } | null
  purchase_items: { id: string; variant_id: string; quantity: number; unit_cost: number; unit_sale_price_usd: number | null; allocated_cost_usd: number; product_variants: { sku: string; products: { name: string } | null } | null }[]
  purchase_expenses: { id: string; category: ExpenseDraft['category']; description: string; amount_usd: number; allocation_method: ExpenseDraft['method'] }[]
}
type PhotoDraft = { name: string; sku: string; variantId: string; productId: string; blob: Blob; sequence: number }

const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0))
const localDate = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-') }
const makeExpense = (): ExpenseDraft => ({ id: crypto.randomUUID(), category: 'freight', description: '', amount: '', method: 'weight' })
const normalizeImportNumber = (value: string) => {
  const raw=value.trim().replace(/\s/g,'')
  if(raw.includes(',')&&!raw.includes('.')) return raw.replace(',','.')
  if(raw.includes(',')&&raw.includes('.')) return raw.lastIndexOf(',')>raw.lastIndexOf('.')?raw.replace(/\./g,'').replace(',','.'):raw.replace(/,/g,'')
  return raw
}
const cleanNumber = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0

function EntriesLogin({ onSignedIn }: { onSignedIn: () => void }) {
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
  return <main className="ev1-login">
    <a className="ev1-brand" href="/">LIBRE <i>femme</i></a>
    <span className="ev1-kicker">ADMINISTRACIÓN · ENTRADAS</span>
    <h1>Registrar<br/>mercancía.</h1>
    <p>Inicia sesión con tu cuenta de administración para continuar.</p>
    {!isSupabaseConfigured ? <p className="ev1-error">Supabase no está configurado en este entorno.</p> :
      <form onSubmit={submit}><label>Correo electrónico<input type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required/></label>
      <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
      {error && <p className="ev1-error">{error}</p>}<button disabled={busy}>{busy?'Ingresando…':'Ingresar ↗'}</button></form>}
    <a href="/admin/catalog-v2">Volver al catálogo</a>
  </main>
}

function EntriesWorkspace({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [variants, setVariants] = useState<Variant[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [history, setHistory] = useState<PurchaseHistory[]>([])
  const [images, setImages] = useState<{ product_id: string; variant_id: string | null; storage_path: string; position: number }[]>([])
  const [query, setQuery] = useState('')
  const [sizeToSelect, setSizeToSelect] = useState('')
  const [selectedVariants, setSelectedVariants] = useState<string[]>([])
  const [lines, setLines] = useState<EntryLine[]>([])
  const [expenses, setExpenses] = useState<ExpenseDraft[]>([])
  const [supplierId, setSupplierId] = useState('')
  const [reference, setReference] = useState('')
  const [purchaseDate, setPurchaseDate] = useState(localDate())
  const [notes, setNotes] = useState('')
  const [purchaseId, setPurchaseId] = useState<string | null>(null)
  const [purchaseStatus, setPurchaseStatus] = useState<'draft'|'ordered'|'received'|'cancelled'>('draft')
  const [initialRequestId] = useState(() => crypto.randomUUID())
  const requestIdRef = useRef<string>(initialRequestId)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [importSummary, setImportSummary] = useState('')
  const [photoPreview, setPhotoPreview] = useState<PhotoDraft[]>([])
  const [photoErrors, setPhotoErrors] = useState<string[]>([])
  const [photoBusy, setPhotoBusy] = useState(false)

  const load = useCallback(async () => {
    if (!supabase) return
    const [v, s, h, im] = await Promise.all([
      supabase.from('product_variants').select('id,sku,size,color,color_hex,sale_price,weight_lb,products(id,name)').eq('is_active', true).order('sku'),
      supabase.from('suppliers').select('id,name,is_active').eq('is_active', true).order('name'),
      supabase.from('purchases').select('id,reference,status,purchase_date,notes,supplier_id,suppliers(name),purchase_items(id,variant_id,quantity,unit_cost,unit_sale_price_usd,allocated_cost_usd,product_variants(sku,products(name))),purchase_expenses(id,category,description,amount_usd,allocation_method)').order('created_at', { ascending: false }).limit(30),
      supabase.from('product_images').select('product_id,variant_id,storage_path,position').order('position'),
    ])
    const firstError = v.error || s.error || h.error || im.error
    if (firstError) setError('No se pudieron cargar los datos de entradas: ' + firstError.message)
    else {
      setVariants((v.data ?? []) as unknown as Variant[])
      setSuppliers((s.data ?? []) as Supplier[])
      setHistory((h.data ?? []) as unknown as PurchaseHistory[])
      setImages((im.data ?? []) as typeof images)
      setError('')
    }
    setLoading(false)
  }, [])

  useEffect(() => { void Promise.resolve().then(load) }, [load])

  const grouped = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    const map = new Map<string, { id: string; name: string; variants: Variant[] }>()
    for (const variant of variants) {
      const product = variant.products
      if (!product) continue
      const match = !normalized || [product.name, variant.sku, variant.color ?? '', variant.size ?? ''].some(value => value.toLowerCase().includes(normalized))
      if (!match) continue
      const group = map.get(product.id) ?? { id: product.id, name: product.name, variants: [] }
      group.variants.push(variant); map.set(product.id, group)
    }
    return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name))
  }, [variants, query])

  const merchandiseTotal = lines.reduce((sum,line)=>sum + (Number(line.quantity)||0)*(Number(line.unitCost)||0),0)
  const expensesTotal = expenses.reduce((sum,item)=>sum+(Number(item.amount)||0),0)
  const unitsTotal = lines.reduce((sum,line)=>sum+(Number(line.quantity)||0),0)
  const lineValid = (line: EntryLine) => Number.isInteger(Number(line.quantity)) && Number(line.quantity)>0 && cleanNumber(line.unitCost) && cleanNumber(line.salePrice)
  const canSave = lines.length>0 && lines.every(lineValid) && expenses.every(e=>Boolean(e.description.trim()) && cleanNumber(e.amount))
  const productImage = (productId: string) => {
    const candidate = images.find(item=>item.product_id===productId && !item.variant_id)
      ?? images.find(item=>item.product_id===productId)
    return candidate && supabase ? supabase.storage.from('product-images').getPublicUrl(candidate.storage_path).data.publicUrl : ''
  }

  function toggleVariant(id: string) {
    setSelectedVariants(current=>current.includes(id)?current.filter(value=>value!==id):[...current,id])
  }
  function toggleVariantSet(ids: string[]) {
    const all = ids.length > 0 && ids.every(id=>selectedVariants.includes(id))
    setSelectedVariants(current=>all?current.filter(id=>!ids.includes(id)):[...new Set([...current,...ids])])
  }
  function toggleProduct(group: { variants: Variant[] }) { toggleVariantSet(group.variants.map(v=>v.id)) }
  function colorGroupsFor(items: Variant[]) {
    const map = new Map<string,{label:string;variants:Variant[]}>()
    for (const variant of items) {
      const key = (variant.color ?? '').toLowerCase()
      const group = map.get(key) ?? {label:variant.color ?? 'Sin color',variants:[]}
      group.variants.push(variant);map.set(key,group)
    }
    return [...map.values()]
  }
  function toggleSizeSelection() {
    if (!sizeToSelect) return
    toggleVariantSet(variants.filter(v=>v.size===sizeToSelect).map(v=>v.id))
  }
  function addSelected() {
    const byId = new Map(lines.map(line=>[line.variantId,line]))
    for (const id of selectedVariants) {
      const variant = variants.find(item=>item.id===id)
      if (!variant || byId.has(id) || !variant.products) continue
      byId.set(id,{
        variantId:variant.id,sku:variant.sku,productId:variant.products.id,productName:variant.products.name,
        color:variant.color,colorHex:variant.color_hex,size:variant.size,weight:variant.weight_lb,
        quantity:'1',unitCost:'',salePrice:String(variant.sale_price),
      })
    }
    setLines([...byId.values()])
    setNotice(selectedVariants.length ? 'Variantes añadidas a la entrada. La selección permanece abierta para seguir agregando productos.' : '')
  }
  function updateLine(id: string, field: 'quantity'|'unitCost'|'salePrice', value: string) {
    setLines(current=>current.map(line=>line.variantId===id?{...line,[field]:value}:line))
  }
  function updateExpense<K extends keyof ExpenseDraft>(id: string, field: K, value: ExpenseDraft[K]) {
    setExpenses(current=>current.map(item=>item.id===id?{...item,[field]:value}:item))
  }
  function resetEntry() {
    setLines([]);setExpenses([]);setSupplierId('');setReference('');setPurchaseDate(localDate());setNotes('')
    setPurchaseId(null);setPurchaseStatus('draft');setSelectedVariants([]);setPhotoPreview([]);setPhotoErrors([])
    requestIdRef.current=crypto.randomUUID();setNotice('Nueva entrada preparada.');setError('')
  }

  async function saveDraft(): Promise<string | null> {
    if (!supabase) return null
    if (!canSave) { setError('Revisa las cantidades, costes, precios y gastos antes de guardar.'); return null }
    setBusy('save');setError('');setNotice('')
    const payloadItems=lines.map(line=>({variant_id:line.variantId,quantity:Number(line.quantity),unit_cost:Number(line.unitCost),unit_sale_price:Number(line.salePrice)}))
    const payloadExpenses=expenses.map(item=>({category:item.category,description:item.description.trim(),amount_usd:Number(item.amount),allocation_method:item.method}))
    const {data,error:saveError}=await supabase.rpc('save_purchase_entry',{
      p_purchase_id:purchaseId,p_request_id:purchaseId?null:requestIdRef.current,p_supplier_id:supplierId||null,
      p_reference:reference.trim()||null,p_purchase_date:purchaseDate,p_notes:notes.trim()||null,
      p_items:payloadItems,p_expenses:payloadExpenses,
    })
    setBusy('')
    if(saveError||!data){setError('No se pudo guardar la entrada: '+(saveError?.message??'Respuesta vacía'));return null}
    setPurchaseId(data as string);setPurchaseStatus(purchaseStatus==='ordered'?'ordered':'draft')
    setNotice('Borrador guardado de forma segura.');requestIdRef.current=''
    await load()
    return data as string
  }

  async function confirmReceipt() {
    if (!supabase) return
    if (!window.confirm('¿Confirmas que la mercancía llegó y que las cantidades, costes y precios son correctos? Esta operación actualizará precios, stock, costes FIFO e historial de forma atómica.')) return
    const id=await saveDraft()
    if(!id)return
    setBusy('confirm');setError('');setNotice('')
    const {error:confirmError}=await supabase.rpc('confirm_purchase_receipt',{p_purchase_id:id})
    setBusy('')
    if(confirmError){setError('No se confirmó la recepción. No se aplicó ningún cambio parcial: '+confirmError.message);return}
    setPurchaseStatus('received');setNotice('Recepción confirmada. Se actualizaron precios, stock, costes e historial.');await load()
  }

  async function openHistory(entry: PurchaseHistory) {
    if (!['draft','ordered'].includes(entry.status)) return
    const ids=entry.purchase_items.map(item=>item.variant_id)
    if(!ids.length){setError('Esta entrada todavía no tiene líneas de variantes.');return}
    const {data:variantData}=await supabase!.from('product_variants').select('id,sku,size,color,color_hex,sale_price,weight_lb,products(id,name)').in('id',ids)
    const variantMap=new Map(((variantData??[]) as unknown as Variant[]).map(v=>[v.id,v]))
    setLines(entry.purchase_items.flatMap(item=>{
      const v=variantMap.get(item.variant_id);if(!v?.products)return []
      return [{variantId:v.id,sku:v.sku,productId:v.products.id,productName:v.products.name,color:v.color,colorHex:v.color_hex,size:v.size,weight:v.weight_lb,quantity:String(item.quantity),unitCost:String(item.unit_cost),salePrice:String(item.unit_sale_price_usd??v.sale_price)}]
    }))
    setExpenses(entry.purchase_expenses.map(item=>({id:item.id,category:item.category,description:item.description,amount:String(item.amount_usd),method:item.allocation_method})))
    setSupplierId(entry.supplier_id??'');setReference(entry.reference??'');setPurchaseDate(entry.purchase_date);setNotes(entry.notes??'')
    setPurchaseId(entry.id);setPurchaseStatus(entry.status);setNotice('Borrador cargado para continuar editando.');setError('');setShowHistory(false)
  }

  async function importSheet(file: File) {
    setBusy('import');setError('');setImportSummary('')
    try {
      const data=file.name.toLowerCase().endsWith('.xlsx')?await parseXlsx(file):parseCsv(await file.text())
      const index=(aliases:string[])=>data.headers.findIndex(header=>aliases.includes(header.replace(/\s+/g,'_')))
      const skuIndex=index(['sku','codigo','código'])
      const qtyIndex=index(['quantity','cantidad','qty'])
      const costIndex=index(['unit_cost_usd','unit_cost','coste_unitario','costo_unitario','cost'])
      const priceIndex=index(['sale_price_usd','sale_price','precio_venta','precio'])
      if([skuIndex,qtyIndex,costIndex].some(i=>i<0))throw new Error('La plantilla necesita las columnas SKU, quantity y unit_cost_usd. La columna sale_price_usd es opcional.')
      const problems:string[]=[];let imported=0
      const next=new Map(lines.map(line=>[line.variantId,line]));const seen=new Set<string>()
      for(let row=0;row<data.rows.length;row++){
        const values=data.rows[row];const sku=(values[skuIndex]??'').trim()
        const variant=variants.find(v=>v.sku.toLowerCase()===sku.toLowerCase())
        const qty=normalizeImportNumber(values[qtyIndex]??''),cost=normalizeImportNumber(values[costIndex]??''),price=priceIndex<0?'':normalizeImportNumber(values[priceIndex]??'')
        if(seen.has(sku.toLowerCase())){problems.push('Fila '+(row+2)+': SKU repetido en el archivo ('+sku+').');continue}
        seen.add(sku.toLowerCase())
        if(!variant?.products){problems.push('Fila '+(row+2)+': SKU no encontrado ('+sku+').');continue}
        if(!Number.isInteger(Number(qty))||Number(qty)<=0||!cleanNumber(cost)||(price.trim()!==''&&!cleanNumber(price))){problems.push('Fila '+(row+2)+': cantidad, coste o precio no válido.');continue}
        next.set(variant.id,{variantId:variant.id,sku:variant.sku,productId:variant.products.id,productName:variant.products.name,color:variant.color,colorHex:variant.color_hex,size:variant.size,weight:variant.weight_lb,quantity:qty,unitCost:cost,salePrice:price.trim()||String(variant.sale_price)})
        imported++
      }
      setLines([...next.values()])
      setImportSummary(imported+' línea(s) importada(s) o actualizada(s). '+problems.length+' fila(s) requieren corrección.')
      if(problems.length)setError(problems.slice(0,8).join(' '))
    }catch(e){setError(e instanceof Error?e.message:'No se pudo leer el archivo.')}
    setBusy('')
  }

  async function previewPhotoZip(file: File) {
    setBusy('photos-preview');setPhotoErrors([]);setPhotoPreview([])
    try{
      const files=await readZipFiles(file)
      const next:PhotoDraft[]=[];const problems:string[]=[]
      for(const item of files){
        const basename=item.name.split('/').pop()??item.name
        const match=basename.match(/^(.*)__([0-9]+)\.(jpe?g|png|webp|avif)$/i)??basename.match(/^(.*)\.(jpe?g|png|webp|avif)$/i)
        if(!match)continue
        const sku=match[1].trim().toLowerCase()
        const variant=variants.find(v=>v.sku.toLowerCase()===sku)
        if(!variant?.products){problems.push(basename+': SKU no encontrado.');continue}
        if(item.blob.size===0||item.blob.size>25*1024*1024){problems.push(basename+': tamaño vacío o superior a 25 MB.');continue}
        const ext=(match[3]??match[2]).toLowerCase()
        const sequence=match[3]?Number(match[2]):1
        const mime=ext==='jpg'||ext==='jpeg'?'image/jpeg':'image/'+ext
        next.push({name:basename,sku:variant.sku,variantId:variant.id,productId:variant.products.id,blob:new Blob([item.blob],{type:mime}),sequence})
      }
      next.sort((a,b)=>a.sku.localeCompare(b.sku)||a.sequence-b.sequence||a.name.localeCompare(b.name))
      setPhotoPreview(next);setPhotoErrors(problems)
      setImportSummary(next.length+' fotografía(s) válidas para '+new Set(next.map(p=>p.variantId)).size+' SKU(s).')
    }catch(e){setPhotoErrors([e instanceof Error?e.message:'No se pudo leer el ZIP.'])}
    setBusy('')
  }

  async function optimizePhoto(source: Blob): Promise<Blob> {
    const bitmap=await createImageBitmap(source)
    const scale=Math.min(1,1800/Math.max(bitmap.width,bitmap.height))
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale))
    const context=canvas.getContext('2d');if(!context){bitmap.close();throw new Error('No se pudo procesar una imagen.')}
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close()
    return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('No se pudo optimizar una imagen.')),'image/webp',0.84))
  }

  async function uploadPhotoZip() {
    if(!supabase||!photoPreview.length)return
    setPhotoBusy(true);setPhotoErrors([]);let uploaded=0;const problems:string[]=[]
    const positions=new Map<string,number>()
    for(const photo of photoPreview){
      const optimizedName=crypto.randomUUID()+'.webp'
      const path=photo.productId+'/variants/'+photo.variantId+'/'+optimizedName
      try{
        const optimized=await optimizePhoto(photo.blob)
        if(optimized.size>10*1024*1024)throw new Error('La imagen optimizada supera 10 MB.')
        const {error:uploadError}=await supabase.storage.from('product-images').upload(path,optimized,{contentType:'image/webp',upsert:false})
        if(uploadError)throw uploadError
        const existing=positions.get(photo.variantId)??(Math.max(-1,...images.filter(image=>image.variant_id===photo.variantId).map(image=>image.position))+1)
        const {error:insertError}=await supabase.from('product_images').insert({
          product_id:photo.productId,variant_id:photo.variantId,storage_path:path,
          alt_text:photo.sku+' · '+photo.sequence,position:existing,
        })
        if(insertError){await supabase.storage.from('product-images').remove([path]);throw insertError}
        positions.set(photo.variantId,existing+1)
        uploaded++
      }catch(e){problems.push(photo.name+': '+(e instanceof Error?e.message:'falló la carga.'))}
    }
    setPhotoBusy(false);setPhotoErrors(problems);setNotice(uploaded+' fotografía(s) subidas y optimizadas.'+(problems.length?' '+problems.length+' archivo(s) fallaron.':''))
    setPhotoPreview([]);await load()
  }

  function addSupplierQuick(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form=event.currentTarget
    const data=new FormData(form);const name=String(data.get('supplier')??'').trim()
    if(!supabase||!name)return
    setBusy('supplier')
    void supabase.from('suppliers').insert({name}).select('id,name,is_active').single().then(({data:created,error:createError})=>{
      setBusy('')
      if(createError||!created){setError('No se pudo crear el proveedor: '+(createError?.message??''));return}
      setSuppliers(current=>[...current,created as Supplier].sort((a,b)=>a.name.localeCompare(b.name)))
      setSupplierId(created.id);form.reset();setNotice('Proveedor creado y seleccionado.')
    })
  }

  async function signOut() { await onSignOut() }

  return <main className="ev1-shell">
    <header className="ev1-header">
      <a className="ev1-brand" href="/">LIBRE <i>femme</i></a>
      <nav><a href="/admin/catalog-v2">Catálogo</a><a className="active" href="/admin/entries-v1">Entradas</a><a href="/admin/sales-inventory-v1">Ventas e inventario</a><a href="/admin/finance-v1">Finanzas</a><a href="/admin">Administración anterior</a></nav>
      <div className="ev1-account"><span>{email}</span><button onClick={()=>void signOut()}>Salir</button></div>
    </header>
    <section className="ev1-intro"><div><span className="ev1-kicker">OPERACIONES · INVENTARIO DE ENTRADA</span><h1>Entradas de mercancía.</h1><p>Registra cada lote por variante, con coste real, precio de venta y gastos asociados.</p></div><button className="ev1-button ev1-button-light" onClick={resetEntry}>＋ Nueva entrada</button></section>
    {loading && <div className="ev1-alert" role="status">Cargando catálogo, proveedores e historial…</div>}
    {(error||notice) && <div className={error?'ev1-alert ev1-alert-error':'ev1-alert'} role="status">{error||notice}</div>}
    {importSummary && <p className="ev1-summary-note">{importSummary}</p>}
    <section className="ev1-metrics">
      <article><span>Variantes en esta entrada</span><strong>{lines.length}</strong></article>
      <article><span>Unidades</span><strong>{unitsTotal}</strong></article>
      <article><span>Mercancía</span><strong>{money(merchandiseTotal)}</strong></article>
      <article><span>Gastos adicionales</span><strong>{money(expensesTotal)}</strong></article>
      <article><span>Total estimado</span><strong>{money(merchandiseTotal+expensesTotal)}</strong></article>
    </section>
    <div className="ev1-layout">
      <section className="ev1-panel ev1-selector">
        <div className="ev1-panel-head"><div><span className="ev1-kicker">01 · SELECCIÓN</span><h2>Catálogo de variantes</h2><p>Busca y marca varias variantes sin cerrar el selector.</p></div><span className="ev1-count">{selectedVariants.length} seleccionadas</span></div>
        <input className="ev1-search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Buscar producto, SKU, color o talla…"/>
        <div className="ev1-size-select"><select value={sizeToSelect} onChange={e=>setSizeToSelect(e.target.value)}><option value="">Seleccionar talla en catálogo</option>{[...new Set(variants.map(v=>v.size).filter((v):v is string=>Boolean(v)))].sort().map(size=><option key={size} value={size}>{size}</option>)}</select><button type="button" className="ev1-text-button" disabled={!sizeToSelect} onClick={toggleSizeSelection}>Marcar talla</button></div>
        <div className="ev1-groups">
          {grouped.map(group=><article className="ev1-product-group" key={group.id}>
            <div className="ev1-product-head">
              {productImage(group.id)?<img src={productImage(group.id)} alt="" loading="lazy"/>:<div className="ev1-no-image">LF</div>}
              <div><strong>{group.name}</strong><small>{group.variants.length} variante(s) disponibles</small></div>
              <button type="button" className="ev1-text-button" onClick={()=>toggleProduct(group)}>{group.variants.every(v=>selectedVariants.includes(v.id))?'Quitar todo':'Seleccionar producto'}</button>
            </div>
            <div className="ev1-variant-list">{colorGroupsFor(group.variants).map(colorGroup=><div className="ev1-color-group" key={colorGroup.label}>
              <div className="ev1-color-group-head"><strong>{colorGroup.label}</strong><button type="button" className="ev1-text-button" onClick={()=>toggleVariantSet(colorGroup.variants.map(v=>v.id))}>{colorGroup.variants.every(v=>selectedVariants.includes(v.id))?'Quitar color':'Seleccionar color'}</button></div>
              {colorGroup.variants.map(variant=><label key={variant.id} className={selectedVariants.includes(variant.id)?'selected':''}>
                <input type="checkbox" checked={selectedVariants.includes(variant.id)} onChange={()=>toggleVariant(variant.id)}/>
                <span className="ev1-swatch" style={{background:variant.color_hex??'#e9e1dc'}}/>
                <span className="ev1-variant-copy"><strong>{variant.size||'Talla única'}</strong><small>{variant.sku}</small></span>
                <span className="ev1-price">{money(Number(variant.sale_price))}</span>
              </label>)}
            </div>)}</div>
          </article>)}
          {!grouped.length&&<p className="ev1-empty">No hay variantes que coincidan con la búsqueda.</p>}
        </div>
        <div className="ev1-selector-footer"><span>La selección se conserva al seguir buscando.</span><button className="ev1-button" onClick={addSelected} disabled={!selectedVariants.length}>Añadir seleccionadas ({selectedVariants.length})</button></div>
      </section>
      <section className="ev1-panel ev1-entry">
        <div className="ev1-panel-head"><div><span className="ev1-kicker">02 · DATOS DE ENTRADA</span><h2>{purchaseId?'Continuar entrada':'Nuevo lote de mercancía'}</h2><p>Todo se registra en USD. El coste es unitario por SKU y lote.</p></div>{purchaseId&&<span className="ev1-state">{purchaseStatus==='received'?'Recibida':purchaseStatus==='ordered'?'Ordenada':'Borrador'}</span>}</div>
        <div className="ev1-form-grid">
          <label>Proveedor<select value={supplierId} onChange={e=>setSupplierId(e.target.value)}><option value="">Sin asignar</option>{suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Fecha de entrada<input type="date" value={purchaseDate} onChange={e=>setPurchaseDate(e.target.value)} required/></label>
          <label className="wide">Referencia / factura<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Factura, envío o lote"/></label>
          <label className="wide">Notas<textarea rows={2} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Información adicional del lote"/></label>
        </div>
        <form className="ev1-quick-supplier" onSubmit={addSupplierQuick}><input name="supplier" placeholder="Crear proveedor rápidamente…" maxLength={160}/><button type="submit" disabled={busy==='supplier'}>{busy==='supplier'?'Guardando…':'＋ Proveedor'}</button></form>
        <div className="ev1-section-title"><div><span className="ev1-kicker">LÍNEAS DE ENTRADA</span><h3>Costes y precios por SKU</h3></div><span>{lines.length} línea(s)</span></div>
        {lines.length===0?<p className="ev1-empty">Selecciona variantes del catálogo para comenzar.</p>:
          <div className="ev1-lines-wrap"><table className="ev1-lines"><thead><tr><th>Producto / SKU</th><th>Cantidad</th><th>Coste unit. USD</th><th>Precio venta USD</th><th>Importe</th><th/></tr></thead><tbody>{lines.map(line=><tr key={line.variantId}>
            <td><strong>{line.productName}</strong><small>{line.sku} · {line.color||'—'} {line.size||''}</small></td>
            <td><input aria-label={'Cantidad '+line.sku} type="number" min="1" step="1" value={line.quantity} onChange={e=>updateLine(line.variantId,'quantity',e.target.value)}/></td>
            <td><input aria-label={'Coste '+line.sku} type="number" min="0" step="0.01" value={line.unitCost} placeholder="0.00" onChange={e=>updateLine(line.variantId,'unitCost',e.target.value)}/></td>
            <td><input aria-label={'Precio venta '+line.sku} type="number" min="0" step="0.01" value={line.salePrice} onChange={e=>updateLine(line.variantId,'salePrice',e.target.value)}/></td>
            <td>{money((Number(line.quantity)||0)*(Number(line.unitCost)||0))}</td><td><button className="ev1-remove" type="button" onClick={()=>setLines(current=>current.filter(item=>item.variantId!==line.variantId))}>×</button></td>
          </tr>)}</tbody></table></div>}
        <div className="ev1-section-title ev1-expenses-title"><div><span className="ev1-kicker">03 · GASTOS ASOCIADOS</span><h3>Costes adicionales del lote</h3></div><button className="ev1-text-button" type="button" onClick={()=>setExpenses(current=>[...current,makeExpense()])}>＋ Añadir gasto</button></div>
        {expenses.map(expense=><div className="ev1-expense-row" key={expense.id}>
          <select aria-label="Categoría de gasto" value={expense.category} onChange={e=>{const category=e.target.value as ExpenseDraft['category'];updateExpense(expense.id,'category',category);updateExpense(expense.id,'method',category==='agency'?'purchase_value':category==='freight'?'weight':'quantity')}}>
            <option value="agency">Agencia</option><option value="freight">Flete</option><option value="customs">Aduana</option><option value="other">Otro</option>
          </select>
          <input aria-label="Descripción del gasto" value={expense.description} onChange={e=>updateExpense(expense.id,'description',e.target.value)} placeholder="Descripción"/>
          <input aria-label="Importe del gasto USD" type="number" min="0" step="0.01" value={expense.amount} onChange={e=>updateExpense(expense.id,'amount',e.target.value)} placeholder="USD"/>
          <select aria-label="Método de distribución" value={expense.method} onChange={e=>updateExpense(expense.id,'method',e.target.value as ExpenseDraft['method'])} disabled={expense.category==='agency'||expense.category==='freight'}>
            <option value="purchase_value">Por valor</option><option value="weight">Por peso</option><option value="quantity">Por cantidad</option>
          </select>
          <button className="ev1-remove" type="button" onClick={()=>setExpenses(current=>current.filter(item=>item.id!==expense.id))}>×</button>
        </div>)}
        <p className="ev1-hint">Agencia se distribuye por valor de compra. Flete se distribuye por peso y requiere peso registrado en cada variante. Aduana y otros permiten elegir el método.</p>
        <div className="ev1-import-block">
          <div><span className="ev1-kicker">04 · CARGA MASIVA</span><h3>Importar tabla</h3><p>CSV o Excel .xlsx. Columnas: SKU, quantity y unit_cost_usd; sale_price_usd es opcional y, si falta, se precarga desde el catálogo.</p></div>
          <label className="ev1-file-button">Seleccionar CSV / Excel<input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={e=>{const file=e.target.files?.[0];if(file)void importSheet(file);e.currentTarget.value=''}}/></label>
          <button className="ev1-template" type="button" onClick={()=>{const csv='SKU,quantity,unit_cost_usd,sale_price_usd\nLF-000001,1,8.50,29.00\n';const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='plantilla-entradas-libre-femme.csv';a.click();URL.revokeObjectURL(url)}}>Descargar plantilla</button>
        </div>
        <div className="ev1-import-block">
          <div><span className="ev1-kicker">05 · FOTOGRAFÍAS POR SKU</span><h3>Importar ZIP de imágenes</h3><p>Nombra los archivos SKU.jpg, SKU__2.jpg, SKU__3.jpg. Se optimizan y asocian a cada variante.</p></div>
          <label className="ev1-file-button">Seleccionar ZIP<input type="file" accept=".zip,application/zip" onChange={e=>{const file=e.target.files?.[0];if(file)void previewPhotoZip(file);e.currentTarget.value=''}}/></label>
          {photoPreview.length>0&&<button className="ev1-button ev1-button-small" type="button" onClick={()=>void uploadPhotoZip()} disabled={photoBusy}>{photoBusy?'Subiendo…':'Subir '+photoPreview.length+' fotos'}</button>}
        </div>
        {photoPreview.length>0&&<div className="ev1-photo-preview"><strong>{photoPreview.length} imágenes listas</strong>{photoPreview.slice(0,8).map(photo=><span key={photo.name}>{photo.name} → {photo.sku}</span>)}</div>}
        {photoErrors.length>0&&<ul className="ev1-import-errors">{photoErrors.slice(0,10).map((item,i)=><li key={i}>{item}</li>)}</ul>}
        <div className="ev1-entry-footer">
          <div><span>Mercancía: <strong>{money(merchandiseTotal)}</strong></span><span>Gastos: <strong>{money(expensesTotal)}</strong></span><span>Total: <strong>{money(merchandiseTotal+expensesTotal)}</strong></span></div>
          <div className="ev1-entry-actions">
            <button className="ev1-button ev1-button-outline" type="button" disabled={busy==='save'||!canSave||purchaseStatus==='received'||purchaseStatus==='cancelled'} onClick={()=>void saveDraft()}>{busy==='save'?'Guardando…':'Guardar borrador'}</button>
            <button className="ev1-button" type="button" disabled={busy==='save'||busy==='confirm'||!canSave||purchaseStatus==='received'||purchaseStatus==='cancelled'} onClick={()=>void confirmReceipt()}>{busy==='confirm'?'Confirmando…':'Confirmar recepción ↗'}</button>
          </div>
        </div>
        <p className="ev1-footnote">Confirmar recepción actualiza el precio vigente del SKU, distribuye los gastos, registra el movimiento de stock y crea capas FIFO en una única transacción. Si algo falla, no se aplica ningún cambio parcial.</p>
      </section>
    </div>
    <section className="ev1-panel ev1-history">
      <div className="ev1-panel-head"><div><span className="ev1-kicker">HISTORIAL</span><h2>Entradas recientes</h2><p>Los lotes recibidos conservan su coste histórico y no se pueden editar.</p></div><button className="ev1-text-button" onClick={()=>setShowHistory(v=>!v)}>{showHistory?'Ocultar':'Ver historial'}</button></div>
      {showHistory&&<div className="ev1-history-list">{history.map(entry=><article key={entry.id}>
        <div><strong>{entry.reference||'Entrada '+entry.id.slice(0,8)}</strong><small>{entry.suppliers?.name??'Sin proveedor'} · {entry.purchase_date} · {entry.purchase_items.length} SKU(s)</small></div>
        <span className={'ev1-state '+(entry.status==='received'?'received':'')}>{entry.status==='received'?'Recibida':entry.status==='cancelled'?'Cancelada':entry.status==='ordered'?'Ordenada':'Borrador'}</span>
        <strong>{money(entry.purchase_items.reduce((sum,item)=>sum+item.quantity*Number(item.unit_cost),0)+entry.purchase_expenses.reduce((sum,item)=>sum+Number(item.amount_usd),0))}</strong>
        {['draft','ordered'].includes(entry.status)&&<button className="ev1-text-button" onClick={()=>void openHistory(entry)}>Continuar</button>}
        <div className="ev1-history-lines">{entry.purchase_items.map(item=><span key={item.id}><strong>{item.product_variants?.products?.name??'Producto'} · {item.product_variants?.sku??item.variant_id.slice(0,8)}</strong> {item.quantity} uds. · base {money(Number(item.unit_cost))}/ud. · gastos {money(Number(item.allocated_cost_usd))} · coste final {money(Number(item.unit_cost)+Number(item.allocated_cost_usd)/item.quantity)}/ud.</span>)}</div>
      </article>)}</div>}
    </section>
    <footer className="ev1-footer">LIBRE FEMME · OPERACIONES DE INVENTARIO · FASE 3</footer>
  </main>
}

export default function AdminEntriesV1() {
  const [session,setSession]=useState<Session|null>(null)
  const [authorized,setAuthorized]=useState(false)
  const [checking,setChecking]=useState(Boolean(supabase))
  const check=useCallback(async(current:Session|null)=>{
    setSession(current)
    if(!current||!supabase){setAuthorized(false);setChecking(false);return}
    const {data,error:checkError}=await supabase.from('profiles').select('role').eq('id',current.user.id).maybeSingle()
    setAuthorized(!checkError&&data?.role==='admin');setChecking(false)
  },[])
  useEffect(()=>{
    if(!supabase)return
    let alive=true
    void supabase.auth.getSession().then(({data})=>{if(alive)void check(data.session)})
    const {data:listener}=supabase.auth.onAuthStateChange((_event,next)=>{if(alive)void check(next)})
    return ()=>{alive=false;listener.subscription.unsubscribe()}
  },[check])
  async function signOut(){if(supabase)await supabase.auth.signOut();setSession(null);setAuthorized(false)}
  if(checking)return <main className="ev1-login"><p>Comprobando acceso…</p></main>
  if(!session)return <EntriesLogin onSignedIn={()=>{void supabase?.auth.getSession().then(({data})=>void check(data.session))}}/>
  if(!authorized)return <main className="ev1-login"><h1>Cuenta sin permisos.</h1><p>Esta cuenta no está habilitada como administradora.</p><button onClick={()=>void signOut()}>Cerrar sesión</button></main>
  return <EntriesWorkspace email={session.user.email??''} onSignOut={signOut}/>
}
