import { useEffect, useState } from 'react'

const readRoute = () => {
  const [path, search] = (location.hash.slice(1) || '/').split('?')
  return {
    parts: path.split('/').filter(Boolean).map(decodeURIComponent),
    query: new URLSearchParams(search),
  }
}
export const go = (path, query) => {
  const text = query ? new URLSearchParams(query).toString() : ''
  location.hash = text ? `${path}?${text}` : path
}

export function useRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const changed = () => {
      setRoute(readRoute())
      scrollTo(0, 0)
    }
    addEventListener('hashchange', changed)
    return () => removeEventListener('hashchange', changed)
  }, [])
  return route
}
