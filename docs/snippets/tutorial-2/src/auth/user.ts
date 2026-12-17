// src/auth/user.ts: the claims of a token become `user`, typed in every handler. (The app that
// `tmn new` writes has `role?`; here it matches the other examples, which share one typecheck.)
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
  }
}

export {}
