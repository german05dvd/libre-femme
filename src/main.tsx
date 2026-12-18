import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AdminGate from './AdminGate.tsx'
import AdminCatalogV2 from './AdminCatalogV2.tsx'

const path = window.location.pathname
const isNewCatalogRoute = path === '/admin/catalog-v2' || path === '/admin/catalog-v2/'
const isAdminRoute = path === '/admin' || path === '/admin/' || path === '/admin/login'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isNewCatalogRoute ? <AdminCatalogV2 /> : isAdminRoute ? <AdminGate /> : <App />}
  </StrictMode>,
)
