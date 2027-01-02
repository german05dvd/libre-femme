export type PreparedSheinRow = {
  productKey: string
  sourceTitle: string
  sourceSku: string | null
  matchedSku: string | null
  matchedProductSku: string | null
  action: 'NEW' | 'EXISTING' | 'REVIEW'
  productName: string
  category: string
  color: string | null
  colorHex: string | null
  size: string | null
  quantity: number
  unitCost: number
  reviewNotes: string
}

const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

export function parsePreparedSheinExcel(headersInput: string[], rows: string[][]): PreparedSheinRow[] {
  const normalizeHeader = (value: string) => normalize(value).replace(/[^a-z0-9]/g, '')
  const headers = headersInput.map(normalizeHeader)
  const find = (...names: string[]) => headers.findIndex(header => names.includes(header))
  const idCol = find('sheinid', 'externalproductid', 'productid')
  const titleCol = find('sheintitleoriginal', 'originaltitle', 'title')
  const skuCol = find('sheinsku', 'sourcesku', 'sku')
  const matchedSkuCol = find('librematchsku', 'matchsku', 'existinglibresku')
  const matchedProductSkuCol = find('libreparentmatchsku', 'parentmatchsku', 'existingproductsku')
  const actionCol = find('libreaction', 'action')
  const nameCol = find('librename', 'normalizedname', 'productname')
  const categoryCol = find('librecategory', 'category')
  const colorCol = find('librecolor', 'color')
  const colorHexCol = find('librecolorhex', 'colorhex', 'colorcode')
  const sizeCol = find('libresize', 'size')
  const quantityCol = find('quantity', 'qty')
  const costCol = find('landedunitcostusd', 'unitcostusd', 'landedcostusd', 'unitcost')
  const notesCol = find('reviewnotes', 'observations', 'notes')
  const statusCol = find('reviewstatus', 'status')
  const required: Array<[string, number]> = [
    ['SHEIN_ID', idCol],
    ['LIBRE_NAME', nameCol],
    ['LIBRE_CATEGORY', categoryCol],
    ['LIBRE_ACTION', actionCol],
    ['QUANTITY', quantityCol],
    ['LANDED_UNIT_COST_USD', costCol],
  ]
  const missing = required.filter(([, index]) => index < 0).map(([name]) => name)
  if (missing.length) {
    throw new Error('El Excel no parece ser el archivo preparado por Claude. Faltan columnas: ' + missing.join(', ') + '.')
  }

  const output: PreparedSheinRow[] = []
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    const productKey = String(row[idCol] ?? '').trim()
    const productName = String(row[nameCol] ?? '').trim()
    if (!productKey && !productName && row.every(value => !String(value ?? '').trim())) continue
    if (!productKey || !productName) throw new Error('Fila ' + (index + 2) + ': falta SHEIN_ID o LIBRE_NAME.')

    const rawQuantity = Number(String(row[quantityCol] ?? '').replace(',', '.'))
    const rawCost = Number(String(row[costCol] ?? '').replace(/[$,\s]/g, ''))
    if (!Number.isInteger(rawQuantity) || rawQuantity < 1) throw new Error('Fila ' + (index + 2) + ': QUANTITY debe ser un entero positivo.')
    if (!Number.isFinite(rawCost) || rawCost < 0) throw new Error('Fila ' + (index + 2) + ': LANDED_UNIT_COST_USD no es válido.')

    const actionValue = actionCol >= 0 ? normalize(String(row[actionCol] ?? '')) : ''
    const matchedSku = matchedSkuCol >= 0 ? String(row[matchedSkuCol] ?? '').trim() : ''
    if (!['new', 'existing', 'existente', 'review', 'revisar'].includes(actionValue)) {
      throw new Error('Fila ' + (index + 2) + ': LIBRE_ACTION debe ser NEW, EXISTING o REVIEW.')
    }
    if ((actionValue === 'existing' || actionValue === 'existente') && !matchedSku) {
      throw new Error('Fila ' + (index + 2) + ': LIBRE_ACTION indica EXISTING pero falta LIBRE_MATCH_SKU.')
    }
    if (matchedSku && actionValue && actionValue !== 'existing' && actionValue !== 'existente') {
      throw new Error('Fila ' + (index + 2) + ': LIBRE_MATCH_SKU solo puede rellenarse cuando LIBRE_ACTION sea EXISTING.')
    }
    const rawHex = colorHexCol >= 0 ? String(row[colorHexCol] ?? '').trim() : ''
    const colorHex = /^#[0-9a-f]{6}$/i.test(rawHex) ? rawHex : null
    const reviewNotes = [
      statusCol >= 0 && normalize(String(row[statusCol] ?? '')) === 'revisar' ? 'Revisión indicada por Claude.' : '',
      notesCol >= 0 ? String(row[notesCol] ?? '').trim() : '',
    ].filter(Boolean).join(' ')

    output.push({
      productKey,
      sourceTitle: titleCol >= 0 ? String(row[titleCol] ?? '').trim() : '',
      sourceSku: skuCol >= 0 ? String(row[skuCol] ?? '').trim() || null : null,
      matchedSku: matchedSku || null,
      matchedProductSku: matchedProductSkuCol >= 0 ? String(row[matchedProductSkuCol] ?? '').trim() || null : null,
      action: (() => {
        const raw = actionCol >= 0 ? normalize(String(row[actionCol] ?? '')) : ''
        if (raw === 'existing' || raw === 'existente') return 'EXISTING' as const
        if (raw === 'review' || raw === 'revisar') return 'REVIEW' as const
        return 'NEW' as const
      })(),
      productName,
      category: String(row[categoryCol] ?? '').trim(),
      color: colorCol >= 0 ? String(row[colorCol] ?? '').trim() || null : null,
      colorHex,
      size: sizeCol >= 0 ? String(row[sizeCol] ?? '').trim() || null : null,
      quantity: rawQuantity,
      unitCost: Math.round(rawCost * 100) / 100,
      reviewNotes,
    })
  }

  if (!output.length) throw new Error('El Excel preparado no contiene líneas válidas.')
  return output
}
