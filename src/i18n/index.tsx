/* Tiny translation layer.
   To add a language: create xx.ts with the same keys as en.ts, add it to DICTS and LANGUAGES. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { en, type Dict, type Key } from './en'
import { sv } from './sv'

export type Lang = 'sv' | 'en'

const DICTS: Record<Lang, Dict> = { sv, en }
export const LANGUAGES: { code: Lang; label: string }[] = [
  { code: 'sv', label: 'Svenska' },
  { code: 'en', label: 'English' },
]
const DEFAULT_LANG: Lang = 'sv'
const STORAGE_KEY = 'raceday.lang'

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as Lang | null
    if (saved && saved in DICTS) return saved
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_LANG
}

type Vars = Record<string, string | number>
export type T = (key: Key, vars?: Vars) => string

function translate(lang: Lang, key: Key, vars?: Vars): string {
  const entry = DICTS[lang][key] ?? en[key]
  if (typeof entry === 'function') return entry(vars ?? {})
  if (!vars) return entry
  return entry.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`))
}

type Ctx = { lang: Lang; setLang: (l: Lang) => void; t: T }
const I18nContext = createContext<Ctx | null>(null)

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang)

  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])

  const setLang = useCallback((l: Lang) => {
    setLangState(l)
    try {
      localStorage.setItem(STORAGE_KEY, l)
    } catch {
      /* ignore */
    }
  }, [])

  const t = useCallback<T>((key, vars) => translate(lang, key, vars), [lang])
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider')
  return ctx
}

export function LanguageSwitch({ className = '' }: { className?: string }) {
  const { lang, setLang } = useI18n()
  return (
    <div className={`lang-switch ${className}`}>
      {LANGUAGES.map((l) => (
        <button key={l.code} type="button" className={l.code === lang ? 'on' : ''} onClick={() => setLang(l.code)}>
          {l.label}
        </button>
      ))}
    </div>
  )
}

/** "4:05" style countdown. */
export function formatCountdown(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
