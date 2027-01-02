export type TabularData = { headers: string[]; rows: string[][] }
export type ZipFile = { name: string; blob: Blob }

function decode(bytes: Uint8Array) {
  return new TextDecoder().decode(bytes)
}

async function unzip(file: File): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let i = Math.max(0, bytes.length - 65_557); i <= bytes.length - 22; i++) {
    if (view.getUint32(i, true) === 0x06054b50) end = i
  }
  if (end < 0) throw new Error('El archivo no contiene un ZIP válido.')
  const entries = view.getUint16(end + 10, true)
  let cursor = view.getUint32(end + 16, true)
  if (entries > 1500) throw new Error('El ZIP contiene demasiados archivos.')
  const result = new Map<string, Uint8Array>()
  let totalUncompressed = 0
  for (let i = 0; i < entries; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('La estructura del ZIP está dañada.')
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    totalUncompressed += uncompressedSize
    if (uncompressedSize > 30 * 1024 * 1024 || totalUncompressed > 250 * 1024 * 1024) throw new Error('El ZIP supera el límite seguro de tamaño descomprimido.')
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const name = decode(bytes.slice(cursor + 46, cursor + 46 + nameLength))
    cursor += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/')) continue
    if (flags & 1) throw new Error('El ZIP está cifrado. Sube un ZIP sin contraseña.')
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('Una entrada del ZIP está dañada.')
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const compressed = bytes.slice(dataStart, dataStart + compressedSize)
    let content: Uint8Array
    if (method === 0) content = compressed
    else if (method === 8) {
      const compressedBuffer = compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength) as ArrayBuffer
      const stream = new Blob([compressedBuffer]).stream().pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat))
      content = new Uint8Array(await new Response(stream).arrayBuffer())
    } else throw new Error('El ZIP usa un método de compresión no compatible.')
    result.set(name, content)
  }
  return result
}

export function parseCsv(source: string): TabularData {
  const text = source.replace(/^\uFEFF/, '')
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++ }
      else quoted = !quoted
    } else if (char === delimiter && !quoted) {
      row.push(value.trim()); value = ''
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++
      row.push(value.trim()); value = ''
      if (row.some(cell => cell !== '')) rows.push(row)
      row = []
    } else value += char
  }
  row.push(value.trim())
  if (row.some(cell => cell !== '')) rows.push(row)
  if (rows.length < 2) throw new Error('El archivo no contiene filas de datos.')
  return { headers: rows[0].map(v => v.trim().toLowerCase()), rows: rows.slice(1) }
}

function columnIndex(reference: string) {
  const letters = reference.replace(/[0-9]/g, '')
  let result = 0
  for (const char of letters) result = result * 26 + char.charCodeAt(0) - 64
  return result - 1
}

export async function parseXlsx(file: File): Promise<TabularData> {
  const files = await unzip(file)
  const workbookBytes = files.get('xl/workbook.xml')
  const relBytes = files.get('xl/_rels/workbook.xml.rels')
  if (!workbookBytes || !relBytes) throw new Error('No se reconoce la estructura de este Excel.')
  const workbook = new DOMParser().parseFromString(decode(workbookBytes), 'application/xml')
  const relationships = new DOMParser().parseFromString(decode(relBytes), 'application/xml')
  const sheet = workbook.getElementsByTagName('sheet')[0]
  const relationId = sheet?.getAttribute('r:id')
  const relation = Array.from(relationships.getElementsByTagName('Relationship')).find(node => node.getAttribute('Id') === relationId)
  const target = relation?.getAttribute('Target')
  if (!target) throw new Error('El libro no contiene una hoja de cálculo.')
  const sheetPath = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : 'xl/' + target.replace(/^\.\//, '')
  const sheetBytes = files.get(sheetPath)
  if (!sheetBytes) throw new Error('No se pudo leer la primera hoja del Excel.')
  const sharedBytes = files.get('xl/sharedStrings.xml')
  const shared = sharedBytes ? Array.from(new DOMParser().parseFromString(decode(sharedBytes), 'application/xml').getElementsByTagName('si')).map(node => node.textContent ?? '') : []
  const xml = new DOMParser().parseFromString(decode(sheetBytes), 'application/xml')
  const rows = Array.from(xml.getElementsByTagName('row')).map(rowNode => {
    const cells: string[] = []
    for (const cell of Array.from(rowNode.getElementsByTagName('c'))) {
      const index = columnIndex(cell.getAttribute('r') ?? 'A1')
      const type = cell.getAttribute('t')
      const value = cell.getElementsByTagName('v')[0]?.textContent ?? ''
      cells[index] = type === 's' ? (shared[Number(value)] ?? '') : type === 'inlineStr' ? (cell.textContent ?? '') : value
    }
    return cells.map(value => value ?? '')
  }).filter(row => row.some(value => value !== ''))
  if (rows.length < 2) throw new Error('La primera hoja no contiene filas de datos.')
  const normalizeHeader = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
  // Share-A-Cart exports a metadata preamble before the actual column headings.
  // Detect the header row by its semantic columns instead of assuming row 1.
  const requiredSheinHeaders = ['id', 'title', 'quantity', 'currency', 'skudata', 'link']
  const sheinHeaderIndex = rows.findIndex(row => {
    const headers = row.map(normalizeHeader)
    return requiredSheinHeaders.every(header => headers.includes(header))
  })
  const requiredPreparedHeaders = ['sheinid', 'librename', 'librecategory', 'quantity', 'landedunitcostusd']
  const preparedHeaderIndex = rows.findIndex(row => {
    const headers = row.map(normalizeHeader)
    return requiredPreparedHeaders.every(header => headers.includes(header))
  })
  const headerIndex = preparedHeaderIndex >= 0 ? preparedHeaderIndex : sheinHeaderIndex >= 0 ? sheinHeaderIndex : 0
  return { headers: rows[headerIndex].map(v => v.trim()), rows: rows.slice(headerIndex + 1) }
}

export async function readZipFiles(file: File): Promise<ZipFile[]> {
  const entries = await unzip(file)
  return [...entries.entries()].filter(([name]) => !name.startsWith('__MACOSX/')).map(([name, bytes]) => ({
    name,
    blob: new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]),
  }))
}
