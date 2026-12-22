import './admin-navigation.css'

type Section = 'catalog'|'entries'|'sales'|'finance'|'cashflow'
const links: { id:Section; label:string; href:string }[] = [
  {id:'catalog',label:'Catálogo',href:'/admin/catalog-v2'},
  {id:'entries',label:'Entradas',href:'/admin/entries-v1'},
  {id:'sales',label:'Ventas e inventario',href:'/admin/sales-inventory-v1'},
  {id:'finance',label:'Finanzas',href:'/admin/finance-v1'},
  {id:'cashflow',label:'Caja y flujo',href:'/admin/cashflow-v1'},
]
export default function AdminNavigation({active,email,onSignOut}:{active:Section;email?:string;onSignOut:()=>void}){
 return <header className="admin-nav">
  <a href="/" className="admin-nav-brand" aria-label="LIBRE femme, ir a la tienda">LIBRE <i>femme</i></a>
  <nav aria-label="Navegación administrativa">{links.map(link=><a key={link.id} href={link.href} aria-current={active===link.id?'page':undefined} className={active===link.id?'is-active':''}>{link.label}</a>)}</nav>
  <div className="admin-nav-user">{email&&<span title={email}>{email}</span>}<button type="button" onClick={onSignOut}>Salir</button></div>
 </header>
}
