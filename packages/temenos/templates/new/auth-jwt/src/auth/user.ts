// Say once what a user is: the claims of a token become `user`, typed in every handler.
// Tokens come from your own login route (`sign()` from '@temenosjs/jwt') or an identity provider.
declare module 'temenos' {
  interface AuthUser {
    role?: 'admin' | 'member'
  }
}

export {}
