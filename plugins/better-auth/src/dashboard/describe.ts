// What the app's Better Auth configuration says the dashboard should show.
import { type AuthContext, type Field, pluginOf } from './context'

export interface FieldView {
  name: string
  label: string
  type: 'string' | 'number' | 'boolean' | 'date' | 'json' | 'list' | 'choice'
  choices?: readonly string[]
  required: boolean
}

export interface UserFieldView extends FieldView {
  /** The permission that changing it takes; `null` when it is not changed here. */
  edit: 'update' | 'email' | 'phone' | null
  /** Offered as a filter over the list. */
  filter: boolean
}

export interface SectionView {
  key: string
  label: string
  fields: FieldView[]
}

/** Names that hold a credential even when the configuration forgot `returned: false`. */
const SECRET =
  /password|passwd|secret|token|hash|backup|private|challenge|otp$|^(api_?)?key$|public_?key/i

const visible = (name: string, field: Field) => field.returned !== false && !SECRET.test(name)

const LABELS: Record<string, string> = {
  createdAt: 'Created',
  updatedAt: 'Updated',
  image: 'Image address',
  twoFactorEnabled: 'Two-factor sign-in',
  lastLoginMethod: 'Last sign-in method',
}

/** `membershipTier` → `Membership tier`. */
export function humanize(name: string): string {
  if (LABELS[name]) return LABELS[name]
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\bid\b/g, 'ID')
    .replace(/\bip\b/g, 'IP')
    .replace(/\burl\b/g, 'URL')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function view(name: string, field: Field): FieldView {
  const base = { name, label: humanize(name), required: field.required !== false }
  if (Array.isArray(field.type)) return { ...base, type: 'choice', choices: field.type }
  const type = field.type as string
  if (type.endsWith('[]')) return { ...base, type: 'list' }
  if (type === 'number' || type === 'boolean' || type === 'date' || type === 'json')
    return { ...base, type }
  return { ...base, type: 'string' }
}

/** Set by Better Auth itself, or by an action of their own on the page. */
const MANAGED = new Set([
  'createdAt',
  'updatedAt',
  'role',
  'banned',
  'banReason',
  'banExpires',
  'twoFactorEnabled',
  'isAnonymous',
  'lastLoginMethod',
])

export function userFields(context: AuthContext): UserFieldView[] {
  return Object.entries(context.tables.user?.fields ?? {})
    .filter(([name, field]) => visible(name, field))
    .map(([name, field]) => {
      const described = view(name, field)
      return {
        ...described,
        edit: MANAGED.has(name)
          ? null
          : name === 'email' || name === 'emailVerified'
            ? 'email'
            : name === 'phoneNumber' || name === 'phoneNumberVerified'
              ? 'phone'
              : 'update',
        filter: described.type === 'choice' || described.type === 'boolean' || name === 'role',
      }
    })
}

const pointsAtUser = (context: AuthContext, field: Field) =>
  field.references !== undefined &&
  (field.references.model === 'user' || field.references.model === context.tables.user?.modelName)

/** Shown with the user itself, or nothing but credentials. */
const OWN_PLACE = new Set(['user', 'session', 'account', 'verification', 'twoFactor'])

const NAMES: Record<string, string> = {
  passkey: 'Passkeys',
  apikey: 'API keys',
  member: 'Organizations',
  teamMember: 'Teams',
  invitation: 'Invitations sent',
  oauthApplication: 'OAuth apps',
  oauthClient: 'OAuth apps',
  oauthConsent: 'OAuth consents',
}

const plural = (label: string) => (label.endsWith('s') ? label : `${label}s`)

/** A table of the configuration with a column that points at the user: one section on their page. */
export interface Section extends SectionView {
  model: string
  column: string
  references: Record<string, string>
}

export function sections(context: AuthContext): Section[] {
  const found: Section[] = []
  for (const [model, table] of Object.entries(context.tables)) {
    if (OWN_PLACE.has(model)) continue
    const columns = Object.entries(table.fields).filter(([, field]) => pointsAtUser(context, field))
    const fields = Object.entries(table.fields).filter(([name, field]) => visible(name, field))
    for (const [column] of columns) {
      const shown = fields.filter(([name]) => name !== column)
      if (shown.length === 0) continue
      const label = NAMES[model] ?? plural(humanize(model))
      const references: Record<string, string> = {}
      for (const [name, field] of shown) {
        const target = Object.entries(context.tables).find(
          ([key, t]) => key === field.references?.model || t.modelName === field.references?.model,
        )
        // another table with a name to show in place of the id (an organization, a team)
        if (target?.[1].fields.name) references[name] = target[0]
      }
      found.push({
        key: columns.length > 1 ? `${model}.${column}` : model,
        label: columns.length > 1 ? `${label} (${humanize(column.replace(/Id$/, ''))})` : label,
        model,
        column,
        references,
        fields: shown.map(([name, field]) => view(name, field)),
      })
    }
  }
  return found
}

