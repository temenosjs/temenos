import { useState } from 'react'
import { Copy, Icon } from '../components/pieces'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { call, PREFIX } from '../lib/api'

const PEOPLE = Array.from({ length: 63 }, (_, i) => i)

/** The picture beside the sign-in form: a crowd, and the one person you came to look after. */
const Crowd = () => (
  <div className="crowd" aria-hidden="true">
    <div>
      {PEOPLE.map((i) => (
        <svg
          key={i}
          aria-hidden="true"
          viewBox="0 0 64 64"
          className={`tone-${(i * 5 + (i >> 3)) % 8}${i === 31 ? ' chosen' : ''}`}
        >
          <circle cx="32" cy="32" r="32" className="ground" />
          <path
            className="person-shape"
            d="M32 14a11.500 11.500 0 1 1 0 23 11.500 11.500 0 0 1 0-23M10.600 55.800C13 46.500 21.500 42 32 42s19 4.500 21.400 13.800A32 32 0 0 1 32 64a32 32 0 0 1-21.400-8.200Z"
          />
          <path
            className="shade"
            d="M32 14a11.500 11.500 0 0 1 0 23ZM32 42c10.500 0 19 4.500 21.400 13.800A32 32 0 0 1 32 64Z"
          />
        </svg>
      ))}
    </div>
  </div>
)

