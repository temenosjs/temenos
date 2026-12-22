// What a link brought along when the page opened: read once, then taken out of the address.
const params = new URLSearchParams(location.search)

export const landing = {
  /** From a "choose a new password" mail. */
  reset: params.has('reset'),
  token: params.get('token'),
  /** Why a sign-in elsewhere, or a link, did not work. */
  error: params.get('error'),
}
if (location.search) history.replaceState(null, '', location.pathname + location.hash)

const RETURN = 'temenos-users-return'

/** Remembers the page someone wanted, before the browser leaves for another site to sign in. */
export const leaving = () => {
  try {
    sessionStorage.setItem(RETURN, location.hash)
  } catch {}
}
try {
  const wanted = sessionStorage.getItem(RETURN)
  sessionStorage.removeItem(RETURN)
  if (wanted && !location.hash) location.replace(wanted)
} catch {}
