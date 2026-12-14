import { useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import Login from './Login'
import ScriptList from './ScriptList'
import ScriptEditor from './ScriptEditor'
import PlayList from './PlayList'
import PlayPage from './PlayPage'
import TemplatesPage from './TemplatesPage'
import TemplateEditor from './TemplateEditor'
import './admin.css'
import { LanguageSwitch, useI18n } from '../i18n'

export default function AdminApp() {
  const { t } = useI18n()
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null)

  // On the admin pages, "Add to Home Screen" makes a separate game-master app that opens the plays list.
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')
    const title = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]')
    const before = { href: link?.getAttribute('href'), title: title?.content }
    link?.setAttribute('href', '/admin.webmanifest')
    if (title) title.content = 'Spelledare'
    return () => {
      if (link && before.href) link.setAttribute('href', before.href)
      if (title && before.title) title.content = before.title
    }
  }, [])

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
    return <div className="admin-center">{t('common.loading')}</div>
  }

  if (!session) return <Login />

  if (!isAdmin) {
    return (
      <div className="admin-center">
        <div className="card narrow">
          <h1>{t('admin.notAdminTitle')}</h1>
          <p>{t('admin.notAdminBody', { email: session.user.email ?? '' })}</p>
          <p className="muted">{t('admin.notAdminHint')}</p>
          <button className="btn secondary" onClick={() => supabase.auth.signOut()}>
            {t('common.signOut')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="admin">
      <header className="admin-header">
        <Link to="/admin" className="brand">
          <span className="brand-badge">Race Day</span> <span className="brand-text">{t('admin.gameMaster')}</span>
        </Link>
        <nav className="admin-nav">
          <NavLink to="/admin" end>
            {t('nav.scripts')}
          </NavLink>
          <NavLink to="/admin/templates">{t('nav.templates')}</NavLink>
          <NavLink to="/admin/plays">{t('nav.plays')}</NavLink>
        </nav>
        <div className="header-right">
          <LanguageSwitch className="dark" />
          <span className="muted small">{session.user.email}</span>
          <button className="btn link" onClick={() => supabase.auth.signOut()}>
            {t('common.signOut')}
          </button>
        </div>
      </header>
      <main className="admin-main">
        <Routes>
          <Route index element={<ScriptList />} />
          <Route path="scripts/:id" element={<ScriptEditor />} />
          <Route path="templates" element={<TemplatesPage />} />
          <Route path="templates/:id" element={<TemplateEditor />} />
          <Route path="plays" element={<PlayList />} />
          <Route path="plays/:id" element={<PlayPage />} />
        </Routes>
      </main>
    </div>
  )
}