export function Gate({ session, refresh }) {
  const { signIn, authPrefix, state } = session
  const [step, setStep] = useState('start')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const auth = (path, body = {}) => call(`${authPrefix}${path}`, { method: 'POST', body })
  const run = (work) => async (event) => {
    event?.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(e.message)
    }
    setBusy(false)
  }
  const withPassword = run(async () => {
    const byName = signIn.username && !email.includes('@')
    const answer = byName
      ? await auth('/sign-in/username', { username: email, password })
      : await auth('/sign-in/email', { email, password })
    if (answer?.twoFactorRedirect) return setStep('totp')
    await refresh()
  })
  const social = (provider) =>
    run(async () => {
      const answer = await auth('/sign-in/social', {
        provider,
        callbackURL: PREFIX,
        errorCallbackURL: PREFIX,
      })
      if (answer?.url) location.href = answer.url
      else await refresh()
    })
  const sendCode = run(async () => {
    await auth('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    setStep('otp')
  })
  const sendLink = run(async () => {
    await auth('/sign-in/magic-link', { email, callbackURL: PREFIX })
    setStep('sent')
  })
  const verify = run(async () => {
    if (step === 'otp') await auth('/sign-in/email-otp', { email, otp: code })
    else if (step === 'backup') await auth('/two-factor/verify-backup-code', { code })
    else await auth('/two-factor/verify-totp', { code })
    await refresh()
  })
  const signOut = run(async () => {
    await auth('/sign-out')
    await refresh()
  })
  const frame = (title, body) => (
    <main className="gate">
      <div className="gate-card">
        <span className="mark">
          <Icon name="shield" />
        </span>
        <p className="muted">{session.title}</p>
        <h1>{title}</h1>
        {body}
        {error && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
      </div>
      <Crowd />
    </main>
  )

  if (state === 'impersonating')
    return frame(
      `You are signed in as ${session.me.name || session.me.email}`,
      <>
        <p>The app now sees you as this user. Go back to your own account when you are done.</p>
        <Button asChild variant="default" size="lg">
          <a href={session.appUrl}>Open the app</a>
        </Button>
        <Button
          size="lg"
          disabled={busy}
          onClick={run(async () => {
            await auth('/admin/stop-impersonating')
            await refresh()
          })}
        >
          Back to my account
        </Button>
      </>,
    )
  if (state === 'denied')
    return frame(
      'This account has no access',
      <>
        <p>
          {session.me.email} is signed in, but may not manage users. Ask an administrator for
          access.
        </p>
        {session.development && (
          <div className="hint">
            <p>Building this app? Make yourself an administrator:</p>
            <Copy text={`bunx tmn better-auth admin ${session.me.email}`} label="command" />
          </div>
        )}
        <Button size="lg" variant="default" disabled={busy} onClick={refresh}>
          Check again
        </Button>
        <Button size="lg" disabled={busy} onClick={signOut}>
          Use another account
        </Button>
      </>,
    )

  if (step === 'sent')
    return frame(
      'Check your mail',
      <>
        <p>We sent a sign-in link to {email}. It opens this page.</p>
        <Button size="lg" onClick={() => setStep('start')}>
          Use another way
        </Button>
      </>,
    )
  if (step !== 'start') {
    const words = {
      totp: 'Enter the code from your authenticator app.',
      backup: 'Enter one of the backup codes you saved.',
      otp: `Enter the code we sent to ${email}.`,
    }
    return frame(
      'One more step',
      <>
        <form onSubmit={verify}>
          <p>{words[step]}</p>
          <label>
            Code
            <Input
              id="code"
              className="code h-[42px]"
              required
              autoComplete="one-time-code"
              inputMode={step === 'backup' ? 'text' : 'numeric'}
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              ref={(el) => el && !code && el.focus()}
            />
          </label>
          <Button size="lg" type="submit" variant="default" disabled={busy}>
            Continue
          </Button>
        </form>
        {step === 'totp' && (
          <Button size="lg" variant="ghost" onClick={() => setStep('backup')}>
            Use a backup code
          </Button>
        )}
        <Button
          size="lg"
          variant="ghost"
          onClick={() => {
            setStep('start')
            setCode('')
          }}
        >
          Start again
        </Button>
      </>,
    )
  }
  const mail = signIn.emailOtp || signIn.magicLink
  const none = !signIn.password && !mail && signIn.social.length === 0
  const params = new URLSearchParams(location.search)
  return frame(
    'Sign in to manage users',
    <>
      {params.get('error') && (
        <p className="problem" role="alert">
          Sign-in did not finish: {params.get('error').replaceAll('_', ' ')}
        </p>
      )}
      {(signIn.password || mail) && (
        <form onSubmit={signIn.password ? withPassword : signIn.emailOtp ? sendCode : sendLink}>
          <label>
            {signIn.username ? 'Email or username' : 'Email'}
            <Input
              className="h-[42px] text-base"
              id="email"
              type={signIn.username ? 'text' : 'email'}
              required
              autoComplete="username"
              autoCapitalize="none"
              value={email}
              onChange={(e) => setEmail(e.target.value.trim())}
            />
          </label>
          {signIn.password && (
            <label>
              Password
              <Input
                className="h-[42px] text-base"
                id="password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          <Button size="lg" type="submit" variant="default" disabled={busy}>
            {signIn.password ? 'Sign in' : signIn.emailOtp ? 'Email me a code' : 'Email me a link'}
          </Button>
          {signIn.password && mail && (
            <Button
              size="lg"
              disabled={busy || !email}
              onClick={signIn.emailOtp ? sendCode : sendLink}
            >
              {signIn.emailOtp ? 'Email me a code instead' : 'Email me a link instead'}
            </Button>
          )}
        </form>
      )}
      {signIn.social.length > 0 && (
        <div className="social">
          {signIn.social.map((p) => (
            <Button size="lg" key={p.id} type="button" disabled={busy} onClick={social(p.id)}>
              Continue with {p.name}
            </Button>
          ))}
        </div>
      )}
      {(none || signIn.passkey) && (
        <p className="muted">
          {none
            ? 'Sign in to the app first, then open this page again.'
            : 'Using a passkey? Sign in to the app first, then open this page again.'}
        </p>
      )}
      {session.development && signIn.password && (
        <div className="hint">
          <p>No administrator yet? Make one:</p>
          <Copy text="bunx tmn better-auth admin you@example.com --create" label="command" />
        </div>
      )}
    </>,
  )
}
