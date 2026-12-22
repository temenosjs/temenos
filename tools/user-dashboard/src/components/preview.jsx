import { Icon } from './pieces'

const ROWS = [
  [96, 'ok', 58],
  [72, 'ok', 44],
  [110, 'warn', 58],
  [84, 'ok', 58],
  [66, 'ok', 72],
  [102, 'bad', 58],
  [78, 'ok', 44],
  [92, 'ok', 58],
  [70, 'ok', 72],
  [106, 'warn', 58],
  [80, 'ok', 44],
  [94, 'ok', 58],
  [74, 'ok', 58],
  [88, 'ok', 72],
]
const WORDS = { ok: 'Active', warn: 'Unverified', bad: 'Banned' }

/** Beside the form: the dashboard that waits behind it, without anyone's name. */
export const Preview = ({ title }) => (
  <div className="preview" aria-hidden="true">
    <div className="preview-window">
      <div className="preview-side">
        <p>
          <span className="mark">
            <Icon name="shield" />
          </span>
          <b>{title}</b>
        </p>
        <ul>
          {[
            ['overview', 'Overview'],
            ['users', 'User management'],
            ['lock', 'Authentication'],
            ['permissions', 'Permissions'],
            ['fields', 'User fields'],
          ].map(([icon, label]) => (
            <li key={icon} className={icon === 'users' ? 'here' : undefined}>
              <Icon name={icon} />
              {label}
            </li>
          ))}
        </ul>
      </div>
      <div className="preview-main">
        <h2>User management</h2>
        <ul>
          <li className="preview-head">
            <span>Name</span>
            <span>Status</span>
            <span>Role</span>
          </li>
          {ROWS.map(([width, tone, role], i) => (
            <li key={`${width}-${role}`}>
              <span>
                <span className={`avatar tone-${(i * 3) % 8}`}>
                  <Icon name="person" />
                </span>
                <span>
                  <i style={{ width }} />
                  <i style={{ width: width * 1.35 }} />
                </span>
              </span>
              <span>
                <span className={`dot ${tone}`}>{WORDS[tone]}</span>
              </span>
              <span>
                <i style={{ width: role }} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  </div>
)
