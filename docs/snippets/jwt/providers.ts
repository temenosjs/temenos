import { jwt } from '@temenosjs/jwt'
import { createApp, ForbiddenException, type RouteGuard, routes } from 'temenos'

const env = {
  AUTH0_ISSUER: process.env.AUTH0_ISSUER ?? 'https://library.eu.auth0.com/',
  AUTH0_AUDIENCE: 'https://api.library.example',
  CLERK_ISSUER: process.env.CLERK_ISSUER ?? 'https://clerk.library.example',
  WEB_URL: 'https://library.example',
  SUPABASE_URL: process.env.SUPABASE_URL ?? 'https://abcdefgh.supabase.co',
}

declare module 'temenos' {
  interface AuthUser {
    permissions?: string[]
  }
}

// #region auth0
// AUTH0_ISSUER=https://library.eu.auth0.com/   (with the slash at the end)
// AUTH0_AUDIENCE=https://api.library.example   (the identifier of your API in Auth0)
export const auth0 = jwt({
  jwks: `${env.AUTH0_ISSUER}.well-known/jwks.json`,
  issuer: env.AUTH0_ISSUER,
  audience: env.AUTH0_AUDIENCE,
  user: (claims) => ({
    id: claims.sub as string,
    role: 'member',
    permissions: (claims.permissions as string[] | undefined) ?? [],
  }),
})
// #endregion auth0

// #region clerk
// CLERK_ISSUER=https://clerk.library.example   (the Frontend API URL)
export const clerk = jwt({
  jwks: `${env.CLERK_ISSUER}/.well-known/jwks.json`,
  issuer: env.CLERK_ISSUER,
  user: (claims) => {
    // no `aud` in these tokens: `azp` is the site they were made for
    if (claims.azp && claims.azp !== env.WEB_URL) throw new Error('token of another site')
    const organization = claims.o as { rol?: string } | undefined
    return {
      id: claims.sub as string,
      role: organization?.rol === 'admin' ? 'admin' : 'member',
    }
  },
})
// #endregion clerk

// #region supabase
// SUPABASE_URL=https://abcdefgh.supabase.co
export const supabase = jwt({
  jwks: `${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`,
  issuer: `${env.SUPABASE_URL}/auth/v1`,
  audience: 'authenticated',
  user: (claims) => {
    // `role` is the Postgres role there ('authenticated'), so keep yours in app_metadata,
    // which only your server can write (user_metadata can be changed by the user)
    const app = claims.app_metadata as { role?: string } | undefined
    return {
      id: claims.sub as string,
      email: claims.email as string,
      role: app?.role === 'admin' ? 'admin' : 'member',
    }
  },
})
// #endregion supabase

// #region permissions
// src/guards/can.ts
export const can =
  (permission: string): RouteGuard =>
  ({ user }) => {
    if (!user?.permissions?.includes(permission))
      throw new ForbiddenException(`You need the permission ${permission}`)
  }

export const fineRoutes = routes('/fines').post('/:id/waive', ({ params }) => ({ id: params.id }), {
  guard: can('waive:fines'),
})
// #endregion permissions

const whoami = routes('/me').get('/', ({ user }) => ({ ...user }))
export const auth0App = createApp().use(auth0).use(whoami).use(fineRoutes)
export const clerkApp = createApp().use(clerk).use(whoami)
export const supabaseApp = createApp().use(supabase).use(whoami)
