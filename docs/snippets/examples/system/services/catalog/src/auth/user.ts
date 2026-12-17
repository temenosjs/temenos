// The user every service sees: the gateway checks the login and passes the user on.
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
  }
}

export {}
