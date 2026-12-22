import { useEffect, useState } from 'react'
import { Avatar, Bar, Empty, Failed, Pager, SearchBox, Skeleton, Title } from '../components/pieces'
import { Rows } from '../components/rows'
import { Badge } from '../components/ui/badge'
import { at, useApi } from '../lib/api'
import { go } from '../lib/route'
import { count, plural, rolesOf, shortDate, When } from '../lib/words'

export function Organizations({ query }) {
  const [text, setText] = useState(query.get('search') ?? '')
  const { data, error, reload } = useApi(`/organizations?${query}`)
  useEffect(() => {
    if (text === (query.get('search') ?? '')) return
    const timer = setTimeout(() => go('/organizations', text ? { search: text } : undefined), 250)
    return () => clearTimeout(timer)
  }, [text])
  return (
    <>
      <Bar trail={[['Manage'], ['Organizations', 'building']]} />
      <Title total={data?.total} lead="Groups of users, with their members and open invitations.">
        Organizations
      </Title>
      <div className="tools">
        <SearchBox
          label="Search organizations"
          placeholder="Search by name or slug"
          className="w-[230px]"
          value={text}
          onChange={setText}
        />
      </div>
      {error ? (
        <Failed error={error} retry={reload} />
      ) : !data ? (
        <Skeleton />
      ) : data.organizations.length === 0 ? (
        <Empty title={query.get('search') ? 'No organization matches' : 'No organizations yet'} />
      ) : (
        <>
          <div className="table-box">
            <table className="list">
              <thead>
                <tr>
                  <th>Organization</th>
                  <th>Members</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {data.organizations.map((o) => (
                  <tr
                    key={o.id}
                    onClick={(e) => !e.target.closest('a') && go(at('organizations', o.id))}
                  >
                    <td>
                      <a className="person" href={`#${at('organizations', o.id)}`}>
                        <Avatar user={o} />
                        <span>
                          <b>{o.name}</b>
                          <small>{o.slug}</small>
                        </span>
                      </a>
                    </td>
                    <td data-label="Members">{count(o.members)}</td>
                    <td data-label="Created">
                      <When value={o.createdAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            data={data}
            onPage={(page) => {
              const q = new URLSearchParams(query)
              q.set('page', page)
              go('/organizations', q)
            }}
          />
        </>
      )}
    </>
  )
}

export function Organization({ id, query }) {
  const { data, error, reload } = useApi(`${at('organizations', id)}?${query}`)
  const back = (
    <Bar
      trail={[
        ['Organizations', null, '/organizations'],
        [data?.organization.name ?? 'Organization', 'building'],
      ]}
    />
  )
  if (error)
    return (
      <>
        {back}
        <Failed error={error} retry={reload} />
      </>
    )
  if (!data) return <Skeleton rows={8} />
  const { organization } = data
  return (
    <>
      {back}
      <header className="who">
        <Avatar user={organization} size="large" />
        <div>
          <h1>{organization.name}</h1>
          <p>{organization.slug}</p>
          <p className="tags">
            <Badge>{plural(data.total, 'member')}</Badge>
            <Badge>Created {shortDate(organization.createdAt)}</Badge>
          </p>
        </div>
      </header>
      <h2>Members</h2>
      <div className="table-box">
        <table className="list">
          <thead>
            <tr>
              <th>Member</th>
              <th>Role</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.id} onClick={(e) => !e.target.closest('a') && go(at('users', m.id))}>
                <td>
                  <a className="person" href={`#${at('users', m.id)}`}>
                    <Avatar user={m} />
                    <span>
                      <b>{m.name || 'No name'}</b>
                      <small>{m.email}</small>
                    </span>
                  </a>
                </td>
                <td data-label="Role">
                  {rolesOf(m).map((r) => (
                    <Badge key={r}>{r}</Badge>
                  ))}
                </td>
                <td data-label="Joined">
                  <When value={m.createdAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager data={data} onPage={(page) => go(at('organizations', id), { page })} />
      {data.invitations.length > 0 && (
        <>
          <h2>Waiting for an answer</h2>
          <Rows
            rows={data.invitations}
            columns={[
              { name: 'email', label: 'Email' },
              { name: 'role', label: 'Role' },
              { name: 'expiresAt', label: 'Expires', type: 'date' },
            ]}
          />
        </>
      )}
    </>
  )
}
