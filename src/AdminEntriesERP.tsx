import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import AdminNavigation from './AdminNavigation'
import AdminFeedback from './AdminFeedback'
import { useAdminAccess } from './AdminERPAccess'
import { supabase } from './lib/supabase'
import { readZipFiles } from './lib/entry-import'
import SheinImportPanel from './SheinImportPanel'
import type { PreparedSheinRow } from './lib/shein-import'
import './admin-erp.css'

type Product = {
  id: string
  name: string
  slug: string
  category: string | null
  description: string | null
  status: string
}
type Variant = {
  id: string
  product_id: string
  sku: string
  color: string | null
  color_hex: string | null
  size: string | null
  sale_price: number
  weight_lb: number | null
  is_active: boolean
  products: Product | null
}
type Image = {
  id: string
  product_id: string
  variant_id: string | null
  color_hex: string | null
  storage_path: string
  position: number
}
type EntryLine = {
  variantId: string
  sku: string
  productId: string
  productName: string
  sourceTitle?: string
  color: string | null
  colorHex: string | null
  size: string | null
  salePrice: string
  weightLb: string
  quantity: string
  unitCost: string
  isDraft?: boolean
  draftProductKey?: string
  draftExistingProductId?: string
  category?: string
  sourceProductId?: string
  reviewNotes?: string
  requiresReview?: boolean
}
type Purchase = {
  id: string
  purchase_date: string
  notes: string | null
  status: string
  created_at: string
}
type DutyBatch = {
  id: string
  purchase_id: string
  received_on: string
  amount_usd: number
  weight_lb: number
}
type EntryItem = {
  id: string
  purchase_id: string
  variant_id: string
  quantity: number
  unit_cost: number
  allocated_cost_usd: number
  unit_sale_price_usd: number | null
  product_variants: { sku: string; color: string | null; size: string | null; products: { name: string } | null } | null
}
type ZipImage = { name: string; sku: string; variant: Variant; blob: Blob }

const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0))
const localDate = () => {
  const date = new Date()
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}
type SavedEntryWorkspace = { purchaseDate?: string; notes?: string; lines?: EntryLine[]; sheinOpen?: boolean }
const ENTRY_WORKSPACE_KEY = 'libre-admin-entry-workspace-v1'
function readEntryWorkspace(): SavedEntryWorkspace {
  try {
    const value = sessionStorage.getItem(ENTRY_WORKSPACE_KEY)
    return value ? JSON.parse(value) as SavedEntryWorkspace : {}
  } catch { return {} }
}

const emptyLine = (variant: Variant): EntryLine => ({
  variantId: variant.id,
  sku: variant.sku,
  productId: variant.product_id,
  productName: variant.products?.name ?? 'Producto',
  category: variant.products?.category ?? '',
  color: variant.color,
  colorHex: variant.color_hex,
  size: variant.size,
  salePrice: String(variant.sale_price),
  weightLb: String(variant.weight_lb ?? ''),
  quantity: '1',
  unitCost: '',
})

