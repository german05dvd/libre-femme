import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AdminGate from './AdminGate.tsx'
import AdminCatalogV2 from './AdminCatalogV2.tsx'
import AdminEntriesV1 from './AdminEntriesV1.tsx'
import AdminSalesInventoryV1 from './AdminSalesInventoryV1.tsx'
import AdminFinanceV1 from './AdminFinanceV1.tsx'
import AdminCashflowV1 from './AdminCashflowV1.tsx'

const path = window.location.pathname
const isNewCatalogRoute = path === '/admin/catalog-v2' || path === '/admin/catalog-v2/'
const isEntriesRoute = path === '/admin/entries-v1' || path === '/admin/entries-v1/'
const isSalesInventoryRoute = path === '/admin/sales-inventory-v1' || path === '/admin/sales-inventory-v1/'
const isFinanceRoute = path === '/admin/finance-v1' || path === '/admin/finance-v1/'
const isCashflowRoute = path === '/admin/cashflow-v1' || path === '/admin/cashflow-v1/'
const isAdminRoute = path === '/admin' || path === '/admin/' || path === '/admin/login'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isNewCatalogRoute ? <AdminCatalogV2 /> : isEntriesRoute ? <AdminEntriesV1 /> : isSalesInventoryRoute ? <AdminSalesInventoryV1 /> : isFinanceRoute ? <AdminFinanceV1 /> : isCashflowRoute ? <AdminCashflowV1 /> : isAdminRoute ? <AdminGate /> : <App />}
  </StrictMode>,
)