export interface SignInView {
  password: boolean
  username: boolean
  social: { id: string; name: string }[]
  emailOtp: boolean
  magicLink: boolean
  passkey: boolean
  /** The app mails a link to choose a new password. */
  passwordReset: boolean
  /** The app mails the link that verifies an address. */
  verificationMail: boolean
  minPasswordLength: number
  /** How many digits each code has. */
  digits: { mail: number; app: number; secondMail: number }
  /** For how many days a device can skip the second step. */
  trustDays: number
}

const DAY_SECONDS = 86_400
const positive = (value: unknown, usual: number): number =>
  typeof value === 'number' && value > 0 ? value : usual

export function signInMethods(context: AuthContext): SignInView {
  const password = context.options.emailAndPassword?.enabled === true
  const second = (pluginOf(context, 'two-factor')?.options ?? {}) as {
    totpOptions?: { digits?: number }
    otpOptions?: { digits?: number }
    trustDeviceMaxAge?: number
  }
  return {
    password,
    username: password && pluginOf(context, 'username') !== undefined,
    social: context.socialProviders.map(({ id, name }) => ({ id, name })),
    emailOtp: pluginOf(context, 'email-otp') !== undefined,
    magicLink: pluginOf(context, 'magic-link') !== undefined,
    passkey: pluginOf(context, 'passkey') !== undefined,
    passwordReset: password && Boolean(context.options.emailAndPassword?.sendResetPassword),
    verificationMail: Boolean(context.options.emailVerification?.sendVerificationEmail),
    minPasswordLength: context.options.emailAndPassword?.minPasswordLength ?? 8,
    digits: {
      mail: positive(pluginOf(context, 'email-otp')?.options?.otpLength, 6),
      app: positive(second.totpOptions?.digits, 6),
      secondMail: positive(second.otpOptions?.digits, 6),
    },
    trustDays: Math.max(
      1,
      Math.round(positive(second.trustDeviceMaxAge, 30 * DAY_SECONDS) / DAY_SECONDS),
    ),
  }
}

export interface AuthRules {
  /** Anyone can make an account with a password; null without passwords. */
  signUp: boolean | null
  /** Signing in with a password needs a verified address; null without passwords. */
  verifiedOnly: boolean | null
  /** Seconds a session lasts without a visit. */
  sessionSeconds: number
}

/** What the configuration says about accounts and sessions, with Better Auth's own defaults. */
export function authRules(context: AuthContext): AuthRules {
  const { emailAndPassword: password, session } = context.options
  return {
    signUp: password?.enabled ? password.disableSignUp !== true : null,
    verifiedOnly: password?.enabled ? password.requireEmailVerification === true : null,
    sessionSeconds: positive(session?.expiresIn, 7 * DAY_SECONDS),
  }
}

const list = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
    .map((v) => String(v).trim())
    .filter(Boolean)

/** The roles of a user: Better Auth's admin plugin keeps several as `a,b`. */
export const rolesOf = (user: { role?: unknown }): string[] => list(user.role)

export interface RoleRules {
  /** The user table has a `role`. */
  exists: boolean
  /** Roles that count as an administrator. */
  admin: string[]
  /** Every role the configuration names; empty when it names none. */
  known: string[]
  /** Roles to offer: the known ones, else the administrator's and the default one. */
  suggested: string[]
  adminUserIds: string[]
}

export function roleRules(context: AuthContext): RoleRules {
  const field = context.tables.user?.fields.role
  const admin = pluginOf(context, 'admin')
  const options = admin?.options ?? {}
  const adminRoles = list(options.adminRoles)
  const known = admin
    ? [
        ...Object.keys((options.roles as object | undefined) ?? { admin: 1, user: 1 }),
        ...list(options.defaultRole),
      ]
    : Array.isArray(field?.type)
      ? [...field.type]
      : []
  const administrators = adminRoles.length > 0 ? adminRoles : ['admin']
  const usual = typeof field?.defaultValue === 'string' ? list(field.defaultValue) : []
  return {
    exists: field !== undefined,
    admin: administrators,
    known: [...new Set(known)],
    suggested: [...new Set(known.length > 0 ? known : field ? [...administrators, ...usual] : [])],
    adminUserIds: list(options.adminUserIds),
  }
}
