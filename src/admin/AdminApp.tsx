import { useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import Login from './Login'
import ScriptList from './ScriptList'
import ScriptEditor from './ScriptEditor'
import PlayList from './PlayList'
import PlayPage from './PlayPage'
import './admin.css'

export default function AdminApp() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) {
      setIsAdmin(null)
      return
    }
    supabase
      .from('admins')
      .select('user_id')
      .eq('user_id', session.user.id)
      .maybeSingle()
      .then(({ data }) => setIsAdmin(!!data))
  }, [session])

  if (session === undefined || (session && isAdmin === null)) {
    return <div className="admin-center">Loading…</div>
  }

  if (!session) return <Login />

  if (!isAdmin) {
    return (
      <div className="admin-center">
        <div className="card narrow">
          <h1>Almost there</h1>
          <p>
            You're signed in as <strong>{session.user.email}</strong>, but this account isn't a
            game master yet.
          </p>
          <p className="muted">Ask Claude to make this account the game master, then reload the page.</p>
          <button className="btn secondary" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="admin">
      <header className="admin-header">
        <Link to="/admin" className="brand">
          <span className="brand-badge">Race Day</span> Game master
        </Link>
        <nav className="admin-nav">
          <NavLink to="/admin" end>
            Scripts
          </NavLink>
          <NavLink to="/admin/plays">Plays</NavLink>
        </nav>
        <div className="header-right">
          <span className="muted small">{session.user.email}</span>
          <button className="btn link" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="admin-main">
        <Routes>
          <Route index element={<ScriptList />} />
          <Route path="scripts/:id" element={<ScriptEditor />} />
          <Route path="plays" element={<PlayList />} />
          <Route path="plays/:id" element={<PlayPage />} />
        </Routes>
      </main>
    </div>
  )
}
