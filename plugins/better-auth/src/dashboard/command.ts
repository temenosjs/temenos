import { CliError, type Command, defineCommand } from 'temenos/cli'
import type { BetterAuthInstance } from '../plugin'
import { roleRules } from './describe'
import { contextOf } from './routes'

/** `tmn better-auth admin <email>`: the first administrator, who no one else could appoint. */
export function adminCommand(auth: BetterAuthInstance): Command {
  return defineCommand({
    name: 'admin',
    summary: 'Give a user the admin role; --create makes the account',
    usage: 'better-auth admin <email> [--create] [--name <name>]',
    flags: {
      create: { type: 'boolean', description: 'make the account, and print its password once' },
      name: { type: 'string', description: 'the name of a new account (default: from the email)' },
    },
    async run(ctx) {
      const email = ctx.args[0]?.trim().toLowerCase()
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new CliError(
          'USAGE',
          'give an email address: tmn better-auth admin ann@example.com',
          2,
        )
      const context = await contextOf(auth)
      const rules = roleRules(context)
      if (!rules.exists)
        throw new CliError(
          'NO_ROLES',
          "users of this app have no role. Add Better Auth's admin() plugin (from 'better-auth/plugins') and its columns, then try again.",
        )
      const role = rules.admin[0] as string
      const found = await context.internalAdapter.findUserByEmail(email)
      if (found) {
        await context.internalAdapter.updateUser(String(found.user.id), { role })
        ctx.print(`${email} now has the role '${role}'.`)
        return { email, role, created: false }
      }
      if (ctx.flags.create !== true)
        throw new CliError(
          'USER_NOT_FOUND',
          `no user has the address ${email}. Sign up in the app first, or add --create to make the account.`,
        )
      if (context.options.emailAndPassword?.enabled !== true)
        throw new CliError(
          'NO_PASSWORDS',
          'this app has no password sign-in, so an account made here could not be used. Sign up in the app first, then run this again.',
        )
      const password = Buffer.from(crypto.getRandomValues(new Uint8Array(15))).toString('base64url')
      const name =
        typeof ctx.flags.name === 'string' ? ctx.flags.name : (email.split('@')[0] as string)
      const user = await context.internalAdapter.createUser({
        email,
        name,
        role,
        emailVerified: true,
      })
      if (!user)
        throw new CliError('NOT_CREATED', 'a database hook of the app refused the account.')
      await context.internalAdapter.linkAccount({
        userId: user.id,
        providerId: 'credential',
        accountId: user.id,
        password: await context.password.hash(password),
      })
      // the admin plugin's own hook may have replaced the role with the default one
      if (user.role !== role) await context.internalAdapter.updateUser(String(user.id), { role })
      ctx.print(`Made ${email} with the role '${role}'.\nPassword (shown once): ${password}`)
      return { email, role, created: true, password }
    },
  })
}
