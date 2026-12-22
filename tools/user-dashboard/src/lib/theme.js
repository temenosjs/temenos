import { useState } from 'react'

/** The other theme, and a switch to it. The page picks the first one before anything is drawn. */
export function useTheme() {
  const root = document.documentElement
  const [theme, setTheme] = useState(root.dataset.theme)
  const next = theme === 'dark' ? 'light' : 'dark'
  return [
    next,
    () => {
      root.dataset.theme = next
      setTheme(next)
      try {
        localStorage.setItem('temenos-theme', next)
      } catch {}
    },
  ]
}
