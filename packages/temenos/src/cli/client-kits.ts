import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** What a kit's files need to know about the API. */
export interface KitContext {
  /** The site's folder. */
  dir: string
  /** The API's address in development, when it is not the default `http://localhost:3000`. */
  devUrl: string | undefined
  /** API paths that already begin with `/api` (Better Auth's). */
  keep: readonly string[]
}

export interface KitFile {
  path: string
  content: string
}

export interface KitPlan {
  /** Where the API's types go, in the site's folder. */
  types: string
  files: KitFile[]
  /** What is left to do by hand. */
  notes: string[]
  /** How a page calls the API, shown at the end. */
  example: string
}

export interface Kit {
  id: string
  label: string
  /** A package that only this kit's sites depend on. The first kit that matches wins. */
  packages: readonly string[]
  /** The port `npm run dev` takes. */
  port: number
  plan(context: KitContext): KitPlan
}

/** `{ a: 1 }` as an argument, or nothing. */
const argument = (entries: readonly (string | false | undefined)[]) => {
  const given = entries.filter(Boolean)
  return given.length ? `{ ${given.join(', ')} }` : ''
}

const devUrl = (context: KitContext) =>
  context.devUrl !== undefined && `devUrl: '${context.devUrl}'`

const proxyCall = (context: KitContext) =>
  `apiProxy(${argument([
    devUrl(context),
    context.keep.length > 0 && `keep: [${context.keep.map((path) => `'${path}'`).join(', ')}]`,
  ])})`

const PROXY_NOTE = `// Everything under /api goes on to the API, so the browser only talks to this site: login cookies
// work and there is no CORS to set up. API_URL is the API's address on the server.
`

const typesImport = (from = './api.gen') => `import { apiClient } from 'temenos/frontend'
import type { Api } from '${from}'
`

/** One client for both sides, for kits that know the current request everywhere on the server. */
const isomorphic = (imports: string, before: string, request: string, context: KitContext) =>
  `${imports}${typesImport()}
${before}/**
 * The API, typed. In the browser it calls this site's own /api; while a page renders on the server,
 * the API itself, as the visitor. \`unwrap(api.books.get())\` gives the data or throws an ApiError.
 */
export const api = apiClient<Api>(${argument([devUrl(context), request])})
`

/** Two clients, for kits that hand the request to each loader. */
const perRequest = (context: KitContext, usage: string) => `${typesImport()}
/** The API, typed, for code that runs in the browser: it calls this site's own /api. */
export const api = apiClient<Api>()

/** The same for the server, as the visitor whose request this is: \`${usage}\`. */
export const apiFor = (request: Request) => apiClient<Api>(${argument([devUrl(context), 'request'])})
`

const METHODS = ['DELETE', 'GET', 'PATCH', 'POST', 'PUT']

/** `src/` when the site has one. */
const src = (dir: string, path: string) => (existsSync(join(dir, 'src')) ? `src/${path}` : path)

const next: Kit = {
  id: 'next',
  label: 'Next.js',
  packages: ['next'],
  port: 3000,
  plan: (context) => ({
    types: src(context.dir, 'lib/api.gen.ts'),
    files: [
      {
        path: src(context.dir, 'lib/api.ts'),
        content: isomorphic(
          '',
          '',
          "request: async () => (await import('next/headers')).headers()",
          context,
        ),
      },
      {
        path: src(context.dir, 'app/api/[...path]/route.ts'),
        content: `import { apiProxy } from 'temenos/frontend'

${PROXY_NOTE}const proxy = ${proxyCall(context)}

export { ${METHODS.map((method) => `proxy as ${method}`).join(', ')} }
`,
      },
    ],
    notes: [],
    example: `// a server component\nimport { unwrap } from 'temenos/frontend'\nimport { api } from '@/lib/api'\n\nconst data = await unwrap(api.<route>.get())`,
  }),
}

const tanstack = (framework: 'react' | 'solid'): Kit => ({
  id: framework === 'react' ? 'tanstack-start' : 'tanstack-start-solid',
  label: framework === 'react' ? 'TanStack Start' : 'TanStack Start (Solid)',
  packages: [`@tanstack/${framework}-start`],
  port: 3000,
  plan: (context) => ({
    types: 'src/lib/api.gen.ts',
    files: [
      {
        path: 'src/lib/api.ts',
        content: isomorphic(
          `import { createIsomorphicFn } from '@tanstack/${framework}-start'
import { getRequestHeaders } from '@tanstack/${framework}-start/server'
`,
          `const visitor = createIsomorphicFn()
  .server(() => getRequestHeaders())
  .client(() => undefined)

`,
          'request: visitor',
          context,
        ),
      },
      {
        path: 'src/routes/api/$.ts',
        content: `import { createFileRoute } from '@tanstack/${framework}-router'
import { getRequestIP } from '@tanstack/${framework}-start/server'
import { apiProxy } from 'temenos/frontend'

${PROXY_NOTE}const proxy = ${proxyCall(context)}

export const Route = createFileRoute('/api/$')({
  server: { handlers: { ANY: ({ request }) => proxy(request, { address: () => getRequestIP() }) } },
})
`,
      },
    ],
    notes: [],
    example: `// a route\nimport { unwrap } from 'temenos/frontend'\nimport { api } from '../lib/api'\n\nloader: () => unwrap(api.<route>.get())`,
  }),
})

