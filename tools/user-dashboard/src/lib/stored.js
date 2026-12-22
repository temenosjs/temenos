import { useState } from 'react'

/** A choice this browser remembers. */
export function useStored(key, usual) {
  const [value, setValue] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? usual
    } catch {
      return usual
    }
  })
  const store = (next) => {
    setValue(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {}
  }
  return [value, store]
}
