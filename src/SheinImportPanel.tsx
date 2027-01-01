import { useMemo, useRef, useState } from 'react'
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
const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)

export default function SheinImportPanel({ variants, onImport, onClose }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<SheinImportRow[]>([])
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion>>({})
  const [sourceProductIds, setSourceProductIds] = useState<Record<string, string>>({})
  const [draftNames, setDraftNames] = useState<Record<string, string>>({})
  const [draftCategories, setDraftCategories] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [aiError, setAiError] = useState('')
  const [quantityConfirmed, setQuantityConfirmed] = useState(false)
  const groups = useMemo(() => groupSheinProducts(rows), [rows])
  const matched = rows.filter(row => Boolean(mapping[row.rowNumber]))

  async function readFile(file: File) {
    if (!supabase) { setError('Supabase no está configurado.'); return }
    if (file.size > 20 * 1024 * 1024) { setError('El Excel supera el límite de 20 MB.'); return }
    setBusy('read'); setError(''); setMessage(''); setAiError(''); setQuantityConfirmed(false)
    try {
      const data = await parseXlsx(file)
      const parsed = parseSheinCart(data.headers, data.rows)
      setRows(parsed)
      setFileName(file.name)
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
      setMessage('Excel leído: ' + parsed.length + ' líneas y ' + new Set(parsed.map(row => row.externalProductId)).size + ' productos SHEIN. Revisa las cantidades y las variantes antes de añadir.')
    } catch (cause) {
      setRows([])
      setError(cause instanceof Error ? cause.message : 'No se pudo leer el Excel.')
    } finally { setBusy('') }
  }

  async function enrich() {
    if (!supabase || !groups.length) return
    setBusy('ai'); setAiError('')
    const all: Suggestion[] = []
    const pendingGroups = groups.filter(group => !suggestions[group.externalProductId])
    if (!pendingGroups.length) { setMessage('Todos los productos ya tienen una propuesta guardada en la memoria de LIBRE.'); return }
    try {
      for (let offset = 0; offset < pendingGroups.length; offset += 25) {
        const batch = pendingGroups.slice(offset, offset + 25)
        const { data, error: invokeError } = await supabase.functions.invoke('shein-catalog-enrich', {
          body: { products: batch.map(group => ({ externalProductId: group.externalProductId, originalTitle: group.originalTitle, sourceUrl: group.sourceUrl })) },
        })
        if (invokeError) {
          const context = (invokeError as { context?: unknown }).context
          const payload = context instanceof Response ? await context.clone().json().catch(() => null) as { error?: string } | null : null
          throw new Error(payload?.error ?? invokeError.message)
        }
        if (data?.error) throw new Error(data.error)
        all.push(...(data?.products ?? []))
      }
      const indexed: Record<string, Suggestion> = {}
      all.forEach(item => { indexed[item.externalProductId] = item })
      setSuggestions(current => ({ ...current, ...indexed }))
      setDraftNames(current => {
        const next = { ...current }
        for (const item of all) {
          const group = groups.find(candidate => candidate.externalProductId === item.externalProductId)
          if (!next[item.externalProductId] || next[item.externalProductId] === (group ? fallbackName(group.originalTitle) : '')) next[item.externalProductId] = item.suggestedName
        }
        return next
      })
      setDraftCategories(current => {
        const next = { ...current }
        for (const item of all) if (!next[item.externalProductId] || next[item.externalProductId] === 'Otros') next[item.externalProductId] = item.suggestedCategory
        return next
      })
      setMessage('Gemini ha propuesto nombres y categorías para ' + all.length + ' productos. Revisa cada sugerencia; no se publica ni se crea nada automáticamente.')
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : 'No se pudo conectar con Gemini.')
    } finally { setBusy('') }
  }

  async function createDraftProducts() {
    if (!supabase || !rows.length) return
    if (!quantityConfirmed && rows.some(row => row.currency === 'USD' && !row.warnings.some(warning => warning.startsWith('Precio no válido')))) { setError('Confirma primero que has revisado las cantidades del carrito; Share-A-Cart suele exportarlas como 1.'); return }
    const pending = groups.filter(group => !sourceProductIds[group.externalProductId] && !group.rows.some(row => Boolean(mapping[row.rowNumber])))
    if (!pending.length) { setMessage('Todos los productos ya están vinculados a productos LIBRE. Vincula las variantes pendientes en la tabla.'); return }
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
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron crear los borradores SHEIN.')
    } finally { setBusy('') }
  }

  async function saveMappingsAndImport() {
    if (!supabase) return
    const selected = rows.filter(row => Boolean(mapping[row.rowNumber]) && row.currency === 'USD' && !row.warnings.some(warning => warning.startsWith('Precio no válido')))
    if (selected.length && !quantityConfirmed) { setError('Confirma primero que has revisado las cantidades del carrito; Share-A-Cart suele exportarlas como 1.'); return }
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
      } else {
        setMessage('Memoria SHEIN guardada. Puedes crear ahora los borradores de los productos nuevos que siguen sin vincular.')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron guardar los vínculos SHEIN.')
    } finally { setBusy('') }
  }

  return <section className="erp-picker shein-import-panel">
    <div className="erp-picker-head">
      <div><h3>Importar carrito de SHEIN</h3><p>Lee el Excel de Share-A-Cart, reconoce productos anteriores y conserva los identificadores originales.</p></div>
      <button type="button" className="erp-icon-button" onClick={onClose} aria-label="Cerrar importador">×</button>
    </div>
    <div className="shein-import-upload">
      <div><strong>{fileName || 'Importa tu carrito de Share-A-Cart'}</strong><small>Excel .xlsx · no modifica existencias hasta registrar la entrada</small></div>
      <input ref={fileRef} className="erp-hidden-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.currentTarget.value = '' }}/>
      <button type="button" className="erp-button secondary" onClick={() => fileRef.current?.click()} disabled={busy === 'read'}>{busy === 'read' ? 'Leyendo Excel…' : 'Importar Excel'}</button>
    </div>
    {error && <p className="erp-validation-note">{error}</p>}
    {message && <p className="erp-inline-note">{message}</p>}
    {rows.length > 0 && <>
      <div className="shein-import-summary">
        <span><strong>{groups.length}</strong> productos</span>
        <span><strong>{rows.length}</strong> líneas/variantes</span>
        <span><strong>{matched.length}</strong> vinculadas</span>
        <span><strong>{money(rows.reduce((sum, row) => sum + row.landedUnitCostUsd * row.quantity, 0))}</strong> coste importado</span>
      </div>
      <div className="shein-import-actions">
        <p>El factor ×1.08 se aplica solo al precio del Excel. Todas las cantidades iniciales están sujetas a revisión.</p>
        <button type="button" className="erp-button secondary" onClick={() => void enrich()} disabled={busy === 'ai'}>{busy === 'ai' ? 'Gemini está analizando…' : '✦ Sugerir nombres y categorías con Gemini'}</button>
      </div>
      <label className="shein-quantity-confirm"><input type="checkbox" checked={quantityConfirmed} onChange={event => setQuantityConfirmed(event.target.checked)}/><span><strong>He revisado las cantidades del carrito.</strong><small>Share-A-Cart exporta 1 por defecto; confirmar esto evita recibir cantidades equivocadas.</small></span></label>
      {aiError && <p className="erp-validation-note">{aiError}</p>}
      <section className="shein-draft-section">
        <div className="erp-picker-variant-head"><strong>Preparar productos nuevos</strong><span>{groups.filter(group => !sourceProductIds[group.externalProductId]).length} sin vincular</span></div>
        <p>Los borradores se crean ocultos, con precio de venta $0 y peso pendiente. No se publican ni se registra inventario hasta que completes la revisión.</p>
        <p>Si el carrito mezcla productos que ya existen y productos nuevos, guarda primero los vínculos existentes; después crea los borradores restantes.</p>
        <div className="shein-draft-grid">{groups.map(group => {
          const linked = Boolean(sourceProductIds[group.externalProductId])
          const suggestion = suggestions[group.externalProductId]
          return <article key={group.externalProductId}>
            <div><strong>{draftNames[group.externalProductId] || suggestion?.suggestedName || 'Nuevo producto'}</strong><small>SHEIN {group.externalProductId} · {group.rows.length} variante(s) {linked ? '· Ya vinculado' : '· Nuevo'}</small></div>
            <label>Nombre comercial<input value={draftNames[group.externalProductId] ?? ''} onChange={event => setDraftNames(current => ({ ...current, [group.externalProductId]: event.target.value }))} disabled={linked}/></label>
            <label>Categoría<input value={draftCategories[group.externalProductId] ?? 'Otros'} onChange={event => setDraftCategories(current => ({ ...current, [group.externalProductId]: event.target.value }))} disabled={linked}/></label>
          </article>
        })}</div>
        <button type="button" className="erp-button secondary" onClick={() => void createDraftProducts()} disabled={busy === 'create-drafts' || !groups.some(group => !sourceProductIds[group.externalProductId] && !group.rows.some(row => Boolean(mapping[row.rowNumber])))}>{busy === 'create-drafts' ? 'Creando borradores…' : 'Crear borradores y añadir variantes a la entrada'}</button>
      </section>
      <div className="erp-table-wrap">
        <table className="erp-data-table shein-import-table">
          <thead><tr><th>Producto SHEIN / ID</th><th>Variante origen</th><th>Cantidad</th><th>Precio ×1.08</th><th>Vincular con LIBRE</th></tr></thead>
          <tbody>{rows.map(row => {
            const suggestion = suggestions[row.externalProductId]
            return <tr key={row.rowNumber}>
              <td><strong>{suggestion?.suggestedName ?? row.originalTitle}</strong><small>ID {row.externalProductId} · línea {row.rowNumber}</small>{suggestion && <small>{suggestion.suggestedCategory} · confianza {Math.round(suggestion.confidence * 100)}%</small>}</td>
              <td>{row.sizeNormalized ?? row.sizeRaw ?? 'Sin talla'}<small>{row.sourceSku ?? 'Sin SKU'}{row.attributes.length ? ' · ' + row.attributes.map(attr => attr.attr_value_id).join('/') : ''}</small>{row.warnings.map(warning => <small className='shein-warning' key={warning}>{warning}</small>)}</td>
              <td><input aria-label={'Cantidad SHEIN fila ' + row.rowNumber} type="number" min="1" step="1" value={row.quantity} onChange={event => setRows(current => current.map(item => item.rowNumber === row.rowNumber ? { ...item, quantity: Math.max(1, Math.trunc(Number(event.target.value) || 1)), warnings: item.warnings.filter(warning => !warning.startsWith('Cantidad exportada')) } : item))}/>{row.warnings.some(warning => warning.startsWith('Cantidad exportada')) && <small className="shein-warning">Confirmar cantidad</small>}</td>
              <td>{row.currency === 'USD' ? money(row.landedUnitCostUsd) : 'Revisar moneda'}<small>Original {row.currency === 'USD' ? money(row.priceUsd) : row.priceUsd.toFixed(2) + ' ' + row.currency}</small></td>
              <td><select aria-label={'Variante LIBRE fila ' + row.rowNumber} value={mapping[row.rowNumber] ?? ''} disabled={row.currency !== 'USD' || row.warnings.some(warning => warning.startsWith('Precio no válido'))} onChange={event => setMapping(current => ({ ...current, [row.rowNumber]: event.target.value }))}><option value="">Sin vincular — elegir…</option>{variants.map(variant => <option key={variant.id} value={variant.id}>{variant.products?.name ?? 'Producto'} · {variant.color ?? 'Color único'} · {variant.size ?? 'Única'} · {variant.sku}</option>)}</select></td>
            </tr>
          })}</tbody>
        </table>
      </div>
      <div className="erp-picker-footer"><span>{matched.filter(row => row.currency === 'USD' && !row.warnings.some(warning => warning.startsWith('Precio no válido'))).length} de {rows.length} líneas válidas USD vinculadas. Las líneas con precio inválido o moneda distinta no se añadirán.</span><button type="button" className="erp-button primary" onClick={() => void saveMappingsAndImport()} disabled={busy === 'save'}>{busy === 'save' ? 'Guardando…' : matched.some(row => row.currency === 'USD') ? 'Guardar memoria y añadir a entrada' : 'Guardar memoria SHEIN'}</button></div>
    </>}
  </section>
}
