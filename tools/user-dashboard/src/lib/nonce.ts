import { setNonce } from 'get-nonce'

/** The page's policy allows a style element only with this; menus and dialogs add one that locks scrolling. */
export const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce

if (nonce) setNonce(nonce)