export default function AdminEntriesERP() {
  const { session, authorized, loading: accessLoading, signOut } = useAdminAccess()
  const [variants, setVariants] = useState<Variant[]>([])
  const [images, setImages] = useState<Image[]>([])
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [itemsByPurchase, setItemsByPurchase] = useState<Record<string, EntryItem[]>>({})
  const [dutyByPurchase, setDutyByPurchase] = useState<Record<string, DutyBatch[]>>({})
  const [purchaseDate, setPurchaseDate] = useState(() => readEntryWorkspace().purchaseDate || localDate())
  const [notes, setNotes] = useState(() => readEntryWorkspace().notes || '')
  const [lines, setLines] = useState<EntryLine[]>(() => readEntryWorkspace().lines || [])
  const [selectedLineId, setSelectedLineId] = useState('')
  const [originalTitleLineId, setOriginalTitleLineId] = useState('')
  const [colorPickerLineId, setColorPickerLineId] = useState('')
  const [query, setQuery] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [sheinOpen, setSheinOpen] = useState(() => readEntryWorkspace().sheinOpen || false)
  const [selectedProductId, setSelectedProductId] = useState('')
  const [pickerSelections, setPickerSelections] = useState<Record<string, string>>({})
  const [pickerQuantities, setPickerQuantities] = useState<Record<string, string>>({})
  const [createOpen, setCreateOpen] = useState(false)
  const [productName, setProductName] = useState('')
  const [productCategory, setProductCategory] = useState('')
  const [productDescription, setProductDescription] = useState('')
  const [productColors, setProductColors] = useState([{ name: '', hex: '#777777' }])
  const [productSizes, setProductSizes] = useState('S, M, L')
  const [newSalePrice, setNewSalePrice] = useState('')
  const [newWeight, setNewWeight] = useState('')
  const [duplicateOpen, setDuplicateOpen] = useState(false)
  const [duplicateColor, setDuplicateColor] = useState('')
  const [duplicateHex, setDuplicateHex] = useState('#777777')
  const [duplicateSize, setDuplicateSize] = useState('')
  const [duplicatePrice, setDuplicatePrice] = useState('')
  const [duplicateWeight, setDuplicateWeight] = useState('')
  const [duplicateQuantity, setDuplicateQuantity] = useState('1')
  const [editOpen, setEditOpen] = useState(false)
  const [editColor, setEditColor] = useState('')
  const [editHex, setEditHex] = useState('#777777')
  const [editSize, setEditSize] = useState('')
  const [editPrice, setEditPrice] = useState('')
  const [editWeight, setEditWeight] = useState('')
  const [editCost, setEditCost] = useState('')
  const [editQuantity, setEditQuantity] = useState('')
  const [zipBusy, setZipBusy] = useState(false)
  const [zipSummary, setZipSummary] = useState('')
  const [historyOpen, setHistoryOpen] = useState(true)
  const [activePurchase, setActivePurchase] = useState('')
  const [dutyDate, setDutyDate] = useState(localDate())
  const [dutyAmount, setDutyAmount] = useState('')
  const [dutyWeight, setDutyWeight] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const requestId = useRef(crypto.randomUUID())
  const requestFingerprint = useRef('')
  const dutyRequestId = useRef(crypto.randomUUID())
  const dutyFingerprint = useRef('')
  const zipInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try {
      sessionStorage.setItem(ENTRY_WORKSPACE_KEY, JSON.stringify({ purchaseDate, notes, lines, sheinOpen }))
    } catch { /* The entry remains usable if browser storage is unavailable. */ }
  }, [purchaseDate, notes, lines, sheinOpen])

  const load = useCallback(async () => {
    if (!supabase || !authorized) return
    setLoading(true)
    setError('')
    const [variantResult, imageResult, purchaseResult] = await Promise.all([
      supabase.from('product_variants').select('id,product_id,sku,color,color_hex,size,sale_price,weight_lb,is_active,products(id,name,slug,category,description,status)').eq('is_active', true).order('sku'),
      supabase.from('product_images').select('id,product_id,variant_id,color_hex,storage_path,position').order('position'),
      supabase.from('purchases').select('id,purchase_date,notes,status,created_at').eq('status', 'received').order('created_at', { ascending: false }).limit(60),
    ])
    const failure = variantResult.error || imageResult.error || purchaseResult.error
    if (failure) {
      setError('No se pudieron cargar los datos de recepción: ' + failure.message)
      setLoading(false)
      return
    }
    const nextVariants = (variantResult.data ?? []) as unknown as Variant[]
    const nextImages = (imageResult.data ?? []) as Image[]
    const nextPurchases = (purchaseResult.data ?? []) as Purchase[]
    setVariants(nextVariants)
    setImages(nextImages)
    setPurchases(nextPurchases)
    if (nextPurchases.length) {
      const ids = nextPurchases.map(purchase => purchase.id)
      const [itemResult, dutyResult] = await Promise.all([
        supabase.from('purchase_items').select('id,purchase_id,variant_id,quantity,unit_cost,allocated_cost_usd,unit_sale_price_usd,product_variants(sku,color,size,products(name))').in('purchase_id', ids),
        supabase.from('purchase_duty_batches').select('id,purchase_id,received_on,amount_usd,weight_lb').in('purchase_id', ids).order('received_on', { ascending: false }),
      ])
      if (itemResult.error || dutyResult.error) {
        setError('La entrada se guardó, pero no se pudo cargar todo el historial: ' + (itemResult.error?.message ?? dutyResult.error?.message))
      } else {
        const groupedItems: Record<string, EntryItem[]> = {}
        for (const item of (itemResult.data ?? []) as unknown as EntryItem[]) {
          groupedItems[item.purchase_id] = [...(groupedItems[item.purchase_id] ?? []), item]
        }
        const groupedDuties: Record<string, DutyBatch[]> = {}
        for (const batch of (dutyResult.data ?? []) as DutyBatch[]) {
          groupedDuties[batch.purchase_id] = [...(groupedDuties[batch.purchase_id] ?? []), batch]
        }
        setItemsByPurchase(groupedItems)
        setDutyByPurchase(groupedDuties)
      }
    } else {
      setItemsByPurchase({})
      setDutyByPurchase({})
    }
    setLoading(false)
  }, [authorized])

  useEffect(() => { if (authorized) void Promise.resolve().then(load) }, [authorized, load])

  const products = useMemo(() => {
    const map = new Map<string, Product>()
    for (const variant of variants) {
      if (!variant.products || variant.products.status === 'archived') continue
      map.set(variant.products.id, variant.products)
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [variants])

  const selectedProductVariants = useMemo(() => {
    const productVariants = variants.filter(variant => variant.product_id === selectedProductId)
    const normalized = query.trim().toLocaleLowerCase()
    return productVariants.filter(variant => !normalized || [
      variant.sku, variant.color ?? '', variant.size ?? '',
    ].some(value => value.toLocaleLowerCase().includes(normalized)))
  }, [variants, selectedProductId, query])

  const units = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0)
  const merchandiseTotal = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.unitCost) || 0), 0)
  const saleValue = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.salePrice) || 0), 0)
  const totalWeight = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.weightLb) || 0), 0)
  const imageUrl = (path: string) => supabase?.storage.from('product-images').getPublicUrl(path).data.publicUrl ?? ''
  const imageStatus = (line: EntryLine) => {
    if (line.isDraft) return { label: 'Añadir después', ok: true }
    const exact = images.find(image => image.variant_id === line.variantId)
    if (exact) return { label: 'SKU listo', ok: true }
    return { label: 'Falta foto', ok: false }
  }
  const lineErrors = lines.filter(line => line.requiresReview || (line.isDraft && !line.productName.trim())
    || !Number.isInteger(Number(line.quantity)) || Number(line.quantity) < 1
    || line.unitCost.trim() === '' || !Number.isFinite(Number(line.unitCost)) || Number(line.unitCost) < 0
    || (line.isDraft && Number(line.unitCost) <= 0)
    || line.salePrice.trim() === '' || !Number.isFinite(Number(line.salePrice)) || Number(line.salePrice) <= 0
    || !Number.isFinite(Number(line.weightLb)) || Number(line.weightLb) <= 0)
  const missingPhotos = lines.filter(line => !line.isDraft && !imageStatus(line).ok).length
  const canRegister = lines.length > 0 && lineErrors.length === 0 && missingPhotos === 0 && Boolean(purchaseDate)

  function addPickerLines() {
    const selectedIds = Object.keys(pickerSelections).filter(id => pickerSelections[id] === 'on')
    if (!selectedIds.length) {
      setError('Marca al menos una variante.')
      return
    }
    setLines(current => {
      const next = new Map(current.map(line => [line.variantId, line]))
      for (const id of selectedIds) {
        const variant = variants.find(item => item.id === id)
        if (!variant?.products) continue
        const existing = next.get(id)
        const requested = Math.max(1, Math.trunc(Number(pickerQuantities[id] ?? '1') || 1))
        if (existing) next.set(id, { ...existing, quantity: String(Number(existing.quantity) + requested) })
        else next.set(id, { ...emptyLine(variant), quantity: String(requested) })
      }
      return [...next.values()]
    })
    setPickerSelections({})
    setPickerQuantities({})
    setPickerOpen(false)
    setNotice('Variantes añadidas. Ajusta cantidad, coste y peso por línea antes de registrar.')
    setError('')
  }

  function selectAllForProduct() {
    const next: Record<string, string> = {}
    selectedProductVariants.forEach(variant => { next[variant.id] = 'on' })
    setPickerSelections(next)
  }

  function updateLine(id: string, key: 'quantity' | 'unitCost' | 'salePrice' | 'weightLb' | 'productName' | 'category' | 'color' | 'colorHex' | 'size', value: string) {
    setLines(current => {
      const target = current.find(line => line.variantId === id)
      if (!target) return current
      return current.map(line => {
        const sameProduct = target.isDraft && line.isDraft && target.draftProductKey === line.draftProductKey
        if (line.variantId !== id && !(sameProduct && (key === 'productName' || key === 'category'))) return line
        return { ...line, [key]: value }
      })
    })
  }

  function prepareDuplicate(line: EntryLine) {
    setSelectedLineId(line.variantId)
    setDuplicateColor(line.color ?? '')
    setDuplicateHex(line.colorHex ?? '#777777')
    setDuplicateSize('')
    setDuplicatePrice(line.salePrice)
    setDuplicateWeight(line.weightLb)
    setDuplicateQuantity('1')
    setDuplicateOpen(true)
    setEditOpen(false)
  }

  function prepareEdit(line: EntryLine) {
    setSelectedLineId(line.variantId)
    setEditColor(line.color ?? '')
    setEditHex(line.colorHex ?? '#777777')
    setEditSize(line.size ?? '')
    setEditPrice(line.salePrice)
    setEditWeight(line.weightLb)
    setEditCost(line.unitCost)
    setEditQuantity(line.quantity)
    setEditOpen(true)
    setDuplicateOpen(false)
  }

  async function saveDuplicate(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    const base = lines.find(line => line.variantId === selectedLineId)
    const weight = Number(duplicateWeight)
    const price = Number(duplicatePrice)
    const quantity = Number(duplicateQuantity)
    if (!base || !Number.isFinite(weight) || weight <= 0 || !Number.isFinite(price) || price <= 0
      || !Number.isInteger(quantity) || quantity < 1) {
      setError('Comprueba precio de venta positivo, peso en libras y cantidad de la nueva variante.')
      return
    }
    setBusy('duplicate')
    setError('')
    const { data, error: rpcError } = await supabase.rpc('add_inventory_variant', {
      p_product_id: base.productId,
      p_color: duplicateColor.trim() || null,
      p_color_hex: duplicateColor.trim() ? duplicateHex : null,
      p_size: duplicateSize.trim() || null,
      p_sale_price: price,
      p_weight_lb: weight,
    })
    if (rpcError || !data) {
      setBusy('')
      setError('No se pudo crear la nueva variante: ' + (rpcError?.message ?? 'sin respuesta'))
      return
    }
    const newVariantId = data as string
    await load()
    const variantResult = await supabase.from('product_variants').select('id,product_id,sku,color,color_hex,size,sale_price,weight_lb,is_active,products(id,name,slug,category,description,status)').eq('id', newVariantId).single()
    setBusy('')
    if (variantResult.error || !variantResult.data) {
      setError('La variante se creó, pero no pudimos recuperar su SKU. Actualiza la pantalla para verla.')
      return
    }
    const variant = variantResult.data as unknown as Variant
    setLines(current => [...current, { ...emptyLine(variant), quantity: String(quantity), unitCost: base.unitCost }])
    setSelectedLineId(variant.id)
    setDuplicateOpen(false)
    setNotice('Variante duplicada en el mismo producto con nuevo SKU ' + variant.sku + '.')
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault()
    if (!supabase) return
    const current = lines.find(line => line.variantId === selectedLineId)
    if (!current) return
    const price = Number(editPrice)
    const weight = Number(editWeight)
    const quantity = Number(editQuantity)
    const cost = Number(editCost)
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(weight) || weight <= 0
      || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(cost) || cost < 0) {
      setError('Comprueba precio de venta positivo, coste, cantidad y peso en libras.')
      return
    }
    setBusy('edit')
    setError('')
    const { data, error: rpcError } = await supabase.rpc('revise_inventory_variant', {
      p_variant_id: current.variantId,
      p_color: editColor.trim() || null,
      p_color_hex: editColor.trim() ? editHex : null,
      p_size: editSize.trim() || null,
      p_sale_price: price,
      p_weight_lb: weight,
    })
    setBusy('')
    if (rpcError || !data) {
      setError('No se pudo actualizar la variante: ' + (rpcError?.message ?? 'sin respuesta'))
      return
    }
    const nextId = data as string
    await load()
    const variantResult = await supabase.from('product_variants').select('id,product_id,sku,color,color_hex,size,sale_price,weight_lb,is_active,products(id,name,slug,category,description,status)').eq('id', nextId).single()
    if (variantResult.error || !variantResult.data) {
      setError('La variante se actualizó, pero no pudimos recuperar los datos nuevos.')
      return
    }
    const variant = variantResult.data as unknown as Variant
    setLines(currentLines => currentLines.map(line => line.variantId === current.variantId ? {
      ...emptyLine(variant), quantity: String(quantity), unitCost: String(cost),
    } : line))
    setSelectedLineId(nextId)
    setEditOpen(false)
    setNotice(nextId === current.variantId ? 'Datos actualizados sin cambiar SKU.' : 'Se creó una nueva variante con SKU ' + variant.sku + '. La variante anterior conserva su historial.')
  }

  async function createProduct() {
    if (!supabase) return
    const sizes = [...new Set(productSizes.split(',').map(value => value.trim()).filter(Boolean))]
    const colors = productColors.filter(color => color.name.trim())
    const combinations = (colors.length ? colors : [{ name: '', hex: '#777777' }]).flatMap(color =>
      (sizes.length ? sizes : ['']).map(size => ({ color, size })))
    const price = Number(newSalePrice)
    const weight = Number(newWeight)
    if (!productName.trim() || !Number.isFinite(price) || price <= 0 || !Number.isFinite(weight) || weight <= 0 || !combinations.length) {
      setError('Completa nombre, precio de venta positivo, peso en libras y al menos una combinación.')
      return
    }
    setBusy('create-product')
    setError('')
    const slug = productName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const payload = combinations.map(({ color, size }) => ({
      color: color.name.trim() || null, color_hex: color.name.trim() ? color.hex : null,
      size: size || null, sale_price: price, weight_lb: weight, is_active: true,
    }))
    const { data, error: rpcError } = await supabase.rpc('create_catalog_product', {
      p_name: productName.trim(), p_slug: slug, p_category: productCategory.trim(),
      p_description: productDescription.trim(), p_variants: payload,
    })
    setBusy('')
    if (rpcError || !data) {
      setError('No se pudo crear el producto: ' + (rpcError?.message ?? 'sin respuesta'))
      return
    }
    const productId = data as string
    await load()
    const [newVariants] = await Promise.all([
      supabase.from('product_variants').select('id,product_id,sku,color,color_hex,size,sale_price,weight_lb,is_active,products(id,name,slug,category,description,status)').eq('product_id', productId),
    ])
    const list = (newVariants.data ?? []) as unknown as Variant[]
    setLines(current => [...current, ...list.map(variant => emptyLine(variant))])
    setCreateOpen(false)
    setProductName('')
    setProductCategory('')
    setProductDescription('')
    setProductColors([{ name: '', hex: '#777777' }])
    setProductSizes('S, M, L')
    setNewSalePrice('')
    setNewWeight('')
    setNotice('Producto y ' + list.length + ' variante(s) creados con SKU automático. Añade cantidades y costes de compra.')
  }

  function confirmDraftAsNew(productKey: string) {
    setLines(current => current.map(line => line.isDraft && line.draftProductKey === productKey
      ? { ...line, requiresReview: false }
      : line))
  }

  function addSheinImportRows(imported: PreparedSheinRow[]) {
    const productIdBySheinKey = new Map<string, string>()
    const variantByMatchedSku = new Map<string, Variant>()
    for (const row of imported) {
      for (const sku of [row.matchedSku, row.matchedProductSku].filter(Boolean) as string[]) {
        const variant = variants.find(item => item.sku.toLocaleLowerCase() === sku.toLocaleLowerCase())
        if (!variant?.products) throw new Error('Claude ha indicado un SKU de LIBRE que no existe en el catálogo: ' + sku + '. Corrige el Excel antes de importarlo.')
        variantByMatchedSku.set(sku.toLocaleLowerCase(), variant)
        const existingProductId = productIdBySheinKey.get(row.productKey)
        if (existingProductId && existingProductId !== variant.product_id) {
          throw new Error('El producto SHEIN ' + row.productKey + ' se ha asociado a más de un producto LIBRE. Revisa sus coincidencias.')
        }
        productIdBySheinKey.set(row.productKey, variant.product_id)
      }
    }

    setLines(current => {
      const next = new Map(current.map(line => [line.variantId, line]))
      for (const row of imported) {
        if (row.matchedSku) {
          const variant = variantByMatchedSku.get(row.matchedSku.toLocaleLowerCase())
          if (!variant) continue
          const existing = next.get(variant.id)
          if (existing) {
            const oldQty = Math.max(0, Number(existing.quantity) || 0)
            const totalQty = oldQty + row.quantity
            const oldCost = Number(existing.unitCost) || 0
            const weightedCost = totalQty > 0 ? ((oldQty * oldCost) + row.quantity * row.unitCost) / totalQty : row.unitCost
            next.set(variant.id, { ...existing, sourceTitle: existing.sourceTitle || row.sourceTitle, quantity: String(totalQty), unitCost: weightedCost.toFixed(2) })
          } else {
            next.set(variant.id, { ...emptyLine(variant), sourceTitle: row.sourceTitle, quantity: String(row.quantity), unitCost: row.unitCost.toFixed(2) })
          }
          continue
        }

        const variantKey = 'shein:' + JSON.stringify([row.productKey, (row.color ?? '').trim().toLocaleLowerCase(), (row.size ?? '').trim().toLocaleLowerCase()])
        const existing = next.get(variantKey)
        if (existing) {
          const oldQty = Math.max(0, Number(existing.quantity) || 0)
          const totalQty = oldQty + row.quantity
          const oldCost = Number(existing.unitCost) || 0
          const weightedCost = totalQty > 0 ? ((oldQty * oldCost) + row.quantity * row.unitCost) / totalQty : row.unitCost
          next.set(variantKey, {
            ...existing,
            quantity: String(totalQty),
            unitCost: weightedCost.toFixed(2),
            sourceTitle: existing.sourceTitle || row.sourceTitle,
            reviewNotes: [existing.reviewNotes, row.reviewNotes].filter(Boolean).join(' · '),
            requiresReview: Boolean(existing.requiresReview || row.action === 'REVIEW'),
            draftExistingProductId: productIdBySheinKey.get(row.productKey) ?? existing.draftExistingProductId,
          })
        } else {
          next.set(variantKey, {
            variantId: variantKey,
            sku: row.sourceSku || 'Se asignará al confirmar',
            productId: '',
            productName: row.productName,
            sourceTitle: row.sourceTitle,
            category: row.category,
            color: row.color,
            colorHex: row.colorHex,
            size: row.size,
            salePrice: '',
            weightLb: '',
            quantity: String(row.quantity),
            unitCost: row.unitCost.toFixed(2),
            isDraft: true,
            draftProductKey: row.productKey,
            draftExistingProductId: productIdBySheinKey.get(row.productKey),
            sourceProductId: row.productKey,
            reviewNotes: row.reviewNotes,
            requiresReview: row.action === 'REVIEW',
          })
        }
      }
      return [...next.values()]
    })
    const first = imported[0]
    if (first) {
      if (first.matchedSku) setSelectedLineId(variantByMatchedSku.get(first.matchedSku.toLocaleLowerCase())?.id ?? '')
      else setSelectedLineId('shein:' + JSON.stringify([first.productKey, (first.color ?? '').trim().toLocaleLowerCase(), (first.size ?? '').trim().toLocaleLowerCase()]))
    }
    const existingCount = imported.filter(row => row.matchedSku).length
    const newCount = imported.length - existingCount
    setNotice(imported.length + ' línea(s) cargadas en la entrada: ' + existingCount + ' variante(s) existentes y ' + newCount + ' variante(s) nuevas o pendientes. Completa precio de venta y peso; las fotos se añaden después.')
    setError('')
  }
  async function importPhotoZip(file: File) {
    if (!supabase) return
    setZipBusy(true)
    setError('')
    setZipSummary('')
    const results: ZipImage[] = []
    const problems: string[] = []
    try {
      const archive = await readZipFiles(file)
      for (const item of archive) {
        const basename = item.name.split('/').pop() ?? item.name
        const match = basename.match(/^(.*?)(?:__([0-9]+))?\.(jpe?g|png|webp|avif)$/i)
        if (!match) continue
        const sku = match[1].trim().toLowerCase()
        const variant = variants.find(value => value.sku.toLowerCase() === sku)
        if (!variant) { problems.push(basename + ': SKU no encontrado.'); continue }
        if (images.some(image => image.variant_id === variant.id)) {
          problems.push(basename + ': ya tiene fotografía específica de SKU.')
          continue
        }
        if (!item.blob.size || item.blob.size > 25 * 1024 * 1024) {
          problems.push(basename + ': imagen vacía o demasiado grande.')
          continue
        }
        results.push({ name: basename, sku: variant.sku, variant, blob: item.blob })
      }
      if (!results.length) {
        setZipSummary('No hay nuevas fotografías válidas para variantes sin imagen.')
        setError(problems.slice(0, 8).join(' '))
        setZipBusy(false)
        return
      }
      let uploaded = 0
      const positionByVariant = new Map<string, number>()
      for (const photo of results) {
        const bitmap = await createImageBitmap(photo.blob)
        const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(bitmap.width * scale))
        canvas.height = Math.max(1, Math.round(bitmap.height * scale))
        const context = canvas.getContext('2d')
        if (!context) { bitmap.close(); problems.push(photo.name + ': no se pudo optimizar.'); continue }
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        bitmap.close()
        const optimized = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('No se pudo convertir la imagen.')), 'image/webp', 0.84))
        if (optimized.size > 10 * 1024 * 1024) { problems.push(photo.name + ': supera 10 MB tras optimizar.'); continue }
        const path = photo.variant.product_id + '/variants/' + photo.variant.id + '/' + crypto.randomUUID() + '.webp'
        const { error: uploadError } = await supabase.storage.from('product-images').upload(path, optimized, { contentType: 'image/webp', upsert: false })
        if (uploadError) { problems.push(photo.name + ': ' + uploadError.message); continue }
        const position = positionByVariant.get(photo.variant.id) ?? 0
        const { error: imageError } = await supabase.from('product_images').insert({
          product_id: photo.variant.product_id, variant_id: photo.variant.id, storage_path: path,
          alt_text: photo.sku, position,
        })
        if (imageError) {
          await supabase.storage.from('product-images').remove([path])
          problems.push(photo.name + ': no se pudo asociar la imagen: ' + imageError.message)
          continue
        }
        positionByVariant.set(photo.variant.id, position + 1)
        uploaded++
      }
      setZipSummary(uploaded + ' fotografía(s) asociadas a su SKU.' + (problems.length ? ' ' + problems.length + ' archivo(s) omitidos.' : ''))
      if (problems.length) setError(problems.slice(0, 8).join(' '))
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo procesar el ZIP.')
    }
    setZipBusy(false)
  }

  async function registerEntry() {
    if (!supabase || !canRegister) return
    const hasDraftProducts = lines.some(line => line.isDraft)
    const payload = lines.map(line => line.isDraft ? ({
      draft_product_key: line.draftProductKey,
      draft_existing_product_id: line.draftExistingProductId ?? null,
      draft_product_name: line.productName.trim(),
      draft_product_category: line.category?.trim() || null,
      draft_color: line.color?.trim() || null,
      draft_color_hex: line.color?.trim() ? line.colorHex : null,
      draft_size: line.size?.trim() || null,
      quantity: Number(line.quantity),
      unit_cost: Number(line.unitCost),
      unit_sale_price: Number(line.salePrice),
      weight_lb: Number(line.weightLb),
    }) : ({
      variant_id: line.variantId,
      quantity: Number(line.quantity),
      unit_cost: Number(line.unitCost),
      unit_sale_price: Number(line.salePrice),
      weight_lb: Number(line.weightLb),
    }))
    const fingerprint = JSON.stringify({ purchaseDate, notes: notes.trim() || null, items: payload })
    if (requestFingerprint.current && requestFingerprint.current !== fingerprint) requestId.current = crypto.randomUUID()
    requestFingerprint.current = fingerprint
    setBusy('register')
    setError('')
    setNotice('')
    const { data, error: rpcError } = await supabase.rpc(hasDraftProducts ? 'register_purchase_receipt_with_drafts' : 'register_purchase_receipt', {
      p_request_id: requestId.current,
      p_purchase_date: purchaseDate,
      p_notes: notes.trim() || null,
      p_items: payload,
    })
    setBusy('')
    if (rpcError || !data) {
      setError('No se pudo registrar la entrada. No se aplicó inventario parcialmente: ' + (rpcError?.message ?? 'sin respuesta'))
      return
    }
    setNotice('Entrada recibida y stock actualizado. Compra ' + String(data).slice(0, 8) + '.')
    setLines([])
    setSelectedLineId('')
    setNotes('')
    requestId.current = crypto.randomUUID()
    requestFingerprint.current = ''
    await load()
  }

  async function addDuty(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || !activePurchase) return
    const amount = Number(dutyAmount)
    const weight = Number(dutyWeight)
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(weight) || weight <= 0 || !dutyDate) {
      setError('Indica fecha, importe positivo y peso positivo en libras.')
      return
    }
    const fingerprint = JSON.stringify({ purchaseId: activePurchase, date: dutyDate, amount, weight })
    if (dutyFingerprint.current && dutyFingerprint.current !== fingerprint) dutyRequestId.current = crypto.randomUUID()
    dutyFingerprint.current = fingerprint
    setBusy('duty')
    setError('')
    setNotice('')
    const { error: rpcError } = await supabase.rpc('record_purchase_duty_batch', {
      p_request_id: dutyRequestId.current,
      p_purchase_id: activePurchase,
      p_received_on: dutyDate,
      p_amount_usd: amount,
      p_weight_lb: weight,
    })
    setBusy('')
    if (rpcError) {
      setError('No se pudo registrar el lote de impuestos: ' + rpcError.message)
      return
    }
    setDutyAmount('')
    setDutyWeight('')
    setDutyDate(localDate())
    dutyRequestId.current = crypto.randomUUID()
    dutyFingerprint.current = ''
    setNotice('Lote de impuestos añadido al coste de la entrada.')
    await load()
  }

  if (accessLoading) return <main className="erp-login"><p>Cargando administración…</p></main>
  if (!session) return <main className="erp-login"><h1>Inicia sesión</h1><p>Abre la administración para continuar.</p><a href="/admin">Ir al acceso</a></main>
  if (!authorized) return <main className="erp-login"><h1>Acceso restringido</h1><p>Esta cuenta no está habilitada para administrar el negocio.</p><button onClick={() => void signOut()}>Salir</button></main>

  return <main className="ev1-shell">
    <AdminNavigation active="entries" email={session.user.email ?? ''} onSignOut={() => void signOut()} />
    <div className="erp-module">
      <header className="erp-module-heading">
        <div><span className="erp-eyebrow">ABASTECIMIENTO · RECEPCIÓN</span><h1>Registrar mercancía</h1><p>Configura la entrada, incorpora los artículos y confirma una sola vez cuando todo esté revisado.</p></div>
        <div className="erp-heading-actions">{loading && <span className="erp-loading-text">Actualizando catálogo e historial…</span>}<button type="button" className="erp-button secondary" onClick={() => { setLines([]); setNotes(''); setPurchaseDate(localDate()); requestId.current = crypto.randomUUID(); requestFingerprint.current = ''; setNotice('Nueva recepción preparada.'); setError('') }}>Limpiar entrada</button></div>
      </header>
      <AdminFeedback error={error} notice={notice} />
      <div>
        <section className="erp-card">
          <div className="erp-step-heading"><span>01</span><div><h2>Datos de recepción</h2><p>Solo fecha y una nota interna opcional.</p></div></div>
          <div className="erp-form-grid two">
            <label>Fecha de entrada<input type="date" value={purchaseDate} onChange={event => setPurchaseDate(event.target.value)} required/></label>
            <label className="wide">Notas (opcional)<input value={notes} onChange={event => setNotes(event.target.value)} placeholder="Detalle que quieras conservar en el historial"/></label>
          </div>
        </section>

        <section className="erp-card">
          <div className="erp-step-heading"><span>02</span><div><h2>Artículos recibidos</h2><p>Elige desde el catálogo o crea aquí el producto y sus variantes. La cantidad es la que entra ahora, no el stock anterior.</p></div></div>
          <div className="erp-action-toolbar">
            <button type="button" className="erp-button primary" onClick={() => { setSheinOpen(value => !value); setPickerOpen(false); setCreateOpen(false); setDuplicateOpen(false); setEditOpen(false) }}>Importar Excel</button>
            <button type="button" className="erp-button secondary" onClick={() => { setPickerOpen(value => !value); setSheinOpen(false); setCreateOpen(false); setDuplicateOpen(false); setEditOpen(false) }}>＋ Cargar del catálogo</button>
            <button type="button" className="erp-button secondary" onClick={() => { setCreateOpen(value => !value); setPickerOpen(false); setDuplicateOpen(false); setEditOpen(false) }}>Crear producto</button>
            <button type="button" className="erp-button secondary" disabled={!selectedLineId || Boolean(lines.find(item => item.variantId === selectedLineId)?.isDraft)} onClick={() => { const line = lines.find(item => item.variantId === selectedLineId); if (line && !line.isDraft) prepareDuplicate(line) }}>Duplicar variante</button>
            <button type="button" className="erp-button secondary" disabled={!selectedLineId || Boolean(lines.find(item => item.variantId === selectedLineId)?.isDraft)} onClick={() => { const line = lines.find(item => item.variantId === selectedLineId); if (line && !line.isDraft) prepareEdit(line) }}>Editar variante</button>
            <button type="button" className="erp-button secondary" onClick={() => zipInput.current?.click()} disabled={zipBusy}>{zipBusy ? 'Importando fotos…' : 'Importar ZIP de fotos'}</button>
            <input ref={zipInput} className="erp-hidden-input" type="file" accept=".zip,application/zip" onChange={event => { const file = event.target.files?.[0]; if (file) void importPhotoZip(file); event.currentTarget.value = '' }}/>
          </div>
          {zipSummary && <p className="erp-inline-note">{zipSummary}</p>}
          {sheinOpen && <SheinImportPanel onImport={addSheinImportRows} onClose={() => setSheinOpen(false)} />}

          {pickerOpen && <section className="erp-picker">
            <div className="erp-picker-head"><div><h3>Seleccionar del catálogo</h3><p>Busca el producto, marca todas sus variantes o elige solo las que recibirás.</p></div><button type="button" className="erp-icon-button" onClick={() => setPickerOpen(false)} aria-label="Cerrar">×</button></div>
            <label className="erp-search"><span>Producto</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar producto, color o SKU"/></label>
            <div className="erp-picker-products">
              {products.filter(product => !query.trim() || [product.name, product.category ?? ''].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))).map(product => {
                const cover = images.find(image => image.product_id === product.id && !image.variant_id && !image.color_hex)
                  ?? images.find(image => image.product_id === product.id)
                return <button type="button" key={product.id} className={selectedProductId === product.id ? 'erp-picker-product active' : 'erp-picker-product'} onClick={() => { setSelectedProductId(product.id); setQuery(''); setPickerSelections({}); setPickerQuantities({}); }}>
                  {cover && <img src={imageUrl(cover.storage_path)} alt="" loading="lazy"/>}
                  <span><strong>{product.name}</strong><small>{product.category || 'Sin categoría'}</small></span>
                </button>
              })}
            </div>
            {selectedProductId && <>
              <div className="erp-picker-variant-head"><strong>Variantes disponibles</strong><button type="button" className="erp-text-button" onClick={selectAllForProduct}>Seleccionar todas</button></div>
              <div className="erp-picker-variants">
                {selectedProductVariants.map(variant => <label className="erp-picker-variant" key={variant.id}>
                  <input type="checkbox" checked={pickerSelections[variant.id] === 'on'} onChange={event => setPickerSelections(current => ({ ...current, [variant.id]: event.target.checked ? 'on' : 'off' }))}/>
                  <span className="erp-variant-swatch" style={{ background: variant.color_hex ?? '#59616b' }}/>
                  <span className="erp-picker-variant-copy"><strong>{variant.color || 'Color único'} · {variant.size || 'Talla única'}</strong><small>{variant.sku} · {money(Number(variant.sale_price))}</small></span>
                  <span className="erp-quantity-control"><span>Cantidad</span><input type="number" min="1" step="1" value={pickerQuantities[variant.id] ?? '1'} onChange={event => setPickerQuantities(current => ({ ...current, [variant.id]: event.target.value }))}/></span>
                </label>)}
              </div>
            </>}
            <div className="erp-picker-footer"><button type="button" className="erp-button secondary" onClick={() => setPickerOpen(false)}>Cancelar</button><button type="button" className="erp-button primary" onClick={addPickerLines} disabled={!Object.values(pickerSelections).some(value => value === 'on')}>Añadir seleccionadas</button></div>
          </section>}

          {createOpen && <section className="erp-inline-editor">
            <div className="erp-picker-head"><div><h3>Crear producto para esta recepción</h3><p>El sistema generará los SKU de cada variante automáticamente.</p></div><button type="button" className="erp-icon-button" onClick={() => setCreateOpen(false)}>×</button></div>
            <div className="erp-form-grid two">
              <label>Nombre<input value={productName} onChange={event => setProductName(event.target.value)} required/></label>
              <label>Categoría<input value={productCategory} onChange={event => setProductCategory(event.target.value)}/></label>
              <label className="wide">Descripción<input value={productDescription} onChange={event => setProductDescription(event.target.value)}/></label>
              <label>Tallas separadas por coma<input value={productSizes} onChange={event => setProductSizes(event.target.value)} placeholder="XS, S, M, L"/></label>
              <label>Precio de venta por variante (USD)<input type="number" min="0" step="0.01" value={newSalePrice} onChange={event => setNewSalePrice(event.target.value)} required/></label>
              <label>Peso unitario (lb)<input type="number" min="0.0001" step="0.0001" value={newWeight} onChange={event => setNewWeight(event.target.value)} required/></label>
            </div>
            <div className="erp-color-editor"><div className="erp-picker-variant-head"><strong>Colores y tonos</strong><button type="button" className="erp-text-button" onClick={() => setProductColors(current => [...current, { name: '', hex: '#777777' }])}>＋ Añadir color</button></div>
              {productColors.map((color, index) => <div className="erp-color-row" key={index}><input placeholder="Color" value={color.name} onChange={event => setProductColors(current => current.map((item, i) => i === index ? { ...item, name: event.target.value } : item))}/><input type="color" value={color.hex} onChange={event => setProductColors(current => current.map((item, i) => i === index ? { ...item, hex: event.target.value } : item))}/><button type="button" className="erp-text-button danger" onClick={() => setProductColors(current => current.filter((_, i) => i !== index))} disabled={productColors.length === 1}>Quitar</button></div>)}
            </div>
            <button type="button" className="erp-button primary" onClick={() => void createProduct()} disabled={busy === 'create-product'}>{busy === 'create-product' ? 'Creando…' : 'Crear y añadir variantes a la entrada'}</button>
          </section>}

          {duplicateOpen && <form className="erp-inline-editor" onSubmit={saveDuplicate}>
            <div className="erp-picker-head"><div><h3>Duplicar variante base</h3><p>Se crea una variante nueva dentro del mismo producto, con SKU propio.</p></div><button type="button" className="erp-icon-button" onClick={() => setDuplicateOpen(false)}>×</button></div>
            <div className="erp-form-grid three">
              <label>Color<input value={duplicateColor} onChange={event => setDuplicateColor(event.target.value)}/></label>
              <label>Tono<input type="color" value={duplicateHex} onChange={event => setDuplicateHex(event.target.value)}/></label>
              <label>Talla<input value={duplicateSize} onChange={event => setDuplicateSize(event.target.value)}/></label>
              <label>Precio de venta (USD)<input type="number" min="0" step="0.01" value={duplicatePrice} onChange={event => setDuplicatePrice(event.target.value)} required/></label>
              <label>Peso (lb)<input type="number" min="0.0001" step="0.0001" value={duplicateWeight} onChange={event => setDuplicateWeight(event.target.value)} required/></label>
              <label>Cantidad recibida<input type="number" min="1" step="1" value={duplicateQuantity} onChange={event => setDuplicateQuantity(event.target.value)} required/></label>
            </div>
            <p className="erp-inline-note">El coste de compra se ajusta después en la fila nueva.</p>
            <button className="erp-button primary" disabled={busy === 'duplicate'}>{busy === 'duplicate' ? 'Creando variante…' : 'Crear nueva variante'}</button>
          </form>}

          {editOpen && <form className="erp-inline-editor" onSubmit={saveEdit}>
            <div className="erp-picker-head"><div><h3>Editar variante seleccionada</h3><p>Si cambias color o talla se crea un SKU nuevo. El anterior conserva su historial.</p></div><button type="button" className="erp-icon-button" onClick={() => setEditOpen(false)}>×</button></div>
            <div className="erp-form-grid three">
              <label>Color<input value={editColor} onChange={event => setEditColor(event.target.value)}/></label>
              <label>Tono<input type="color" value={editHex} onChange={event => setEditHex(event.target.value)}/></label>
              <label>Talla<input value={editSize} onChange={event => setEditSize(event.target.value)}/></label>
              <label>Precio venta (USD)<input type="number" min="0" step="0.01" value={editPrice} onChange={event => setEditPrice(event.target.value)} required/></label>
              <label>Peso (lb)<input type="number" min="0.0001" step="0.0001" value={editWeight} onChange={event => setEditWeight(event.target.value)} required/></label>
              <label>Coste compra unit. (USD)<input type="number" min="0" step="0.01" value={editCost} onChange={event => setEditCost(event.target.value)} required/></label>
              <label>Cantidad recibida<input type="number" min="1" step="1" value={editQuantity} onChange={event => setEditQuantity(event.target.value)} required/></label>
            </div>
            <button className="erp-button primary" disabled={busy === 'edit'}>{busy === 'edit' ? 'Guardando…' : 'Guardar variante y fila'}</button>
          </form>}

          <div className="erp-table-wrap">
            <table className="erp-data-table">
              <thead><tr><th>Producto / categoría</th><th>Color / talla</th><th>Foto</th><th>Cantidad</th><th>Coste USD</th><th>Venta USD / peso lb</th><th>Total compra</th><th/></tr></thead>
              <tbody>
                {lines.map(line => {
                  const photo = imageStatus(line)
                  const colors = [{name:'Negro',hex:'#000000'},{name:'Blanco',hex:'#FFFFFF'},{name:'Gris',hex:'#808080'},{name:'Beige',hex:'#D8C3A5'},{name:'Marrón',hex:'#8B4513'},{name:'Rojo',hex:'#E53935'},{name:'Rosa',hex:'#F48FB1'},{name:'Naranja',hex:'#FB8C00'},{name:'Amarillo',hex:'#FDD835'},{name:'Verde',hex:'#43A047'},{name:'Azul',hex:'#1E88E5'},{name:'Morado',hex:'#8E24AA'}]
                  return <tr key={line.variantId} className={selectedLineId === line.variantId ? 'selected' : ''} onClick={() => setSelectedLineId(line.variantId)}>
                    <td className="entry-product-cell">
                      <div className="entry-name-category">
                        {line.isDraft ? <input className="entry-product-name" aria-label="Nombre del producto" value={line.productName} disabled={Boolean(line.draftExistingProductId)} onChange={event => updateLine(line.variantId, 'productName', event.target.value)}/> : <><strong className="entry-product-name">{line.productName}</strong><small className="entry-category-label">{line.category || 'Sin categoría'}</small></>}
                        {line.isDraft ? <input className="entry-category" aria-label="Categoría" value={line.category ?? ''} placeholder="Categoría" disabled={Boolean(line.draftExistingProductId)} onChange={event => updateLine(line.variantId, 'category', event.target.value)}/> : <small className="entry-category-label">{line.category || 'Sin categoría'}</small>}
                        {line.sourceTitle && <button type="button" className="entry-original-toggle" onClick={event => {event.stopPropagation();setOriginalTitleLineId(current => current === line.variantId ? '' : line.variantId)}}>Nombre SHEIN</button>}
                      </div>
                      {originalTitleLineId === line.variantId && <div className="entry-original-popover" onClick={event => event.stopPropagation()}><span>{line.sourceTitle}</span><button type="button" aria-label="Cerrar nombre original" onClick={() => setOriginalTitleLineId('')}>×</button></div>}
                      <small className="entry-sku">{line.isDraft ? (line.draftExistingProductId ? 'Nueva variante de producto existente' : 'Nuevo producto') + ' · SHEIN ' + line.sourceProductId : line.sku}</small>
                      {line.reviewNotes && <small className="shein-warning">{line.reviewNotes}</small>}
                      {line.requiresReview && <button type="button" className="erp-text-button" onClick={event => {event.stopPropagation();confirmDraftAsNew(line.draftProductKey ?? '')}}>Confirmar</button>}
                    </td>
                    <td className="entry-variant-cell">
                      {line.isDraft ? <><div className="entry-color-control"><button type="button" className="entry-color-swatch" style={{background:line.colorHex || '#777777'}} aria-label="Elegir color" onClick={event => {event.stopPropagation();setColorPickerLineId(current => current === line.variantId ? '' : line.variantId)}}/><input aria-label="Nombre del color" value={line.color ?? ''} placeholder="Color" onChange={event => updateLine(line.variantId, 'color', event.target.value)}/></div>
                        {colorPickerLineId === line.variantId && <div className="entry-color-popover" onClick={event => event.stopPropagation()}><div className="entry-color-swatches">{colors.map(color => <button type="button" key={color.name} title={color.name} aria-label={color.name} style={{background:color.hex}} onClick={() => {updateLine(line.variantId,'color',color.name);updateLine(line.variantId,'colorHex',color.hex);setColorPickerLineId('')}}/>)}</div><label>Color personalizado<input aria-label="Tono personalizado" type="color" value={line.colorHex || '#777777'} onChange={event => updateLine(line.variantId,'colorHex',event.target.value)}/></label></div>}
                        <input className="entry-size" aria-label="Talla" value={line.size ?? ''} placeholder="Talla" onChange={event => updateLine(line.variantId, 'size', event.target.value)}/></> : <span>{line.color || '—'} · {line.size || 'Talla única'}</span>}
                    </td>
                    <td><span className={line.isDraft ? 'erp-pill warning' : photo.ok ? 'erp-pill good' : 'erp-pill warning'}>{photo.label}</span></td>
                    <td><input aria-label={'Cantidad ' + (line.sku || line.productName)} type="number" min="1" step="1" value={line.quantity} onChange={event => updateLine(line.variantId, 'quantity', event.target.value)}/></td>
                    <td><input aria-label={'Coste ' + (line.sku || line.productName)} type="number" min="0" step="0.01" value={line.unitCost} placeholder="0.00" onChange={event => updateLine(line.variantId, 'unitCost', event.target.value)}/></td>
                    <td className="entry-sale-weight"><input aria-label={'Precio venta ' + (line.sku || line.productName)} type="number" min="0" step="0.01" value={line.salePrice} placeholder="Venta" onChange={event => updateLine(line.variantId, 'salePrice', event.target.value)}/><input aria-label={'Peso unitario en libras ' + (line.sku || line.productName)} type="number" min="0.0001" step="0.0001" value={line.weightLb} placeholder="Peso lb" onChange={event => updateLine(line.variantId, 'weightLb', event.target.value)}/></td>
                    <td>{money((Number(line.quantity) || 0) * (Number(line.unitCost) || 0))}</td>
                    <td><button className="erp-icon-button" type="button" aria-label={'Quitar ' + line.sku} onClick={event => { event.stopPropagation(); setLines(current => current.filter(item => item.variantId !== line.variantId)); if (selectedLineId === line.variantId) setSelectedLineId('') }}>×</button></td>
                  </tr>
                })}
                {!lines.length && <tr><td colSpan={8} className="erp-empty-cell">Importa un Excel de SHEIN, carga productos del catálogo o crea el primero para empezar.</td></tr>}
              </tbody>
            </table>
          </div>
          {lineErrors.length > 0 && <p className="erp-validation-note">{lineErrors.length} línea(s) pendientes: completa cantidad, coste de compra positivo, precio de venta y peso; confirma también las coincidencias marcadas para revisión.</p>}
          <div className="erp-entry-summary">
            <div><span>Variantes</span><strong>{lines.length}</strong></div>
            <div><span>Unidades</span><strong>{units}</strong></div>
            <div><span>Peso total</span><strong>{totalWeight.toFixed(2)} lb</strong></div>
            <div><span>Total compra</span><strong>{money(merchandiseTotal)}</strong></div>
            <div><span>Valor de venta previsto</span><strong>{money(saleValue)}</strong></div>
          </div>
        </section>
        <div className="erp-form-footer"><span>{missingPhotos > 0 ? missingPhotos + ' variante(s) necesitan una foto específica por SKU.' : canRegister ? 'Todo listo para registrar la recepción.' : 'Completa las filas pendientes para activar el registro.'}</span><button type="button" className="erp-button primary large" disabled={!canRegister || busy === 'register'} onClick={() => void registerEntry()}>{busy === 'register' ? 'Registrando…' : 'Registrar entrada y actualizar inventario'}</button></div>
      </div>

      <section className="erp-card erp-history">
        <button type="button" className="erp-history-toggle" onClick={() => setHistoryOpen(value => !value)}><div><span className="erp-eyebrow">HISTORIAL</span><h2>Entradas registradas</h2></div><span>{historyOpen ? 'Ocultar' : 'Ver historial'} ↗</span></button>
        {historyOpen && <div className="erp-history-list">
          {purchases.map(purchase => {
            const items = itemsByPurchase[purchase.id] ?? []
            const duties = dutyByPurchase[purchase.id] ?? []
            const totalUnits = items.reduce((sum, item) => sum + item.quantity, 0)
            const merchandise = items.reduce((sum, item) => sum + item.quantity * Number(item.unit_cost), 0)
            const landed = merchandise + items.reduce((sum, item) => sum + Number(item.allocated_cost_usd), 0)
            const expanded = activePurchase === purchase.id
            return <article className="erp-history-entry" key={purchase.id}>
              <button type="button" className="erp-history-row" onClick={() => setActivePurchase(expanded ? '' : purchase.id)}>
                <span><strong>{new Date(purchase.purchase_date + 'T12:00:00').toLocaleDateString('es')}</strong><small>{purchase.notes || 'Sin notas'} · {items.length} variantes · {totalUnits} unidades</small></span>
                <span><strong>{money(landed)}</strong><small>Mercancía {money(merchandise)} · Impuestos {money(landed - merchandise)}</small></span>
                <span className="erp-chevron">{expanded ? '−' : '+'}</span>
              </button>
              {expanded && <div className="erp-history-detail">
                <div className="erp-table-wrap"><table className="erp-data-table compact"><thead><tr><th>Producto / SKU</th><th>Unidades</th><th>Compra</th><th>Coste asignado</th><th>Venta</th></tr></thead><tbody>
                  {items.map(item => <tr key={item.id}><td>{item.product_variants?.products?.name ?? 'Producto'}<small>{item.product_variants?.sku ?? item.variant_id.slice(0, 8)}</small></td><td>{item.quantity}</td><td>{money(item.quantity * Number(item.unit_cost))}</td><td>{money(Number(item.allocated_cost_usd))}</td><td>{money(item.quantity * Number(item.unit_sale_price_usd ?? 0))}</td></tr>)}
                </tbody></table></div>
                <div className="erp-duty-heading"><div><h3>Impuestos recibidos</h3><p>Cada llegada se registra por separado y aumenta el coste de adquisición.</p></div></div>
                <div className="erp-duty-list">{duties.map(batch => <div key={batch.id}><span>{new Date(batch.received_on + 'T12:00:00').toLocaleDateString('es')}</span><strong>{money(Number(batch.amount_usd))}</strong><small>{Number(batch.weight_lb).toFixed(2)} lb</small></div>)}{!duties.length && <p>No hay lotes de impuestos para esta entrada.</p>}</div>
                <form className="erp-duty-form" onSubmit={addDuty}>
                  <strong>Registrar nuevo lote de impuesto</strong>
                  <label>Fecha<input type="date" value={dutyDate} onChange={event => setDutyDate(event.target.value)} required/></label>
                  <label>Importe USD<input type="number" min="0.01" step="0.01" value={dutyAmount} onChange={event => setDutyAmount(event.target.value)} placeholder="0.00" required/></label>
                  <label>Peso recibido (lb)<input type="number" min="0.0001" step="0.0001" value={dutyWeight} onChange={event => setDutyWeight(event.target.value)} placeholder="0.00" required/></label>
                  <button className="erp-button secondary" disabled={busy === 'duty' || !items.length}>{busy === 'duty' ? 'Registrando…' : 'Añadir impuesto'}</button>
                </form>
              </div>}
            </article>
          })}
          {!purchases.length && <p className="erp-empty-cell">Todavía no hay entradas registradas.</p>}
        </div>}
      </section>
    </div>
  </main>
}
