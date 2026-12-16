// #region user
// src/auth/user.ts: the claims of a token become `user`, typed in every handler
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
  }
}

// #endregion user

export {}
