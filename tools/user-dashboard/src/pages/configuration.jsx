import { Bar, Dot, Icon, Title } from '../components/pieces'
import { ProviderMark } from '../components/provider'
import { Rows } from '../components/rows'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { useApi } from '../lib/api'
import { count, plural } from '../lib/words'

const PERMISSIONS = {
  create: 'Add users',
  update: 'Edit users',
  email: 'Change email addresses',
  phone: 'Change phone numbers',
  role: 'Change roles',
  ban: 'Ban users',
  password: 'Set passwords',
  impersonate: 'Sign in as a user',
  delete: 'Delete users',
  sessions: 'See sessions',
  revoke: 'End sessions',
}

const FROM_CODE =
  'Read from this app’s Better Auth configuration. Change the code and this page follows.'

const days = (seconds) => {
  const [size, name] = [
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ].find(([n]) => seconds >= n) ?? [1, 'second']
  return plural(Math.round((seconds / size) * 10) / 10, name)
}

export function Authentication({ session }) {
  const { signIn, has, rules } = session
  const { data } = useApi(`/overview?offset=${new Date().getTimezoneOffset()}`)
  const accounts = (id) => {
    const found = data?.methods.find((m) => m.id === id)
    return found && plural(found.count, 'user')
  }
  const ways = [
    signIn.password && {
      name: signIn.username ? 'Password, with email or username' : 'Password',
      icon: 'key',
      used: accounts('credential'),
    },
    signIn.emailOtp && { name: 'Code by mail', icon: 'mail' },
    signIn.magicLink && { name: 'Link by mail', icon: 'link' },
    signIn.passkey && {
      name: 'Passkey',
      icon: 'passkey',
      used: data && data.passkeys !== null && plural(data.passkeys, 'passkey'),
    },
    ...signIn.social.map((p) => ({ name: p.name, id: p.id, used: accounts(p.id) })),
  ].filter(Boolean)
  const add = [
    !has.admin && ['admin()', 'adds users, bans, sets passwords and signs in as a user'],
    !has.twoFactor && ['twoFactor()', 'asks for a code after the password'],
    !has.organizations && ['organization()', 'adds teams of users, with their own page here'],
  ].filter(Boolean)
  const settings = [
    rules.signUp !== null && [
      'Anyone can sign up with a password',
      rules.signUp ? 'Yes' : 'No',
      'emailAndPassword.disableSignUp',
    ],
    rules.verifiedOnly !== null && [
      'A verified email is needed to sign in',
      rules.verifiedOnly ? 'Yes' : 'No',
      'emailAndPassword.requireEmailVerification',
    ],
    signIn.password && [
      'Shortest password',
      plural(signIn.minPasswordLength, 'character'),
      'emailAndPassword.minPasswordLength',
    ],
    signIn.password && [
      'People can reset a forgotten password',
      signIn.passwordReset ? 'Yes' : 'No',
      'emailAndPassword.sendResetPassword',
    ],
    ['A session ends after', `${days(rules.sessionSeconds)} without a visit`, 'session.expiresIn'],
  ].filter(Boolean)
  return (
    <>
      <Bar trail={[['Manage'], ['Authentication', 'lock']]} />
      <Title lead={FROM_CODE}>Authentication</Title>
      <div className="split even">
        <section>
          <h2>Ways to sign in</h2>
          <ul className="rows">
            {ways.map(({ name, icon, id, used }) => (
              <li key={name}>
                <span className="glyph">
                  {icon ? <Icon name={icon} /> : <ProviderMark id={id} name={name} />}
                </span>
                <div>
                  <b>{name}</b>
                </div>
                {used && <span className="muted">{used}</span>}
              </li>
            ))}
            {ways.length === 0 && (
              <li>
                <div>None that this page knows. See the plugins.</div>
              </li>
            )}
          </ul>
          <h2>Second step</h2>
          <ul className="rows">
            <li>
              <span className="glyph">
                <Icon name="shield" />
              </span>
              <div>
                <b>Two-factor sign-in</b>
                <small>
                  {!has.twoFactor
                    ? 'Not part of this app'
                    : !data || data.twoFactor === null
                      ? 'People can turn it on'
                      : `${count(data.twoFactor)} of ${plural(data.total, 'user')} turned it on`}
                </small>
              </div>
              {has.twoFactor && data?.twoFactor > 0 && (
                <Button asChild>
                  <a href="#/users?is.twoFactorEnabled=true">See who</a>
                </Button>
              )}
            </li>
          </ul>
        </section>
        <section>
          <h2>Settings</h2>
          <dl className="settings">
            {settings.map(([name, value, code]) => (
              <div key={code}>
                <dt>
                  {name}
                  <code>
                    {code.split('.')[0]}.<wbr />
                    {code.split('.')[1]}
                  </code>
                </dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <h2>Better Auth plugins</h2>
          {session.plugins.length ? (
            <p className="tags">
              {session.plugins.map((p) => (
                <Badge key={p}>{p}</Badge>
              ))}
            </p>
          ) : (
            <p className="muted">None</p>
          )}
          {add.length > 0 && (
            <>
              <h2>You could add</h2>
              <dl className="could">
                {add.map(([code, text]) => (
                  <div key={code}>
                    <dt>
                      <code>{code}</code>
                    </dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </section>
      </div>
    </>
  )
}

export const Access = ({ session }) => (
  <>
    <Bar trail={[['Manage'], ['Permissions', 'permissions']]} />
    <Title lead="What your own account may do here. The app’s configuration decides it.">
      Permissions
    </Title>
    <ul className="rows narrow">
      {Object.entries(PERMISSIONS)
        .filter(([key]) => key !== 'phone' || session.fields.some((f) => f.name === 'phoneNumber'))
        .map(([key, text]) => (
          <li key={key}>
            <div>{text}</div>
            <Dot tone={session.can[key] ? 'ok' : ''}>
              {session.can[key] ? 'Allowed' : 'Not allowed'}
            </Dot>
          </li>
        ))}
    </ul>
  </>
)

export const Fields = ({ session }) => (
  <>
    <Bar trail={[['Manage'], ['User fields', 'fields']]} />
    <Title total={session.fields.length} lead={FROM_CODE}>
      User fields
    </Title>
    <Rows
      columns={[
        { name: 'label', label: 'Field' },
        { name: 'name', label: 'Name in the code' },
        { name: 'type', label: 'Type' },
        { name: 'required', label: 'Required', type: 'boolean' },
      ]}
      rows={session.fields.map((f) => ({
        ...f,
        id: f.name,
        type: f.choices ? f.choices.join(', ') : f.type,
      }))}
    />
  </>
)
