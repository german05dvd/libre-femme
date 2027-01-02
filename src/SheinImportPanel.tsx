import { useEffect, useMemo, useRef, useState } from 'react'
import { parseXlsx } from './lib/entry-import'
import { groupSheinProducts, parseSheinCart, type SheinImportRow } from './lib/shein-import'
import { supabase } from './lib/supabase'

type ImportVariant = { id: string; product_id: string; sku: string; color: string | null; color_hex: string | null; size: string | null; sale_price: number; weight_lb: number | null; is_active: boolean; products: { id: string; name: string; slug: string; category: string | null; description: string | null; status: string } | null }
type Suggestion = { externalProductId: string; suggestedName: string; suggestedCategory: string; description: string; productType: string; attributes: Record<string, string>; confidence: number }
type Props = {
  variants: ImportVariant[]
  onImport: (rows: Array<{ row: SheinImportRow; variant: ImportVariant }>) => void
  onClose: () => void
}
const fingerprint = (row: SheinImportRow) => row.attributes.length
  ? JSON.stringify([...row.attributes].sort((a, b) => a.attr_id.localeCompare(b.attr_id)))
  : row.sourceSku ? 'sku:' + row.sourceSku.toLowerCase() + '|size:' + (row.sizeNormalized ?? '').toLowerCase()
    : row.sizeNormalized ? 'size:' + row.sizeNormalized.toLowerCase() : 'unresolved:' + row.rowNumber
const fallbackName = (title: string) => {
  const cleaned = title.replace(/\bSHEIN\b/gi, '').replace(/\s+/g, ' ').split(/[,.!?]/)[0].trim()
  if (cleaned.length <= 56) return cleaned
  return cleaned.slice(0, 56).replace(/\s+\S*$/, '').trim()
}
type SavedSheinPanel = {
  rows?: SheinImportRow[]
  mapping?: Record<string, string>
  suggestions?: Record<string, Suggestion>
  sourceProductIds?: Record<string, string>
  draftNames?: Record<string, string>
  draftCategories?: Record<string, string>
}
const SHEIN_PANEL_KEY = 'libre-shein-import-panel-v1'
function readSheinPanel(): SavedSheinPanel {
  try {
    const value = sessionStorage.getItem(SHEIN_PANEL_KEY)
    return value ? JSON.parse(value) as SavedSheinPanel : {}
  } catch { return {} }
}
const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)

