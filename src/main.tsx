import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './index.css'
import { I18nProvider } from './i18n'
import { registerServiceWorker } from './player/push'

registerServiceWorker()
import JoinPage from './JoinPage.tsx'
import PlayerHome from './player/PlayerHome.tsx'

// The admin view (with the map) is loaded only when the game master opens it.
const AdminApp = lazy(() => import('./admin/AdminApp.tsx'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<JoinPage />} />
        <Route path="/play" element={<PlayerHome />} />
        <Route
          path="/admin/*"
          element={
            <Suspense fallback={<div style={{ padding: 24 }}>…</div>}>
              <AdminApp />
            </Suspense>
          }
        />
      </Routes>
    </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
)
