import { createRoot } from 'react-dom/client'
import { PrintDocument } from './PrintDocument'
import '@shared/magazine/print.css'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('缺少 #root 挂载点')
}

createRoot(rootElement).render(<PrintDocument />)
