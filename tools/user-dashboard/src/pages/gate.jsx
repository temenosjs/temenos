import { EyeIcon, EyeOffIcon, FingerprintIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CodeInput } from '../components/code-input'
import { Avatar, Copy, ICONS, Icon } from '../components/pieces'
import { Preview } from '../components/preview'
import { ProviderMark } from '../components/provider'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import { Input } from '../components/ui/input'
import { call, PREFIX } from '../lib/api'
import { landing, leaving } from '../lib/landing'
import { canUsePasskeys, signInWithPasskey } from '../lib/passkey'
import { useStored } from '../lib/stored'
import { useTheme } from '../lib/theme'

Object.assign(ICONS, { show: EyeIcon, hide: EyeOffIcon, passkey: FingerprintIcon })

/** The reasons a provider or a link sends back, in words. Others are shown as they are. */
const REASONS = {
  access_denied: 'You closed the sign-in, or it was refused.',
  account_not_linked:
    'This account is not linked to a user here. Sign in the way you did before, then link it in the app.',
  signup_disabled: 'There is no user with this account, and new ones cannot be made here.',
  EXPIRED_TOKEN: 'This link has expired. Ask for a new one.',
  INVALID_TOKEN: 'This link was used before, or has expired. Ask for a new one.',
  banned: 'This user is banned.',
}
const reason = (error) =>
  error && (REASONS[error] ?? `Sign-in did not finish: ${error.replaceAll('_', ' ')}`)

const useWait = () => {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (left === 0) return
    const timer = setTimeout(() => setLeft(left - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])
  return [left, () => setLeft(30)]
}

const isDesktop = () => matchMedia('(min-width: 960px) and (pointer: fine)').matches

/** One step: its title takes the focus, so a screen reader says where this is, unless a field does. */
function Step({ title, lead, icon, onBack, error, children }) {
  const card = useRef(null)
  useEffect(() => {
    if (card.current.contains(document.activeElement)) return
    const field = card.current.querySelector('input')
    const target = field ? isDesktop() && field : card.current.querySelector('h1')
    if (target) target.focus()
  }, [])
  return (
    <div className="gate-card" ref={card}>
      {onBack && (
        <Button variant="ghost" className="-ml-2.5 justify-self-start" onClick={onBack}>
          <Icon name="left" />
          Back
        </Button>
      )}
      {icon && (
        <span className="glyph">
          <Icon name={icon} />
        </span>
      )}
      <header>
        <h1 tabIndex={-1}>{title}</h1>
        {lead && <p>{lead}</p>}
      </header>
      {error && (
        <p className="gate-problem" role="alert">
          <Icon name="alert" />
          <span>{error}</span>
        </p>
      )}
      {children}
    </div>
  )
}

const Submit = ({ busy, children, ...props }) => (
  <Button size="lg" type="submit" variant="default" disabled={busy} {...props}>
    {busy && <span className="busy" aria-hidden="true" />}
    {children}
  </Button>
)

const EmailField = ({ username, value, onChange }) => (
  <label>
    {username ? 'Email or username' : 'Email'}
    <Input
      className="h-10 text-[15px]"
      id="email"
      type={username ? 'text' : 'email'}
      required
      autoComplete={username ? 'username' : 'email'}
      autoCapitalize="none"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value.trim())}
    />
  </label>
)

