// the token carries the member's email, for the mails below
declare module 'temenos' {
  interface AuthUser {
    role: 'admin' | 'member'
    email?: string
  }
}

export {}
