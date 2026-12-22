import { Bar, Dot, Icon, Title } from '../components/pieces'
import { Rows } from '../components/rows'
import { Badge } from '../components/ui/badge'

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

export function Authentication({ session }) {
  const { signIn, has } = session
  const ways = [
    ['Password', signIn.password, 'key'],
    ['Username', signIn.username, 'person'],
    ['Code by mail', signIn.emailOtp, 'mail'],
    ['Link by mail', signIn.magicLink, 'link'],
    ['Passkey', signIn.passkey, 'lock'],
    ['Two-factor codes', has.twoFactor, 'shield'],
    ...signIn.social.map((p) => [p.name, true, 'external']),
  ].filter(([, on]) => on)
  const add = [
    !has.admin && ['admin()', 'adds users, bans, sets passwords and signs in as a user'],
    !has.twoFactor && ['twoFactor()', 'asks for a code after the password'],
    !has.organizations && ['organization()', 'adds teams of users, with their own page here'],
  ].filter(Boolean)
  return (
    <>
      <Bar trail={[['Manage'], ['Authentication', 'lock']]} />
      <Title lead={FROM_CODE}>Authentication</Title>
      <div className="split even">
        <section>
          <h2>Ways to sign in</h2>
          <ul className="rows">
            {ways.map(([name, , icon]) => (
              <li key={name}>
                <span className="glyph">
                  <Icon name={icon} />
                </span>
                <div>
                  <b>{name}</b>
                </div>
                <Dot tone="ok">On</Dot>
              </li>
            ))}
          </ul>
        </section>
        <section>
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
