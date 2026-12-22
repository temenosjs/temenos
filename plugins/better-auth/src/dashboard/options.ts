/** A user as Better Auth returns it: its own fields and those of your configuration. */
export interface DashboardUser {
  id: string
  email: string
  name: string
  [field: string]: unknown
}

/** What `dashboard.allow` decides on. */
export interface DashboardRequest {
  user: DashboardUser
  action: 'view' | 'change'
}

/** `dashboard` of `betterAuth()`: a page for managing users, served by the app itself. */
export interface UserDashboardOptions {
  /** Where the page is served. Default `/admin/users`. */
  prefix?: string
  /**
   * Who may open it (`action: 'view'`) and who may change something (`action: 'change'`). Default:
   * users with the role `admin` (with Better Auth's admin plugin, its `adminRoles` and
   * `adminUserIds`), for both. Only `true` lets the person in; a throw refuses. With the admin
   * plugin, its permissions still decide what each person can do inside.
   *
   * @example
   * ({ user, action }) => user.role === 'admin' || (user.role === 'support' && action === 'view')
   */
  allow?: (request: DashboardRequest) => boolean | Promise<boolean>
  /** Name shown at the top. Default: Better Auth's `appName`. */
  title?: string
  /** Where "Open the app" leads after signing in as a user. Default `/`. */
  appUrl?: string
  /**
   * Your app's own data about a user, one tab each: a title, and a function that returns rows.
   *
   * @example
   * { Loans: (user) => loanService.listFor(user.id) }
   */
  userData?: Record<string, (user: DashboardUser) => readonly object[] | Promise<readonly object[]>>
}
