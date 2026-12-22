import { useState } from 'react'
import { Avatar, Failed, Status, toast } from '../components/pieces'
import { actionOn, at, useApi } from '../lib/api'
import { go } from '../lib/route'
import { count, rolesOf } from '../lib/words'

// --- the board: a column for each role

export function Board({ session, query, turn, refresh }) {
  const only = query.get('is.role')
  const roles = session.roles.suggested.filter((r) => !only || r === only)
  const [from, setFrom] = useState(null)
  const move = async (to) => {
    if (!from || from.role === to) return
    const { user, role } = from
    setFrom(null)
    const before = rolesOf(user)
    const roles_ = [...new Set(before.map((r) => (r === role ? to : r)))]
    try {
      await actionOn(user.id)('role', { roles: roles_ })
      toast({
        title: `“${user.name || user.email}” is now ${to}`,
        detail: `The role was ${role}.`,
        actions: [
          {
            label: 'Undo',
            run: async () => {
              try {
                await actionOn(user.id)('role', { roles: before })
                toast('Changes undone')
              } catch (e) {
                toast(e.message, true)
              }
              refresh()
            },
          },
          { label: 'View profile', run: () => go(at('users', user.id)) },
        ],
      })
    } catch (e) {
      toast(e.message, true)
    }
    refresh()
  }
  return (
    <>
      <div className="board">
        {roles.map((role) => (
          <Lane
            key={role}
            role={role}
            query={query}
            turn={turn}
            can={session.can.role}
            from={from}
            setFrom={setFrom}
            move={move}
          />
        ))}
      </div>
      {session.can.role && (
        <p className="muted note">Drag someone to another column to change their role.</p>
      )}
    </>
  )
}

function Lane({ role, query, turn, can, from, setFrom, move }) {
  const ask = new URLSearchParams(query)
  ask.set('is.role', role)
  ask.set('turn', turn)
  ask.delete('page')
  const { data, error, reload } = useApi(`/users?${ask}`)
  const [over, setOver] = useState(false)
  const target = can && from && from.role !== role
  return (
    <section
      className={over && target ? 'lane over' : 'lane'}
      aria-label={role}
      onDragOver={(e) => {
        if (!target) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        move(role)
      }}
    >
      <h2>
        {role}
        <span>{data ? count(data.total) : ''}</span>
      </h2>
      {error && <Failed error={error} retry={reload} />}
      <ul>
        {(data?.users ?? []).map((u) => (
          <li
            key={u.id}
            draggable={can}
            className={from?.user.id === u.id ? 'held' : ''}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', u.email)
              setFrom({ user: u, role })
            }}
            onDragEnd={() => setFrom(null)}
          >
            <a draggable={false} href={`#${at('users', u.id)}`}>
              <Avatar user={u} size="small" />
              <span>
                <b>{u.name || 'No name'}</b>
                <small>{u.email}</small>
              </span>
            </a>
            <Status user={u} />
          </li>
        ))}
      </ul>
      {data?.total === 0 && <p className="muted">Nobody</p>}
      {data && data.total > data.users.length && (
        <a className="more" href={`#/users?is.role=${encodeURIComponent(role)}`}>
          See all {count(data.total)}
        </a>
      )}
    </section>
  )
}
