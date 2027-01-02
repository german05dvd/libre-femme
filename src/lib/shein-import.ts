export type SheinImportRow = {
  externalProductId: string
  originalTitle: string
  quantity: number
  priceUsd: number
  landedUnitCostUsd: number
  currency: string
  sourceSku: string | null
  skuDataRaw: string
  sizeRaw: string | null
  sizeNormalized: string | null
  attributes: Array<{ attr_id: string; attr_value_id: string }>
  sourceUrl: string | null
  rowNumber: number
  warnings: string[]
}
export type SheinImportProduct = {
  externalProductId: string
  originalTitle: string
  sourceUrl: string | null
  rows: SheinImportRow[]
}
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const sizeMap: Record<string, string> = {
  'extra extra small': 'XXS', 'xx-small': 'XXS', 'xxs': 'XXS',
  'extra small': 'XS', 'x-small': 'XS', 'xs': 'XS',
  'small': 'S', 's': 'S', 'medium': 'M', 'med': 'M', 'm': 'M',
  'large': 'L', 'l': 'L', 'extra large': 'XL', 'x-large': 'XL', 'xl': 'XL',
  '2xl': 'XXL', 'xx-large': 'XXL', 'extra extra large': 'XXL', '3xl': 'XXXL',
  'one size': 'Única', 'one-size': 'Única', 'free size': 'Única',
}
function extractSkuData(raw: string) {
  let sourceSku: string | null = null
  let sizeRaw: string | null = null
  const attributes: Array<{ attr_id: string; attr_value_id: string }> = []
  const jsonStart = raw.indexOf('[')
  const jsonEnd = raw.lastIndexOf(']')
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as Array<Record<string, unknown>>
      for (const item of parsed) {
        if (item.SKU) sourceSku = String(item.SKU).trim()
        if (item.attr_id != null && item.attr_value_id != null) {
          attributes.push({ attr_id: String(item.attr_id), attr_value_id: String(item.attr_value_id) })
        }
      }
    } catch { /* Keep the raw SKU text available in the import preview. */ }
  }
  const sizeMatch = raw.match(/(?:^|[|,;\s])Size\s*[-:]\s*([^|,;]+)/i)
  if (sizeMatch) sizeRaw = sizeMatch[1].trim()
  const skuMatch = raw.match(/\bSN\s*[-:]\s*([a-z0-9_-]+)/i)
    ?? raw.match(/\bSKU\s*[-:]\s*([a-z0-9_-]+)/i)
  if (!sourceSku && skuMatch) sourceSku = skuMatch[1].trim()
  return { sourceSku, sizeRaw, attributes }
}
function normalizeSize(value: string | null) {
  if (!value) return null
  return sizeMap[normalize(value)] ?? value.trim()
}
function getColumn(headers: string[], names: string[]) {
  return headers.findIndex(header => names.includes(normalize(header).replace(/[^a-z0-9]/g, '')))
}
export function parseSheinCart(headersInput: string[], rows: string[][]): SheinImportRow[] {
  const normalizedHeaders = headersInput.map(item => normalize(item).replace(/[^a-z0-9]/g, ''))
  const requiredHeaders = ['id', 'title', 'quantity', 'currency', 'skudata', 'link']
  if (!requiredHeaders.every(header => normalizedHeaders.includes(header))) {
    throw new Error('No encuentro las columnas ID, Title, Quantity, Currency, SKU Data y Link del Excel de Share-A-Cart.')
  }
  const headers = headersInput
  const idCol = getColumn(headers, ['id'])
  const titleCol = getColumn(headers, ['title'])
  const quantityCol = getColumn(headers, ['quantity', 'qty'])
  const currencyCol = getColumn(headers, ['currency'])
  const skuCol = getColumn(headers, ['skudata'])
  const linkCol = getColumn(headers, ['link', 'url'])
  const priceCol = headers.findIndex((value, index) => normalize(value) === 'price' && index + 1 < headers.length)
  const numericPriceCol = priceCol >= 0 ? priceCol + 1 : headers.findIndex(value => normalize(value) === 'amount')
  const dataRows = rows
  const output: SheinImportRow[] = []
  for (let index = 0; index < dataRows.length; index++) {
    const row = dataRows[index]
    const externalProductId = String(row[idCol] ?? '').trim()
    const originalTitle = String(row[titleCol] ?? '').trim()
    if (!externalProductId || !originalTitle || !/^\d+$/.test(externalProductId)) continue
    const rawQuantity = Number(String(row[quantityCol] ?? '').replace(',', '.'))
    const rawPriceText = String(row[numericPriceCol] ?? '').trim()
    const rawPrice = Number(rawPriceText.replace(/[$,\s]/g, ''))
    const currency = String(row[currencyCol] ?? 'USD').trim().toUpperCase()
    const warnings: string[] = []
    if (!Number.isInteger(rawQuantity) || rawQuantity < 1) warnings.push('Cantidad no válida; revisar antes de registrar.')
    if (!rawPriceText || !Number.isFinite(rawPrice) || rawPrice <= 0) warnings.push('Precio no válido.')
    if (currency !== 'USD') warnings.push('Moneda distinta de USD; no se convierte automáticamente.')
    if (rawQuantity === 1) warnings.push('Cantidad exportada como 1: confirmar cantidad real.')
    const skuData = extractSkuData(String(row[skuCol] ?? ''))
    const sourceUrlRaw = String(row[linkCol] ?? '').trim()
    const sourceUrl = sourceUrlRaw.match(/^https:\/\/us\.shein\.com\/(?:sac-)?p-[^\s]+/i)?.[0]
      ?? sourceUrlRaw.match(/^https:\/\/[^\s]+shein\.com\/[^\s]+/i)?.[0]
      ?? null
    if (!sourceUrl) warnings.push('Enlace SHEIN no reconocido; conservar enlace original para revisión.')
    if (!skuData.sourceSku) warnings.push('SHEIN no proporcionó SKU identificable.')
    output.push({
      externalProductId, originalTitle, quantity: Number.isInteger(rawQuantity) && rawQuantity > 0 ? rawQuantity : 1,
      priceUsd: rawPriceText && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0,
      landedUnitCostUsd: currency === 'USD' && rawPriceText && Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice * 1.08 * 100) / 100 : 0,
      currency, sourceSku: skuData.sourceSku, skuDataRaw: String(row[skuCol] ?? ''), sizeRaw: skuData.sizeRaw,
      sizeNormalized: normalizeSize(skuData.sizeRaw), attributes: skuData.attributes,
      sourceUrl, rowNumber: index + 1, warnings,
    })
  }
  if (!output.length) throw new Error('El Excel tiene cabeceras reconocibles, pero no contiene líneas de productos válidas.')
  return output
}
export function groupSheinProducts(rows: SheinImportRow[]): SheinImportProduct[] {
  const groups = new Map<string, SheinImportProduct>()
  for (const row of rows) {
    const current = groups.get(row.externalProductId)
    if (current) {
      current.rows.push(row)
      if (!current.sourceUrl && row.sourceUrl) current.sourceUrl = row.sourceUrl
    } else groups.set(row.externalProductId, {
      externalProductId: row.externalProductId, originalTitle: row.originalTitle,
      sourceUrl: row.sourceUrl, rows: [row],
    })
  }
  return [...groups.values()]
}