function Password({ label, value, onChange, action, help, ...props }) {
  const [shown, setShown] = useState(false)
  const [caps, setCaps] = useState(false)
  const watch = (e) => setCaps(e.getModifierState?.('CapsLock') === true)
  return (
    <div className="gate-password">
      <label htmlFor="password">{label}</label>
      {action}
      <span>
        <Input
          className="h-10 pr-10 text-[15px]"
          id="password"
          type={shown ? 'text' : 'password'}
          required
          aria-describedby={caps || help ? 'password-help' : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={watch}
          onKeyUp={watch}
          onBlur={() => setCaps(false)}
          {...props}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={shown ? 'Hide the password' : 'Show the password'}
          title={shown ? 'Hide the password' : 'Show the password'}
          onClick={() => setShown(!shown)}
        >
          <Icon name={shown ? 'hide' : 'show'} />
        </Button>
      </span>
      {(caps || help) && <small id="password-help">{caps ? 'Caps Lock is on' : help}</small>}
    </div>
  )
}

const Person = ({ me }) => (
  <div className="gate-person">
    <Avatar user={me} />
    <span>
      <b>{me.name || 'No name'}</b>
      <small>{me.email}</small>
    </span>
  </div>
)

export function Gate({ session, refresh, resetting, onReset }) {
  const [theme, switchTheme] = useTheme()
  const Screen = resetting
    ? NewPassword
    : session.state === 'impersonating'
      ? Impersonating
      : session.state === 'denied'
        ? Denied
        : SignIn
  return (
    <div className="gate">
      <main>
        <header>
          <span className="mark">
            <Icon name="shield" />
          </span>
          <b>{session.title}</b>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Use the ${theme} theme`}
            title={`Use the ${theme} theme`}
            onClick={switchTheme}
          >
            <Icon name={theme === 'dark' ? 'moon' : 'sun'} />
          </Button>
        </header>
        <Screen session={session} refresh={refresh} onReset={onReset} />
      </main>
      <Preview title={session.title} />
    </div>
  )
}

/** Runs one request at a time and keeps its error. */
function useWork(first = null) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(first)
  const run = async (work) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(e.message)
    }
    setBusy(false)
  }
  return { busy, error, setError, run }
}

function Impersonating({ session, refresh }) {
  const { busy, error, run } = useWork()
  return (
    <Step
      title="Signed in as another user"
      lead="The app sees you as this user. Go back to your own account when you are done."
      error={error}
    >
      <Person me={session.me} />
      <Submit
        type="button"
        busy={busy}
        onClick={() =>
          run(async () => {
            await call(`${session.authPrefix}/admin/stop-impersonating`, {
              method: 'POST',
              body: {},
            })
            await refresh()
          })
        }
      >
        Back to my account
      </Submit>
      <Button asChild size="lg">
        <a href={session.appUrl}>
          <Icon name="external" />
          Open the app as this user
        </a>
      </Button>
    </Step>
  )
}

function Denied({ session, refresh }) {
  const { busy, error, setError, run } = useWork()
  const check = async () => {
    await refresh()
    // still here: the page did not change, so say so
    setError('This account still has no access.')
  }
  return (
    <Step
      title="This account has no access"
      lead="You are signed in, but this account may not manage users. Ask an administrator for access."
      error={error}
    >
      <Person me={session.me} />
      <Submit
        type="button"
        busy={busy}
        onClick={() =>
          run(async () => {
            await call(`${session.authPrefix}/sign-out`, { method: 'POST', body: {} })
            await refresh()
          })
        }
      >
        Use another account
      </Submit>
      <Button size="lg" disabled={busy} onClick={() => run(check)}>
        Check again
      </Button>
      {session.development && (
        <div className="hint">
          <p>Building this app? Make yourself an administrator:</p>
          <Copy text={`bunx temenos better-auth admin ${session.me.email}`} label="command" />
        </div>
      )}
    </Step>
  )
}

/** Where the link of a password mail ends. */
function NewPassword({ session, refresh, onReset }) {
  const { signIn, authPrefix } = session
  const { busy, error, run } = useWork()
  const [password, setPassword] = useState('')
  const [done, setDone] = useState(false)
  const leave = async () => {
    await refresh()
    onReset()
  }
  if (!landing.token)
    return (
      <Step
        key="used"
        icon="link"
        title="This link no longer works"
        lead="It was used before, or it has expired. Ask for a new one and open it soon."
      >
        <Submit type="button" onClick={leave}>
          Go to sign-in
        </Submit>
      </Step>
    )
  if (done)
    return (
      <Step
        key="done"
        icon="check"
        title="Your password is changed"
        lead="Use the new one from now on."
      >
        <Submit type="button" onClick={leave}>
          Sign in to manage users
        </Submit>
        <Button asChild size="lg">
          <a href={session.appUrl}>
            <Icon name="external" />
            Open the app
          </a>
        </Button>
      </Step>
    )
  return (
    <Step
      key="form"
      icon="key"
      title="Choose a new password"
      lead={`For your account at ${session.title}.`}
      error={error}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            await call(`${authPrefix}/reset-password`, {
              method: 'POST',
              body: { newPassword: password, token: landing.token },
            })
            setDone(true)
          })
        }}
      >
        <Password
          label="New password"
          autoComplete="new-password"
          minLength={signIn.minPasswordLength}
          help={`At least ${signIn.minPasswordLength} characters`}
          value={password}
          onChange={setPassword}
        />
        <Submit busy={busy}>Change password</Submit>
      </form>
    </Step>
  )
}

function SignIn({ session, refresh }) {
  const { signIn, authPrefix } = session
  const [step, setStep] = useState('start')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [trust, setTrust] = useState(false)
  const [second, setSecond] = useState([])
  const [last, setLast] = useStored('temenos-users-last-sign-in', null)
  const [wait, startWait] = useWait()
  const { busy, error, setError, run } = useWork(reason(landing.error))
  useEffect(() => {
    // said once
    landing.error = null
  }, [])
  const auth = (path, body = {}) => call(`${authPrefix}${path}`, { method: 'POST', body })

  const show = (next) => {
    setCode('')
    setError(null)
    setStep(next)
  }
  const enter = async (method) => {
    setLast(method)
    await refresh()
  }
  const submit = (work) => (event) => {
    event.preventDefault()
    run(work)
  }

  const withPassword = async () => {
    const byName = signIn.username && !email.includes('@')
    let answer
    try {
      answer = byName
        ? await auth('/sign-in/username', { username: email, password })
        : await auth('/sign-in/email', { email, password })
    } catch (e) {
      if (e.code === 'EMAIL_NOT_VERIFIED' && !byName && signIn.verificationMail)
        return show('unverified')
      throw e
    }
    if (!answer?.twoFactorRedirect) return enter('password')
    const ways = answer.twoFactorMethods ?? ['totp']
    setSecond(ways)
    setLast('password')
    if (ways.includes('totp') || !ways.includes('otp')) return show('app-code')
    await sendSecond()
  }
  const sendSecond = async () => {
    await auth('/two-factor/send-otp')
    startWait()
    show('second-mail')
  }
  const sendMail = async () => {
    if (signIn.emailOtp) await auth('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    else {
      leaving()
      await auth('/sign-in/magic-link', {
        email,
        callbackURL: PREFIX,
        errorCallbackURL: PREFIX,
      })
    }
    startWait()
    show(signIn.emailOtp ? 'mail-code' : 'link-sent')
  }
  const sendReset = async () => {
    await auth('/request-password-reset', { email, redirectTo: `${PREFIX}?reset` })
    startWait()
    show('reset-sent')
  }
  const sendVerification = async () => {
    await auth('/send-verification-email', { email, callbackURL: PREFIX })
    startWait()
  }
  const social = async (provider) => {
    leaving()
    const answer = await auth('/sign-in/social', {
      provider,
      callbackURL: PREFIX,
      errorCallbackURL: PREFIX,
    })
    if (!answer?.url) return enter(provider)
    setLast(provider)
    location.href = answer.url
    // stays busy until the browser has left
    await new Promise((resolve) => setTimeout(resolve, 8000))
  }
  const verify = async (typed) => {
    const device = { trustDevice: trust }
    try {
      if (step === 'mail-code') {
        await auth('/sign-in/email-otp', { email, otp: typed })
        return await enter('mail')
      }
      if (step === 'backup')
        await auth('/two-factor/verify-backup-code', { code: typed, ...device })
      else if (step === 'second-mail')
        await auth('/two-factor/verify-otp', { code: typed, ...device })
      else await auth('/two-factor/verify-totp', { code: typed, ...device })
    } catch (e) {
      if (step !== 'backup') setCode('')
      throw e
    }
    await enter('password')
  }

  const again = (send, label) => (
    <Button size="lg" disabled={busy || wait > 0} onClick={() => run(send)}>
      {wait > 0 ? `${label} in ${wait} s` : label}
    </Button>
  )
  const back = () => show('start')

  if (step === 'link-sent')
    return (
      <Step
        key={step}
        icon="mail"
        title="Check your mail"
        lead={
          <>
            We sent a sign-in link to <b>{email}</b>. Open it in this browser.
          </>
        }
        error={error}
        onBack={back}
      >
        {again(sendMail, 'Send it again')}
      </Step>
    )
  if (step === 'reset-sent')
    return (
      <Step
        key={step}
        icon="mail"
        title="Check your mail"
        lead={
          <>
            If <b>{email}</b> has an account, a link to choose a new password is on its way.
          </>
        }
        error={error}
        onBack={back}
      >
        {again(sendReset, 'Send it again')}
      </Step>
    )
  if (step === 'unverified')
    return (
      <Step
        key={step}
        icon="mail"
        title="Verify your address first"
        lead={
          <>
            <b>{email}</b> is not verified yet. Open the link in the mail you got, then sign in.
          </>
        }
        error={error}
        onBack={back}
      >
        {again(sendVerification, 'Send a new mail')}
      </Step>
    )
  if (step === 'forgot' || step === 'mail') {
    const forgot = step === 'forgot'
    return (
      <Step
        key={step}
        icon={forgot ? 'key' : 'mail'}
        title={forgot ? 'Forgot your password?' : 'Sign in by mail'}
        lead={
          forgot
            ? 'We mail you a link to choose a new one.'
            : `We mail you a ${signIn.emailOtp ? 'code' : 'link'} to sign in with.`
        }
        error={error}
        onBack={back}
      >
        <form onSubmit={submit(forgot ? sendReset : sendMail)}>
          <EmailField value={email} onChange={setEmail} />
          <Submit busy={busy}>
            {forgot ? 'Send the link' : signIn.emailOtp ? 'Send the code' : 'Send the link'}
          </Submit>
        </form>
      </Step>
    )
  }
  if (step !== 'start') {
    const byMail = step === 'mail-code' || step === 'second-mail'
    const digits = {
      'mail-code': signIn.digits.mail,
      'second-mail': signIn.digits.secondMail,
      'app-code': signIn.digits.app,
    }[step]
    return (
      <Step
        key={step}
        icon={step === 'backup' ? 'key' : byMail ? 'mail' : 'phone'}
        title={
          { 'app-code': 'Enter your code', backup: 'Use a backup code' }[step] ?? 'Check your mail'
        }
        lead={
          step === 'mail-code' ? (
            <>
              We sent a code to <b>{email}</b>.
            </>
          ) : (
            {
              'second-mail': 'We sent a code to the address of your account.',
              'app-code': 'Open your authenticator app and type the code it shows.',
              backup: 'Type one of the codes you saved. Each one works once.',
            }[step]
          )
        }
        error={error}
        onBack={back}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            run(() => verify(code))
          }}
        >
          {digits ? (
            <CodeInput
              digits={digits}
              value={code}
              disabled={busy}
              invalid={Boolean(error)}
              onChange={setCode}
              onDone={(typed) => run(() => verify(typed))}
            />
          ) : (
            <label>
              Backup code
              <Input
                id="code"
                className="mono h-10 text-[15px]"
                required
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value.trim())}
              />
            </label>
          )}
          {step !== 'mail-code' && (
            <label className="tick" htmlFor="trust">
              <Checkbox
                id="trust"
                checked={trust}
                onCheckedChange={(on) => setTrust(on === true)}
              />
              Skip this step on this device for{' '}
              {signIn.trustDays === 1 ? 'a day' : `${signIn.trustDays} days`}
            </label>
          )}
          <Submit busy={busy} disabled={busy || (digits ? code.length < digits : !code)}>
            Continue
          </Submit>
        </form>
        {byMail && again(step === 'mail-code' ? sendMail : sendSecond, 'Send a new code')}
        {step !== 'mail-code' && (
          <p className="gate-other">
            {step !== 'app-code' && second.includes('totp') && (
              <Button variant="link" className="h-auto p-0" onClick={() => show('app-code')}>
                Use your authenticator app
              </Button>
            )}
            {step !== 'second-mail' && second.includes('otp') && (
              <Button
                variant="link"
                className="h-auto p-0"
                disabled={busy}
                onClick={() => run(sendSecond)}
              >
                Get a code by mail
              </Button>
            )}
            {step !== 'backup' && (
              <Button variant="link" className="h-auto p-0" onClick={() => show('backup')}>
                Use a backup code
              </Button>
            )}
          </p>
        )}
      </Step>
    )
  }

  const mail = signIn.emailOtp || signIn.magicLink
  const passkey = signIn.passkey && canUsePasskeys()
  const form = signIn.password || mail
  const used = (method) => last === method && <span className="last">Last used</span>
  const others = [
    passkey && {
      id: 'passkey',
      name: 'Passkey',
      mark: <Icon name="passkey" />,
      run: async () => {
        await signInWithPasskey(authPrefix)
        await enter('passkey')
      },
    },
    signIn.password &&
      mail && {
        id: 'mail',
        name: signIn.emailOtp ? 'Code by mail' : 'Link by mail',
        mark: <Icon name="mail" />,
        open: () => {
          if (!email.includes('@')) setEmail('')
          show('mail')
        },
      },
    ...signIn.social.map(({ id, name }) => ({
      id,
      name,
      mark: <ProviderMark id={id} name={name} />,
      run: () => social(id),
    })),
  ].filter(Boolean)
  return (
    <Step key="start" title="Sign in" lead={`Manage the users of ${session.title}.`} error={error}>
      {form && (
        <form onSubmit={submit(signIn.password ? withPassword : sendMail)}>
          <EmailField username={signIn.username} value={email} onChange={setEmail} />
          {signIn.password && (
            <Password
              label="Password"
              autoComplete="current-password"
              value={password}
              onChange={setPassword}
              action={
                signIn.passwordReset && (
                  <Button
                    variant="link"
                    className="h-auto p-0 font-normal"
                    onClick={() => {
                      if (!email.includes('@')) setEmail('')
                      show('forgot')
                    }}
                  >
                    Forgot password?
                  </Button>
                )
              }
            />
          )}
          <Submit busy={busy}>
            {signIn.password ? 'Sign in' : signIn.emailOtp ? 'Email me a code' : 'Email me a link'}
          </Submit>
        </form>
      )}
      {form && others.length > 0 && <p className="gate-or">or</p>}
      {others.length > 0 && (
        <div className={others.length > 1 ? 'social pairs' : 'social'}>
          {others.map((way) => (
            <Button
              key={way.id}
              size="lg"
              disabled={busy}
              aria-label={`Continue with ${way.name}${last === way.id ? ', used last time' : ''}`}
              onClick={way.open ?? (() => run(way.run))}
            >
              {way.mark}
              {others.length > 1 ? way.name : `Continue with ${way.name}`}
              {used(way.id)}
            </Button>
          ))}
        </div>
      )}
      {!form && others.length === 0 && (
        <p>
          This app signs people in with a method this page does not have. Sign in to the app first,
          then open this page again.
        </p>
      )}
      {session.development && signIn.password && (
        <div className="hint">
          <p>No administrator yet? Make one:</p>
          <Copy text="bunx temenos better-auth admin you@example.com --create" label="command" />
        </div>
      )}
    </Step>
  )
}
