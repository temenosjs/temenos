import { useState } from 'react'
import { Avatar, Bar, Empty, Failed, Skeleton } from '../components/pieces'
import { MethodMark } from '../components/provider'
import { at, useApi } from '../lib/api'
import { count, plural, When } from '../lib/words'

function SignUpChart({ days }) {
  const [over, setOver] = useState(null)
  const top = Math.max(1, ...days.map((d) => d.count))
  // a round number for the one gridline
  const step = 10 ** Math.floor(Math.log10(top))
  const mark = Math.max(1, Math.floor(top / step) * step)
  const name = (day) =>
    new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const shown = over === null ? null : days[over]
  return (
    <figure className="chart" onMouseLeave={() => setOver(null)}>
      <div className="plot">
        <div className="gridline" style={{ bottom: `${(mark / top) * 100}%` }}>
          <span>{count(mark)}</span>
        </div>
        <ol>
          {days.map((d, i) => (
            <li key={d.day} className={over === i ? 'over' : ''} onMouseEnter={() => setOver(i)}>
              <i style={{ height: d.count ? `max(3px, ${(d.count / top) * 100}%)` : '0' }} />
              <span className="sr">
                {name(d.day)}: {plural(d.count, 'sign-up')}
              </span>
            </li>
          ))}
        </ol>
        {shown && (
          <div
            className="tip"
            style={{
              left: `clamp(56px, ${((over + 0.5) / days.length) * 100}%, calc(100% - 56px))`,
            }}
          >
            <b>{plural(shown.count, 'sign-up')}</b>
            <span>{name(shown.day)}</span>
          </div>
        )}
      </div>
      <figcaption>
        <span>{name(days[0].day)}</span>
        <span>{name(days[14].day)}</span>
        <span>Today</span>
      </figcaption>
    </figure>
  )
}

export function Overview() {
  const { data, error, reload } = useApi(`/overview?offset=${new Date().getTimezoneOffset()}`)
  const latest = useApi('/users?sort=createdAt&direction=desc')
  if (error) return <Failed error={error} retry={reload} />
  if (!data) return <Skeleton rows={8} />
  const change = data.newUsers - data.newUsersBefore
  const facts = [
    data.activeSessions !== null && ['Active sessions', count(data.activeSessions)],
    ['Verified email', data.total ? `${Math.round((data.verified / data.total) * 100)}%` : '0%'],
    data.organizations !== null && ['Organizations', count(data.organizations), '/organizations'],
    data.banned !== null && ['Banned', count(data.banned), '/users?is.banned=true'],
  ].filter(Boolean)
  const most = Math.max(1, ...data.methods.map((m) => m.count))
  return (
    <>
      <Bar trail={[['General'], ['Overview', 'overview']]} />
      <section className="growth">
        <div className="headline">
          <h1>
            <b>{count(data.total)}</b> {data.total === 1 ? 'user' : 'users'}
          </h1>
          <p>
            {data.newUsers === 0 ? 'Nobody signed up' : `${count(data.newUsers)} signed up`} in the
            last 30 days
            {data.newUsersBefore > 0 || change < 0 ? (
              <>
                ,{' '}
                {change === 0 ? (
                  'the same as'
                ) : (
                  <>
                    <strong>
                      {count(Math.abs(change))} {change > 0 ? 'more' : 'fewer'}
                    </strong>{' '}
                    than
                  </>
                )}{' '}
                in the 30 before
              </>
            ) : (
              ''
            )}
            .
          </p>
          <dl>
            {facts.map(([label, value, href]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{href ? <a href={`#${href}`}>{value}</a> : value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <SignUpChart days={data.signUps} />
      </section>
      <div className="split">
        <section>
          <header className="bar">
            <h2>Newest users</h2>
            <a href="#/users">See all</a>
          </header>
          {latest.error ? (
            <Failed error={latest.error} />
          ) : !latest.data ? (
            <Skeleton rows={5} />
          ) : latest.data.users.length === 0 ? (
            <Empty title="No users yet">People appear here as they sign up.</Empty>
          ) : (
            <ul className="people">
              {latest.data.users.slice(0, 6).map((u) => (
                <li key={u.id}>
                  <a href={`#${at('users', u.id)}`}>
                    <Avatar user={u} />
                    <span>
                      <b>{u.name || u.email}</b>
                      <small>{u.email}</small>
                    </span>
                    <When value={u.createdAt} />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <header className="bar">
            <h2>How people sign in</h2>
          </header>
          {data.methods.length === 0 ? (
            <Empty title="No passwords or social sign-in">
              This app signs people in another way, such as a link by mail or a passkey.
            </Empty>
          ) : (
            <>
              <ul className="methods">
                {data.methods.map((m) => (
                  <li key={m.id}>
                    <span>
                      <MethodMark id={m.id} name={m.name} />
                      {m.name}
                    </span>
                    <b>{count(m.count)}</b>
                    <i>
                      <i style={{ width: `${(m.count / most) * 100}%` }} />
                    </i>
                  </li>
                ))}
              </ul>
              <p className="muted note">Accounts by method. One person may use several.</p>
            </>
          )}
        </section>
      </div>
    </>
  )
}
