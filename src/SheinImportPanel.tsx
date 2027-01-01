import { useMemo, useRef, useState } from 'react'
import { parseXlsx } from './lib/entry-import'
import { groupSheinProducts, parseSheinCart, type SheinImportRow } from './lib/shein-import'
import { supabase } from './lib/supabase'

type ImportVariant = { id: string; product_id: string; sku: string; color: string | null; size: string | null; products: { name: string } | null }
type Suggestion = { externalProductId: string; suggestedName: string; suggestedCategory: string; description: string; productType: string; attributes: Record<string, string>; confidence: number }
type Props = {
  variants: ImportVariant[]
  onImport: (rows: Array<{ row: SheinImportRow; variantId: string }>) => void
  onClose: () => void
}
const fingerprint = (row: SheinImportRow) => row.attributes.length
  ? JSON.stringify([...row.attributes].sort((a, b) => a.attr_id.localeCompare(b.attr_id)))
  : row.sourceSku ? 'sku:' + row.sourceSku.toLowerCase() + '|size:' + (row.sizeNormalized ?? '').toLowerCase()
    : row.sizeNormalized ? 'size:' + row.sizeNormalized.toLowerCase() : 'unresolved:' + row.rowNumber
const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)

export default function SheinImportPanel({ variants, onImport, onClose }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<SheinImportRow[]>([])
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion>>({})
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [aiError, setAiError] = useState('')
  const groups = useMemo(() => groupSheinProducts(rows), [rows])
  const matched = rows.filter(row => Boolean(mapping[row.rowNumber]))

  async function readFile(file: File) {
    setBusy('read'); setError(''); setMessage(''); setAiError('')
    try {
      const data = await parseXlsx(file)
      const parsed = parseSheinCart(data.headers, data.rows)
      setRows(parsed)
      setFileName(file.name)
      const next: Record<string, string> = {}
      const { data: productLinks } = await supabase!.from('supplier_product_sources')
        .select('external_product_id,product_id,normalized_title,suggested_category,ai_metadata').eq('supplier', 'shein')
      const { data: variantLinks } = await supabase!.from('supplier_variant_sources')
        .select('external_product_id,attribute_fingerprint,variant_id').eq('supplier', 'shein')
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
      for (const row of parsed) {
        const exact = (variantLinks ?? []).find(link => link.external_product_id === row.externalProductId
          && link.attribute_fingerprint === fingerprint(row) && link.variant_id)
        if (exact) { next[row.rowNumber] = exact.variant_id; continue }
        const productId = (productLinks ?? []).find(link => link.external_product_id === row.externalProductId)?.product_id
        if (productId) {
          const candidates = variants.filter(variant => variant.product_id === productId)
          const bySize = candidates.find(variant => (variant.size ?? '').toLowerCase() === (row.sizeNormalized ?? '').toLowerCase())
          if (bySize) next[row.rowNumber] = bySize.id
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
        if (invokeError) throw new Error(invokeError.message)
        if (data?.error) throw new Error(data.error)
        all.push(...(data?.products ?? []))
      }
      const indexed: Record<string, Suggestion> = {}
      all.forEach(item => { indexed[item.externalProductId] = item })
      setSuggestions(indexed)
      setMessage('Gemini ha propuesto nombres y categorías para ' + all.length + ' productos. Revisa cada sugerencia; no se publica ni se crea nada automáticamente.')
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : 'No se pudo conectar con Gemini.')
    } finally { setBusy('') }
  }

  async function saveMappingsAndImport() {
    if (!supabase) return
    const selected = rows.filter(row => Boolean(mapping[row.rowNumber]) && row.currency === 'USD')
    setBusy('save'); setError('')
    try {
      for (const group of groups) {
        const groupRows = group.rows
        const selectedGroupRows = groupRows.filter(row => Boolean(mapping[row.rowNumber]) && row.currency === 'USD')
        const mappedProducts = [...new Set(selectedGroupRows.map(row => variants.find(item => item.id === mapping[row.rowNumber])?.product_id).filter(Boolean))]
        if (mappedProducts.length > 1) throw new Error('El producto SHEIN ' + group.externalProductId + ' está vinculado a más de un producto LIBRE. Corrige sus asociaciones.')
        const productId = mappedProducts[0] ?? null
        const suggestion = suggestions[group.externalProductId]
        const { error: productError } = await supabase.rpc('link_shein_source_product', {
          p_external_product_id: row.externalProductId,
          p_original_title: group.originalTitle,
          p_source_url: group.sourceUrl,
          p_product_id: productId,
          p_normalized_title: suggestion?.suggestedName ?? null,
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
      if (selected.length) onImport(selected.map(row => ({ row, variantId: mapping[row.rowNumber] })))
      setMessage(selected.length
        ? selected.length + ' línea(s) añadidas a la entrada. Los vínculos SHEIN quedaron guardados para próximas importaciones.'
        : 'Memoria SHEIN guardada. Crea los productos y variantes nuevos con el flujo habitual y vuelve a importar para vincularlos.')
      onClose()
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
      <div><strong>{fileName || 'Selecciona el Excel de Share-A-Cart'}</strong><small>Formato .xlsx · no modifica existencias hasta registrar la entrada</small></div>
      <input ref={fileRef} className="erp-hidden-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.currentTarget.value = '' }}/>
      <button type="button" className="erp-button secondary" onClick={() => fileRef.current?.click()} disabled={busy === 'read'}>{busy === 'read' ? 'Leyendo…' : 'Elegir Excel'}</button>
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
      {aiError && <p className="erp-validation-note">{aiError}</p>}
      <div className="erp-table-wrap">
        <table className="erp-data-table shein-import-table">
          <thead><tr><th>Producto SHEIN / ID</th><th>Variante origen</th><th>Cantidad</th><th>Precio ×1.08</th><th>Vincular con LIBRE</th></tr></thead>
          <tbody>{rows.map(row => {
            const suggestion = suggestions[row.externalProductId]
            return <tr key={row.rowNumber}>
              <td><strong>{suggestion?.suggestedName ?? row.originalTitle}</strong><small>ID {row.externalProductId} · fila {row.rowNumber}</small>{suggestion && <small>{suggestion.suggestedCategory} · confianza {Math.round(suggestion.confidence * 100)}%</small>}</td>
              <td>{row.sizeNormalized ?? row.sizeRaw ?? 'Sin talla'}<small>{row.sourceSku ?? 'Sin SKU'}{row.attributes.length ? ' · ' + row.attributes.map(attr => attr.attr_value_id).join('/') : ''}</small>{row.warnings.map(warning => <small className='shein-warning' key={warning}>{warning}</small>)}</td>
              <td><input aria-label={'Cantidad SHEIN fila ' + row.rowNumber} type="number" min="1" step="1" value={row.quantity} onChange={event => setRows(current => current.map(item => item.rowNumber === row.rowNumber ? { ...item, quantity: Math.max(1, Math.trunc(Number(event.target.value) || 1)), warnings: item.warnings.filter(warning => !warning.startsWith('Cantidad exportada')) } : item))}/>{row.warnings.some(warning => warning.startsWith('Cantidad exportada')) && <small className="shein-warning">Confirmar cantidad</small>}</td>
              <td>{row.currency === 'USD' ? money(row.landedUnitCostUsd) : 'Revisar moneda'}<small>Original {money(row.priceUsd)} {row.currency}</small></td>
              <td><select aria-label={'Variante LIBRE fila ' + row.rowNumber} value={mapping[row.rowNumber] ?? ''} disabled={row.currency !== 'USD'} onChange={event => setMapping(current => ({ ...current, [row.rowNumber]: event.target.value }))}><option value="">Sin vincular — elegir…</option>{variants.map(variant => <option key={variant.id} value={variant.id}>{variant.products?.name ?? 'Producto'} · {variant.color ?? 'Color único'} · {variant.size ?? 'Única'} · {variant.sku}</option>)}</select></td>
            </tr>
          })}</tbody>
        </table>
      </div>
      <div className="erp-picker-footer"><span>{matched.filter(row => row.currency === 'USD').length} de {rows.length} líneas USD vinculadas. Las no USD no se añadirán.</span><button type="button" className="erp-button primary" onClick={() => void saveMappingsAndImport()} disabled={busy === 'save'}>{busy === 'save' ? 'Guardando…' : matched.some(row => row.currency === 'USD') ? 'Guardar memoria y añadir a entrada' : 'Guardar memoria SHEIN'}</button></div>
    </>}
  </section>
}