export default function SheinImportPanel({ variants, onImport, onClose }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [rows, setRows] = useState<SheinImportRow[]>(() => readSheinPanel().rows || [])
  const [mapping, setMapping] = useState<Record<string, string>>(() => readSheinPanel().mapping || {})
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion>>(() => readSheinPanel().suggestions || {})
  const [sourceProductIds, setSourceProductIds] = useState<Record<string, string>>(() => readSheinPanel().sourceProductIds || {})
  const [draftNames, setDraftNames] = useState<Record<string, string>>(() => readSheinPanel().draftNames || {})
  const [draftCategories, setDraftCategories] = useState<Record<string, string>>(() => readSheinPanel().draftCategories || {})
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [aiError, setAiError] = useState('')
  const groups = useMemo(() => groupSheinProducts(rows), [rows])

  useEffect(() => {
    const saved = readSheinPanel()
    if (!saved.rows?.length) fileRef.current?.click()
  }, [])

  useEffect(() => {
    try { sessionStorage.setItem(SHEIN_PANEL_KEY, JSON.stringify({ rows, mapping, suggestions, sourceProductIds, draftNames, draftCategories })) }
    catch { /* Import continues if browser storage is unavailable. */ }
  }, [rows, mapping, suggestions, sourceProductIds, draftNames, draftCategories])

  function startNewImport() {
    if (busy) return
    setRows([])
    setMapping({})
    setSuggestions({})
    setSourceProductIds({})
    setDraftNames({})
    setDraftCategories({})
    setMessage('')
    setError('')
    setAiError('')
    try { sessionStorage.removeItem(SHEIN_PANEL_KEY) } catch { /* Continue without browser storage. */ }
    if (fileRef.current) {
      fileRef.current.value = ''
      fileRef.current.click()
    }
  }

  async function readFile(file: File) {
    if (!supabase) { setError('Supabase no está configurado.'); return }
    if (file.size > 20 * 1024 * 1024) { setError('El Excel supera el límite de 20 MB.'); return }
    setBusy('read'); setError(''); setMessage(''); setAiError('')
    try {
      const data = await parseXlsx(file)
      const parsed = parseSheinCart(data.headers, data.rows)
      setRows(parsed)
      const next: Record<string, string> = {}
      const { data: productLinks, error: productLinksError } = await supabase.from('supplier_product_sources')
        .select('external_product_id,product_id,normalized_title,suggested_category,ai_metadata').eq('supplier', 'shein')
      if (productLinksError) throw productLinksError
      const { data: variantLinks, error: variantLinksError } = await supabase.from('supplier_variant_sources')
        .select('external_product_id,attribute_fingerprint,variant_id').eq('supplier', 'shein')
      if (variantLinksError) throw variantLinksError
      const previousSuggestions: Record<string, Suggestion> = {}
      for (const source of productLinks ?? []) {
        if (source.normalized_title) {
          const metadata = source.ai_metadata ?? {}
          previousSuggestions[source.external_product_id] = {
            externalProductId: source.external_product_id,
            suggestedName: source.normalized_title,
            suggestedCategory: source.suggested_category ?? 'Otros',
            description: metadata.description ?? '',
            productType: metadata.productType ?? '',
            attributes: metadata.attributes ?? {},
            confidence: Number(metadata.confidence ?? 0),
          }
        }
      }
      setSuggestions(previousSuggestions)
      const linkedProducts: Record<string, string> = {}
      for (const source of productLinks ?? []) if (source.product_id) linkedProducts[source.external_product_id] = source.product_id
      setSourceProductIds(linkedProducts)
      setDraftNames(Object.fromEntries(parsed.map(row => [row.externalProductId, previousSuggestions[row.externalProductId]?.suggestedName ?? fallbackName(row.originalTitle)])))
      setDraftCategories(Object.fromEntries(parsed.map(row => [row.externalProductId, previousSuggestions[row.externalProductId]?.suggestedCategory ?? 'Otros'])))
      await enrichProducts(groupSheinProducts(parsed), previousSuggestions)
      for (const row of parsed) {
        const exact = (variantLinks ?? []).find(link => link.external_product_id === row.externalProductId
          && link.attribute_fingerprint === fingerprint(row) && link.variant_id)
        if (exact) { next[row.rowNumber] = exact.variant_id; continue }
        const productId = (productLinks ?? []).find(link => link.external_product_id === row.externalProductId)?.product_id
        if (productId) {
          const candidates = variants.filter(variant => variant.product_id === productId)
          const bySize = candidates.filter(variant => (variant.size ?? '').toLowerCase() === (row.sizeNormalized ?? '').toLowerCase())
          if (bySize.length === 1) next[row.rowNumber] = bySize[0].id
          else if (candidates.length === 1) next[row.rowNumber] = candidates[0].id
        }
      }
      setMapping(next)
    } catch (cause) {
      setRows([])
      setError(cause instanceof Error ? cause.message : 'No se pudo leer el Excel.')
    } finally { setBusy('') }
  }

  async function enrichProducts(targetGroups: ReturnType<typeof groupSheinProducts>, existing: Record<string, Suggestion>) {
    if (!supabase || !targetGroups.length) return
    const pendingGroups = targetGroups.filter(group => !existing[group.externalProductId])
    if (!pendingGroups.length) {
      setMessage('Los nombres de estos productos ya estaban normalizados y guardados.')
      return
    }
    setBusy('ai')
    setAiError('')
    setMessage('Gemini está normalizando automáticamente los nombres y categorías…')
    const all: Suggestion[] = []
    try {
      for (let offset = 0; offset < pendingGroups.length; offset += 3) {
        const batch = pendingGroups.slice(offset, offset + 3)
        const { data, error: invokeError } = await supabase.functions.invoke('shein-catalog-enrich', {
          body: { products: batch.map(group => ({ externalProductId: group.externalProductId, originalTitle: group.originalTitle, sourceUrl: group.sourceUrl })) },
        })
        if (invokeError) {
          const context = (invokeError as { context?: unknown }).context
          let detail = ''
          if (context instanceof Response) {
            const payload = await context.clone().json().catch(() => null) as { error?: string; code?: string; status?: number; model?: string; finishReason?: string; responsePreview?: string } | null
            detail = [payload?.code, payload?.error, payload?.status ? 'HTTP ' + payload.status : '', payload?.model ? 'Modelo: ' + payload.model : '', payload?.finishReason ? 'Finalización: ' + payload.finishReason : '', payload?.responsePreview ? 'Respuesta: ' + payload.responsePreview : ''].filter(Boolean).join(' · ')
          } else if (context && typeof context === 'object') {
            const value = context as { status?: number; statusText?: string }
            detail = [value.status ? 'HTTP ' + value.status : '', value.statusText].filter(Boolean).join(' · ')
          }
          throw new Error([detail, invokeError.message].filter(Boolean).join(' — '))
        }
        if (data?.error) throw new Error([data.code, data.error, data.status ? 'HTTP ' + data.status : '', data.model ? 'Modelo: ' + data.model : '', data.finishReason ? 'Finalización: ' + data.finishReason : '', data.responsePreview ? 'Respuesta: ' + data.responsePreview : ''].filter(Boolean).join(' — '))
        const received = Array.isArray(data?.products) ? data.products as Suggestion[] : []
        if (received.length !== batch.length) throw new Error('Gemini respondió con ' + received.length + ' de ' + batch.length + ' productos. Revisa la configuración de la función y vuelve a intentarlo.')
        all.push(...received)
        const batchIndexed: Record<string, Suggestion> = {}
        received.forEach(item => { batchIndexed[item.externalProductId] = item })
        setSuggestions(current => ({ ...current, ...batchIndexed }))
        setDraftNames(current => {
          const next = { ...current }
          received.forEach(item => { next[item.externalProductId] = item.suggestedName })
          return next
        })
        setDraftCategories(current => {
          const next = { ...current }
          received.forEach(item => { next[item.externalProductId] = item.suggestedCategory })
          return next
        })
        setMessage('Gemini procesó ' + Math.min(offset + batch.length, pendingGroups.length) + ' de ' + pendingGroups.length + ' productos…')
      }
      const indexed: Record<string, Suggestion> = {}
      all.forEach(item => { indexed[item.externalProductId] = item })
      setSuggestions(current => ({ ...current, ...indexed }))
      setDraftNames(current => {
        const next = { ...current }
        for (const item of all) next[item.externalProductId] = item.suggestedName
        return next
      })
      setDraftCategories(current => {
        const next = { ...current }
        for (const item of all) next[item.externalProductId] = item.suggestedCategory
        return next
      })
      setMessage('Gemini normalizó automáticamente ' + all.length + ' nombres.')
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : 'Error desconocido al procesar con Gemini.')
      setMessage('')
    } finally {
      setBusy('')
    }
  }

  async function createDraftProducts(): Promise<boolean> {
    if (!supabase || !rows.length) return false
    const pending = groups.filter(group => !sourceProductIds[group.externalProductId] && !group.rows.some(row => Boolean(mapping[row.rowNumber])))
    if (!pending.length) return true
    if (pending.some(group => !suggestions[group.externalProductId])) { setError('Gemini debe terminar de normalizar los nombres antes de crear los productos nuevos. Reintenta Gemini y vuelve a intentarlo.'); return false }
    setBusy('create-drafts'); setError('')
    const createdRows: Array<{ row: SheinImportRow; variant: ImportVariant }> = []
    const usedNames = new Set(variants.map(variant => variant.products?.name?.trim().toLocaleLowerCase()).filter(Boolean) as string[])
    try {
      for (const group of pending) {
        const suggested = suggestions[group.externalProductId]
        let name = (draftNames[group.externalProductId] || suggested?.suggestedName || fallbackName(group.originalTitle)).trim()
        if (!name) name = 'Producto SHEIN ' + group.externalProductId
        const baseName = name
        let nameSuffix = 0
        while (usedNames.has(name.toLocaleLowerCase())) {
          nameSuffix += 1
          name = baseName + ' ' + group.externalProductId.slice(-4) + (nameSuffix > 1 ? '-' + nameSuffix : '')
        }
        usedNames.add(name.toLocaleLowerCase())
        const uniqueRows = [...new Map(group.rows.map(row => [fingerprint(row), row])).values()]
        const sizeCounts = new Map<string, number>()
        uniqueRows.forEach(row => { const key = row.sizeNormalized ?? ''; sizeCounts.set(key, (sizeCounts.get(key) ?? 0) + 1) })
        const definitions = uniqueRows.map((row, index) => ({
          row,
          color: (sizeCounts.get(row.sizeNormalized ?? '') ?? 0) > 1 || (!row.sizeNormalized && uniqueRows.length > 1) ? 'Pendiente SHEIN ' + String(index + 1) : null,
          size: row.sizeNormalized,
        }))
        const slug = name.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + group.externalProductId.slice(-5)
        const description = [suggested?.description, 'Borrador importado de SHEIN. Revisar color, talla, precio de venta, peso y fotografías antes de publicar.'].filter(Boolean).join(' ')
        const { data: productId, error: createError } = await supabase.rpc('create_catalog_product', {
          p_name: name, p_slug: slug, p_category: draftCategories[group.externalProductId] || suggested?.suggestedCategory || 'Otros',
          p_description: description,
          p_variants: definitions.map(definition => ({ color: definition.color, color_hex: null, size: definition.size, sale_price: 0, weight_lb: null, is_active: true })),
        })
        if (createError || !productId) throw new Error('No se pudo crear ' + name + ': ' + (createError?.message ?? 'sin respuesta'))
        const { error: sourceError } = await supabase.rpc('link_shein_source_product', {
          p_external_product_id: group.externalProductId, p_original_title: group.originalTitle, p_source_url: group.sourceUrl,
          p_product_id: productId, p_normalized_title: name, p_suggested_category: draftCategories[group.externalProductId] || suggested?.suggestedCategory || 'Otros',
          p_ai_metadata: suggested ? { description: suggested.description, productType: suggested.productType, attributes: suggested.attributes, confidence: suggested.confidence } : {},
        })
        if (sourceError) throw sourceError
        setSourceProductIds(current => ({ ...current, [group.externalProductId]: productId as string }))
        const { data: productVariants, error: variantsError } = await supabase.from('product_variants')
          .select('id,product_id,sku,color,color_hex,size,sale_price,weight_lb,is_active,products(id,name,slug,category,description,status)')
          .eq('product_id', productId)
        if (variantsError) throw variantsError
        for (const definition of definitions) {
          const variant = (productVariants ?? []).find(item => item.color === definition.color && item.size === definition.size) as ImportVariant | undefined
          if (!variant) throw new Error('Se creó el borrador ' + name + ', pero no se pudo recuperar una de sus variantes. Actualiza la pantalla y vuelve a importar.')
          const { error: linkError } = await supabase.rpc('link_shein_source_variant', {
            p_external_product_id: group.externalProductId, p_attribute_fingerprint: fingerprint(definition.row), p_variant_id: variant.id,
            p_external_sku: definition.row.sourceSku, p_raw_sku_data: definition.row.skuDataRaw,
            p_raw_size: definition.row.sizeRaw, p_normalized_size: definition.row.sizeNormalized,
          })
          if (linkError) throw linkError
          for (const row of group.rows.filter(item => fingerprint(item) === fingerprint(definition.row) && item.currency === 'USD' && !item.warnings.some(warning => warning.startsWith('Precio no válido')))) {
            createdRows.push({ row, variant })
          }
        }
      }
      if (createdRows.length) {
        onImport(createdRows)
        setMessage(createdRows.length + ' línea(s) añadidas. Se crearon productos en borrador; revisa precios de venta, pesos y fotos antes de registrar o publicar.')
        onClose()
      }
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron crear los borradores SHEIN.')
      return false
    } finally { setBusy('') }
  }

  async function saveMappingsAndImport(): Promise<boolean> {
    if (!supabase) return false
    const selected = rows.filter(row => Boolean(mapping[row.rowNumber]) && row.currency === 'USD' && !row.warnings.some(warning => warning.startsWith('Precio no válido')))
    setBusy('save'); setError('')
    const newlyLinkedProducts: Record<string, string> = {}
    try {
      for (const group of groups) {
        const groupRows = group.rows
        const selectedGroupRows = groupRows.filter(row => Boolean(mapping[row.rowNumber]) && row.currency === 'USD')
        const mappedProducts = [...new Set(selectedGroupRows.map(row => variants.find(item => item.id === mapping[row.rowNumber])?.product_id).filter(Boolean))]
        if (mappedProducts.length > 1) throw new Error('El producto SHEIN ' + group.externalProductId + ' está vinculado a más de un producto LIBRE. Corrige sus asociaciones.')
        const productId = mappedProducts[0] ?? null
        if (productId) newlyLinkedProducts[group.externalProductId] = productId
        const linkedVariant = selectedGroupRows.map(row => variants.find(item => item.id === mapping[row.rowNumber])).find(item => item !== undefined)
        const suggestion = suggestions[group.externalProductId]
        const { error: productError } = await supabase.rpc('link_shein_source_product', {
          p_external_product_id: group.externalProductId,
          p_original_title: group.originalTitle,
          p_source_url: group.sourceUrl,
          p_product_id: productId,
          p_normalized_title: linkedVariant?.products?.name ?? suggestion?.suggestedName ?? null,
          p_suggested_category: suggestion?.suggestedCategory ?? null,
          p_ai_metadata: suggestion ? { description: suggestion.description, productType: suggestion.productType, attributes: suggestion.attributes, confidence: suggestion.confidence } : {},
        })
        if (productError) throw productError
        for (const row of groupRows) {
          const { error: variantError } = await supabase.rpc('link_shein_source_variant', {
            p_external_product_id: row.externalProductId,
            p_attribute_fingerprint: fingerprint(row),
            p_variant_id: mapping[row.rowNumber] && row.currency === 'USD' ? mapping[row.rowNumber] : null,
            p_external_sku: row.sourceSku,
            p_raw_sku_data: row.skuDataRaw,
            p_raw_size: row.sizeRaw,
            p_normalized_size: row.sizeNormalized,
          })
          if (variantError) throw variantError
        }
      }
      setSourceProductIds(current => ({ ...current, ...newlyLinkedProducts }))
      if (selected.length) {
        onImport(selected.map(row => ({ row, variant: variants.find(item => item.id === mapping[row.rowNumber])! })))
        setMapping({})
      }
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron guardar los vínculos SHEIN.')
      return false
    } finally { setBusy('') }
  }

  async function importIntoEntry() {
    if (busy) return
    const linked = await saveMappingsAndImport()
    if (!linked) return
    const created = await createDraftProducts()
    if (created) onClose()
  }

  return <section className="erp-picker shein-import-panel" aria-label="Importar Excel de SHEIN">
    <input ref={fileRef} className="erp-hidden-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.currentTarget.value = '' }}/>
    {rows.length === 0 && busy !== 'read' && <p className="erp-inline-note">Selecciona un archivo Excel .xlsx desde tu computadora.</p>}
    {rows.length > 0 && <div className="erp-picker-footer"><button type="button" className="erp-button secondary" onClick={startNewImport} disabled={busy !== ''}>Importar otro Excel</button></div>}
    {busy === 'read' && <p className="erp-inline-note" role="status">Leyendo y validando el archivo…</p>}
    {busy === 'ai' && <p className="erp-inline-note" role="status">Gemini está normalizando los nombres automáticamente…</p>}
    {error && <p className="erp-validation-note" role="alert">{error}</p>}
    {aiError && <div className="erp-validation-note" role="alert"><strong>No se pudo completar la normalización con Gemini.</strong><p>{aiError}</p><button type="button" className="erp-button secondary" onClick={() => void enrichProducts(groups, suggestions)} disabled={busy === 'ai'}>Reintentar Gemini</button></div>}
    {message && <p className="erp-inline-note" role="status">{message}</p>}
    {rows.length > 0 && <>
      <div className="shein-draft-section">
        <p>Gemini prepara los nombres y categorías. Los productos que aún no existen en LIBRE se crearán automáticamente como borradores; las líneas se añadirán a la tabla habitual de recepción.</p>
      </div>
      <details className="shein-advanced-review">
        <summary>Revisión avanzada (opcional): nombres, cantidades y vínculos</summary>
        <div className="erp-table-wrap">
        <table className="erp-data-table shein-import-table">
          <thead><tr><th>Producto</th><th>Variante</th><th>Cantidad</th><th>Coste</th><th>Vincular con LIBRE</th></tr></thead>
          <tbody>{rows.map(row => {
            const suggestion = suggestions[row.externalProductId]
            return <tr key={row.rowNumber}>
              <td><strong>{suggestion?.suggestedName ?? draftNames[row.externalProductId] ?? row.originalTitle}</strong><small>ID SHEIN {row.externalProductId}</small></td>
              <td>{row.sizeNormalized ?? row.sizeRaw ?? 'Sin talla'}<small>{row.sourceSku ?? 'Sin SKU'}{row.attributes.length ? ' · ' + row.attributes.map(attr => attr.attr_value_id).join('/') : ''}</small>{row.warnings.map(warning => <small className='shein-warning' key={warning}>{warning}</small>)}</td>
              <td><input aria-label={'Cantidad SHEIN fila ' + row.rowNumber} type="number" min="1" step="1" value={row.quantity} onChange={event => setRows(current => current.map(item => item.rowNumber === row.rowNumber ? { ...item, quantity: Math.max(1, Math.trunc(Number(event.target.value) || 1)), warnings: item.warnings.filter(warning => !warning.startsWith('Cantidad exportada')) } : item))}/></td>
              <td>{row.currency === 'USD' ? money(row.landedUnitCostUsd) : 'Revisar moneda'}<small>Original {row.currency === 'USD' ? money(row.priceUsd) : row.priceUsd.toFixed(2) + ' ' + row.currency}</small></td>
              <td><select aria-label={'Variante LIBRE fila ' + row.rowNumber} value={mapping[row.rowNumber] ?? ''} disabled={row.currency !== 'USD' || row.warnings.some(warning => warning.startsWith('Precio no válido'))} onChange={event => setMapping(current => ({ ...current, [row.rowNumber]: event.target.value }))}><option value="">Sin vincular — elegir…</option>{variants.map(variant => <option key={variant.id} value={variant.id}>{variant.products?.name ?? 'Producto'} · {variant.color ?? 'Color único'} · {variant.size ?? 'Única'} · {variant.sku}</option>)}</select></td>
            </tr>
          })}</tbody>
        </table>
        </div>
      </details>
      <div className="erp-picker-footer">
        <span>{rows.length} líneas listas · {groups.length} productos SHEIN</span>
        <button type="button" className="erp-button primary" onClick={() => void importIntoEntry()} disabled={busy !== '' || Boolean(aiError) || groups.some(group => !sourceProductIds[group.externalProductId] && !group.rows.some(row => Boolean(mapping[row.rowNumber])) && !suggestions[group.externalProductId])}>
          {busy === 'save' || busy === 'create-drafts' ? 'Preparando entrada…' : 'Añadir a la entrada'}
        </button>
      </div>
    </>}
  </section>
}
