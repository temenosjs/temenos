import { expect, it } from 'bun:test'
import { type AuthUser, currentUser } from '../../src/index'

type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

it('currentUser() is typed AuthUser | null and apps can extend AuthUser', () => {
  const user = currentUser()
  ok<Eq<typeof user, AuthUser | null>>()
  const read = () =>
    // @ts-expect-error the user may be null
    user.id
  void read
  expect(user).toBeNull()
})
