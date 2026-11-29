import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { db } from './core'
import { previewDbName, resetPreviewIfAsked, seedPreview } from './dev/preview'
// Fonts ship with the app (offline-first: never loaded from Google at run time, brand.md §3).
// Thai + Latin subsets, only the weights the design uses.
import '@fontsource/mitr/thai-500.css'
import '@fontsource/mitr/latin-500.css'
import '@fontsource/noto-sans-thai-looped/thai-400.css'
import '@fontsource/noto-sans-thai-looped/latin-400.css'
import '@fontsource/noto-sans-thai-looped/thai-600.css'
import '@fontsource/noto-sans-thai-looped/latin-600.css'
import '@fontsource/noto-sans-thai-looped/thai-700.css'
import '@fontsource/noto-sans-thai-looped/latin-700.css'
import './styles.css'

// Caches the app shell so the tablet can open the POS with no network
registerSW({ immediate: true })

async function start() {
  // Dev server only: ?db=pos-preview fills a separate database with sample data
  const preview = previewDbName()
  if (preview) {
    await resetPreviewIfAsked(preview)
    await seedPreview(db)
  }
  createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void start()
