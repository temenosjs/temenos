import type { LDContext } from '@launchdarkly/node-server-sdk'
import type { FlagContext } from 'temenos'

/**
 * Who LaunchDarkly is asked about: the user (everyone without a login is one anonymous user) and,
 * when there is one, the tenant as a second context. Attributes go on both.
 */
export function contextOf(context: FlagContext, tenantKind: string): LDContext {
  const { userId, tenantId } = context
  // LaunchDarkly's own fields say who this is: attributes must not
  const { key: _key, kind: _kind, anonymous: _anonymous, ...attributes } = context.attributes ?? {}
  const user =
    userId !== undefined
      ? { ...attributes, key: userId }
      : {
          ...attributes,
          key: tenantId === undefined ? 'anonymous' : `tenant:${tenantId}`,
          anonymous: true,
        }
  if (tenantId === undefined) return { ...user, kind: 'user' }
  return { kind: 'multi', user, [tenantKind]: { ...attributes, key: tenantId } }
}
