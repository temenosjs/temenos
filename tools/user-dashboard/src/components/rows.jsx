import { at } from '../lib/api'
import { Value } from '../lib/words'

export function Rows({ columns: all, rows, names = {}, action }) {
  // the name stands there instead of the id
  const columns = all.map((c) => (names[c.name] ? { ...c, label: c.label.replace(/ ID$/, '') } : c))
  return (
    <div className="table-box">
      <table className="stack">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.name}>{c.label}</th>
            ))}
            {action && (
              <th>
                <span className="sr">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i}>
              {columns.map((c) => {
                const named = names[c.name]?.[r[c.name]]
                return (
                  <td key={c.name} data-label={c.label}>
                    {named ? (
                      c.name === 'organizationId' ? (
                        <a href={`#${at('organizations', r[c.name])}`}>{named}</a>
                      ) : (
                        named
                      )
                    ) : (
                      <Value value={r[c.name]} type={c.type} />
                    )}
                  </td>
                )
              })}
              {action && <td className="end">{action(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