const astro: Kit = {
  id: 'astro',
  label: 'Astro',
  packages: ['astro'],
  port: 4321,
  plan: (context) => ({
    types: 'src/lib/api.gen.ts',
    files: [
      { path: 'src/lib/api.ts', content: perRequest(context, 'apiFor(Astro.request)') },
      {
        path: 'src/pages/api/[...path].ts',
        content: `import type { APIRoute } from 'astro'
import { apiProxy } from 'temenos/frontend'

export const prerender = false

${PROXY_NOTE}const proxy = ${proxyCall(context)}

export const ALL: APIRoute = (context) =>
  proxy(context.request, { address: () => context.clientAddress })
`,
      },
    ],
    notes: [
      'Pages that call the API for their visitor need `export const prerender = false`, and the site a server adapter. If it has none: npx astro add node',
    ],
    example: `---\n// a page\nimport { unwrap } from 'temenos/frontend'\nimport { apiFor } from '../lib/api'\n\nexport const prerender = false\nconst data = await unwrap(apiFor(Astro.request).<route>.get())\n---`,
  }),
}

const sveltekit: Kit = {
  id: 'sveltekit',
  label: 'SvelteKit',
  packages: ['@sveltejs/kit'],
  port: 5173,
  plan: (context) => ({
    types: 'src/lib/api.gen.ts',
    files: [
      {
        path: 'src/lib/api.ts',
        content: `${typesImport()}
/** The API, typed, for components: it calls this site's own /api. */
export const api = apiClient<Api>()
`,
      },
      {
        path: 'src/lib/server/api.ts',
        content: `import { getRequestEvent } from '$app/server'
${typesImport('../api.gen')}
/** The API, typed, for +page.server.ts, actions and hooks: it is called as the visitor. */
export const api = apiClient<Api>(${argument([devUrl(context), 'request: () => getRequestEvent().request'])})
`,
      },
      {
        path: 'src/routes/api/[...path]/+server.ts',
        content: `import { apiProxy } from 'temenos/frontend'
import type { RequestHandler } from './$types'

${PROXY_NOTE}const proxy = ${proxyCall(context)}

export const fallback: RequestHandler = ({ request, getClientAddress }) =>
  proxy(request, { address: getClientAddress })
`,
      },
    ],
    notes: [],
    example: `// +page.server.ts\nimport { unwrap } from 'temenos/frontend'\nimport { api } from '../lib/server/api'\n\nexport const load = async () => ({ data: await unwrap(api.<route>.get()) })`,
  }),
}

const nuxt: Kit = {
  id: 'nuxt',
  label: 'Nuxt',
  packages: ['nuxt'],
  port: 3000,
  plan: (context) => {
    const app = existsSync(join(context.dir, 'app')) ? 'app/' : ''
    return {
      types: `${app}lib/api.gen.ts`,
      files: [
        {
          path: `${app}composables/useApi.ts`,
          content: `${typesImport('../lib/api.gen')}
/**
 * The API, typed: \`const api = useApi()\` in a component's setup. In the browser it calls this
 * site's own /api; while the server renders, the API itself, as the visitor.
 */
export const useApi = () =>
  apiClient<Api>(${argument([devUrl(context), 'request: import.meta.server ? useRequestHeaders() : undefined'])})
`,
        },
        {
          path: 'server/api/[...path].ts',
          content: `import { apiProxy } from 'temenos/frontend'

${PROXY_NOTE}const proxy = ${proxyCall(context)}

export default defineEventHandler((event) =>
  proxy(toWebRequest(event), { address: () => getRequestIP(event) }),
)
`,
        },
      ],
      notes: [],
      example: `<script setup lang="ts">\nimport { unwrap } from 'temenos/frontend'\n\nconst api = useApi()\nconst { data } = await useAsyncData('<route>', () => unwrap(api.<route>.get()))\n</script>`,
    }
  },
}

