import { useEffect, useRef, useState } from 'react'
import { parseXlsx } from './lib/entry-import'
import { parsePreparedSheinExcel, type PreparedSheinRow } from './lib/shein-import'

type Props = {
  onImport: (rows: PreparedSheinRow[]) => void
  onClose: () => void
}

export default function SheinImportPanel({ onImport, onClose }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { fileRef.current?.click() }, [])

  async function readFile(file: File) {
    if (file.size > 20 * 1024 * 1024) {
      setError('El Excel supera el límite de 20 MB.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const data = await parseXlsx(file)
      const prepared = parsePreparedSheinExcel(data.headers, data.rows)
      onImport(prepared)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo leer el Excel preparado.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="erp-picker shein-import-panel" aria-label="Importar Excel preparado por Claude">
    <input
      ref={fileRef}
      className="erp-hidden-input"
      type="file"
      accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      onChange={event => {
        const file = event.target.files?.[0]
        if (file) void readFile(file)
        event.currentTarget.value = ''
      }}
    />
    <p className="erp-inline-note">Selecciona el Excel corregido por Claude. LIBRE lo cargará directamente en la tabla de entrada; no se crearán productos ni se modificarán datos del catálogo hasta que confirmes la recepción.</p>
    {busy && <p className="erp-inline-note" role="status">Leyendo el Excel y preparando las filas…</p>}
    {error && <p className="erp-validation-note" role="alert">{error}</p>}
    <div className="erp-picker-footer">
      <button type="button" className="erp-button secondary" onClick={onClose} disabled={busy}>Cancelar</button>
      <button type="button" className="erp-button primary" onClick={() => fileRef.current?.click()} disabled={busy}>Seleccionar Excel corregido</button>
    </div>
  </section>
}