export type PreparedSheinRow = {
  productKey: string
  sourceTitle: string
  sourceSku: string | null
  productName: string
  category: string
  color: string | null
  colorHex: string | null
  size: string | null
  quantity: number
  unitCost: number
  reviewNotes: string
}

export function parsePreparedSheinExcel(headersInput: string[], rows: string[][]): PreparedSheinRow[] {
  const normalizeHeader = (value: string) => normalize(value).replace(/[^a-z0-9]/g, '')
  const headers = headersInput.map(normalizeHeader)
  const find = (...names: string[]) => headers.findIndex(header => names.includes(header))
  const idCol = find('sheinid', 'externalproductid', 'productid')
  const titleCol = find('sheintitleoriginal', 'originaltitle', 'title')
  const skuCol = find('sheinsku', 'sourcesku', 'sku')
  const nameCol = find('librename', 'normalizedname', 'productname')
  const categoryCol = find('librecategory', 'category')
  const colorCol = find('librecolor', 'color')
  const colorHexCol = find('librecolorhex', 'colorhex', 'colorcode')
  const sizeCol = find('libresize', 'size')
  const quantityCol = find('quantity', 'qty')
  const costCol = find('landedunitcostusd', 'unitcostusd', 'landedcostusd', 'unitcost')
  const notesCol = find('reviewnotes', 'observations', 'notes')
  const statusCol = find('reviewstatus', 'status')
  const required = [
    ['SHEIN_ID', idCol], ['LIBRE_NAME', nameCol], ['LIBRE_CATEGORY', categoryCol],
    ['QUANTITY', quantityCol], ['LANDED_UNIT_COST_USD', costCol],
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