const reactRouter: Kit = {
  id: 'react-router',
  label: 'React Router',
  packages: ['@react-router/dev'],
  port: 5173,
  plan: (context) => ({
    types: 'app/lib/api.gen.ts',
    files: [
      { path: 'app/lib/api.ts', content: perRequest(context, 'apiFor(request)') },
      {
        path: 'app/routes/api.$.ts',
        content: `import { apiProxy } from 'temenos/frontend'

${PROXY_NOTE}const proxy = ${proxyCall(context)}

type Args = { request: Request }
export const loader = ({ request }: Args) => proxy(request)
export const action = ({ request }: Args) => proxy(request)
`,
      },
    ],
    notes: [
      "Add the route to app/routes.ts (not needed with file routes): route('api/*', 'routes/api.$.ts')",
    ],
    example: `// a route\nimport { unwrap } from 'temenos/frontend'\nimport { apiFor } from '../lib/api'\n\nexport const loader = ({ request }: Route.LoaderArgs) => unwrap(apiFor(request).<route>.get())`,
  }),
}

const solidStart: Kit = {
  id: 'solid-start',
  label: 'SolidStart',
  packages: ['@solidjs/start'],
  port: 3000,
  plan: (context) => ({
    types: 'src/lib/api.gen.ts',
    files: [
      {
        path: 'src/lib/api.ts',
        content: isomorphic(
          "import { getRequestEvent } from 'solid-js/web'\n",
          '',
          'request: () => getRequestEvent()?.request',
          context,
        ),
      },
      {
        path: 'src/routes/api/[...path].ts',
        content: `import type { APIEvent } from '@solidjs/start/server'
import { apiProxy } from 'temenos/frontend'

${PROXY_NOTE}const proxy = ${proxyCall(context)}
const handler = ({ request, clientAddress }: APIEvent) => proxy(request, { address: clientAddress })

export { ${METHODS.map((method) => `handler as ${method}`).join(', ')} }
`,
      },
    ],
    notes: [],
    example: `// a route\nimport { createAsync } from '@solidjs/router'\nimport { unwrap } from 'temenos/frontend'\nimport { api } from '~/lib/api'\n\nconst data = createAsync(() => unwrap(api.<route>.get()))`,
  }),
}

const vite: Kit = {
  id: 'vite',
  label: 'Vite',
  packages: ['vite'],
  port: 5173,
  plan: (context) => {
    const kept = context.keep.map((path) => `path.startsWith('${path}/')`).join(' || ')
    const strip = "path.replace(/^\\/api/, '')"
    return {
      types: 'src/lib/api.gen.ts',
      files: [
        {
          path: 'src/lib/api.ts',
          content: `${typesImport()}
/** The API, typed. It is called at this site's own /api, which the server passes on to the API. */
export const api = apiClient<Api>()
`,
        },
      ],
      notes: [
        `A Vite site has no server of its own, so /api is passed on by the one in front of it. In development, add to vite.config.ts:\n\n  server: {\n    proxy: {\n      '/api': {\n        target: '${context.devUrl ?? 'http://localhost:3000'}',\n        rewrite: (path) => ${kept ? `(${kept} ? path : ${strip})` : strip},\n      },\n    },\n  },\n\n  In production give /api the same rule in your web server or CDN, or call the API's own address: apiClient<Api>({ base: 'https://api.example.com' }), with the site in the API's CORS_ORIGINS.`,
      ],
      example: `// a component with TanStack Query\nimport { unwrap } from 'temenos/frontend'\nimport { api } from './lib/api'\n\nuseQuery({ queryKey: ['<route>'], queryFn: () => unwrap(api.<route>.get()) })`,
    }
  },
}

/** In the order they are looked for: Vite is a part of most of the others. */
export const KITS: readonly Kit[] = [
  next,
  tanstack('react'),
  tanstack('solid'),
  astro,
  sveltekit,
  nuxt,
  reactRouter,
  solidStart,
  vite,
]

/** Any other site: the client and the types, and how to make the route. */
export const OTHER: Kit = {
  id: 'other',
  label: 'another kit',
  packages: [],
  port: 0,
  plan: (context) => ({
    types: src(context.dir, 'lib/api.gen.ts'),
    files: [
      { path: src(context.dir, 'lib/api.ts'), content: perRequest(context, 'apiFor(request)') },
    ],
    notes: [
      `This kit is not one tmn knows. Give it a route for every method under /api/* that returns the proxy's answer:\n\n  import { apiProxy } from 'temenos/frontend'\n\n  const proxy = ${proxyCall(context)}\n  // in the route: return proxy(request)   (request is a web Request)`,
    ],
    example: `import { unwrap } from 'temenos/frontend'\nimport { apiFor } from './lib/api'\n\nconst data = await unwrap(apiFor(request).<route>.get())`,
  }),
}
