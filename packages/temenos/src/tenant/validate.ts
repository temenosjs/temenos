import { BadRequestException } from '../errors/exceptions'

/** What a tenant id may be: letters, digits, `_` and `-`, up to 64 characters. */
export const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/

/** Throws unless `id` is a plain identifier: letters, digits, `_` and `-`, up to 64 characters. */
export function assertTenantId(id: string): string {
  if (typeof id !== 'string' || !TENANT_ID.test(id)) {
    throw new BadRequestException(
      'The tenant id may only contain letters, digits, _ and -, up to 64 characters (got an invalid tenant id)',
      { code: 'INVALID_TENANT' },
    )
  }
  return id
}
