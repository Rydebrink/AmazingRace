import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './index.css'
import JoinPage from './JoinPage.tsx'
import PlayerHome from './player/PlayerHome.tsx'

// The admin view (with the map) is loaded only when the game master opens it.
const AdminApp = lazy(() => import('./admin/AdminApp.tsx'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<JoinPage />} />
        <Route path="/play" element={<PlayerHome />} />
        <Route
          path="/admin/*"
          element={
            <Suspense fallback={<div style={{ padding: 24 }}>Loading…</div>}>
              <AdminApp />
            </Suspense>
          }
        />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
)
