import './admin-navigation.css'

type Section = 'overview' | 'catalog' | 'entries' | 'sales' | 'finance' | 'cashflow'

const overviewLink = { id: 'overview' as const, number: '00', label: 'Resumen', description: 'Actividad y siguiente paso', href: '/admin' }

const links: { id: Exclude<Section, 'overview'>; number: string; label: string; description: string; href: string }[] = [
  { id: 'catalog', number: '01', label: 'Catálogo', description: 'Productos y variantes', href: '/admin/catalog-v2' },
  { id: 'entries', number: '02', label: 'Entradas', description: 'Compras y costes', href: '/admin/entries-v1' },
  { id: 'sales', number: '03', label: 'Ventas e inventario', description: 'Pedidos y existencias', href: '/admin/sales-inventory-v1' },
  { id: 'finance', number: '04', label: 'Finanzas', description: 'Costes y rentabilidad', href: '/admin/finance-v1' },
  { id: 'cashflow', number: '05', label: 'Caja y flujo', description: 'Cobros, pagos y saldos', href: '/admin/cashflow-v1' },
]

export default function AdminNavigation({
  active,
  email,
  onSignOut,
}: {
  active: Section
  email?: string
  onSignOut: () => void
}) {
  const initial = email?.trim().charAt(0).toLocaleUpperCase() || 'A'

  return (
    <aside className="admin-nav" aria-label="Navegación principal de administración">
      <a href="/" className="admin-nav-brand" aria-label="LIBRE femme, ir a la tienda">
        <span>LIBRE</span><i>femme</i>
      </a>
      <div className="admin-nav-context">
        <span>WORKSPACE</span>
        <strong>Gestión del negocio</strong>
      </div>

      <nav aria-label="Flujo de trabajo">
        <p className="admin-nav-group-title">GENERAL</p>
        <a href={overviewLink.href} aria-current={active === 'overview' ? 'page' : undefined} className={active === 'overview' ? 'admin-nav-link is-active' : 'admin-nav-link'}>
          <span className="admin-nav-number">{overviewLink.number}</span>
          <span className="admin-nav-copy"><strong>{overviewLink.label}</strong><small>{overviewLink.description}</small></span>
          {active === 'overview' && <span className="admin-nav-indicator" aria-hidden="true" />}
        </a>
        <p className="admin-nav-group-title admin-nav-workflow-label">FLUJO OPERATIVO</p>
        {links.map((link) => (
          <a
            key={link.id}
            href={link.href}
            aria-current={active === link.id ? 'page' : undefined}
            className={active === link.id ? 'admin-nav-link is-active' : 'admin-nav-link'}
          >
            <span className="admin-nav-number">{link.number}</span>
            <span className="admin-nav-copy">
              <strong>{link.label}</strong>
              <small>{link.description}</small>
            </span>
            {active === link.id && <span className="admin-nav-indicator" aria-hidden="true" />}
          </a>
        ))}
      </nav>

      <div className="admin-nav-bottom">
        <div className="admin-nav-footnote">
          <span className="admin-nav-footnote-mark" aria-hidden="true">↗</span>
          <span>Operación en USD</span>
        </div>
        <div className="admin-nav-account">
          <span className="admin-nav-avatar" aria-hidden="true">{initial}</span>
          <span className="admin-nav-account-copy">
            <strong>Administración</strong>
            <small title={email || 'Cuenta autorizada'}>{email || 'Cuenta autorizada'}</small>
          </span>
          <button type="button" onClick={onSignOut} aria-label="Cerrar sesión" title="Cerrar sesión">Salir</button>
        </div>
      </div>
    </aside>
  )
}
