import { Auth, type AuthProvider } from '../plugins/contracts'
import { getProvider, registryOf } from '../plugins/registry'

export type { AuthProvider }

/**
 * Installs an auth provider on an app without a plugin. For tests and fixtures; real apps add an
 * auth plugin that provides the `Auth` contract.
 */
export function setAuthProvider(app: object, provider: AuthProvider): void {
  const registry = registryOf(app)
  if (!registry) throw new Error('setAuthProvider needs an app made by createApp()')
  registry.providers.set(Auth.name, { plugin: 'test', implementation: provider })
}

export function getAuthProvider(app: object): AuthProvider | undefined {
  return getProvider(registryOf(app), Auth)
}
