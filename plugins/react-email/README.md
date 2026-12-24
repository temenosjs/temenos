# @temenosjs/react-email

Shows every mail your app sends in the browser while you write it, with [React Email](https://react.email). It is a tool for development and never becomes part of your app: the mails themselves are sent by `mail.send`.

## Install

```bash
bunx temenos add react-email
```

This adds `react-email`, `react` and `react-dom` to your app, because your templates use them, turns on JSX in `tsconfig.json`, and adds this package to `devDependencies` and to `tools` in `temenos.config.ts`.

## Usage

Write a template in a file that ends in `.mail.tsx`, anywhere under `src/`:

```tsx
// loan.mail.tsx: an email is a React component; mailTemplate adds the data it needs and its subject
const DueSoonEmail = ({ title, dueOn }: { title: string; dueOn: string }) => (
  <div>
    <h1>Your book is due soon</h1>
    <p>
      Please return <strong>{title}</strong> by {dueOn}.
    </p>
  </div>
)

export const DueSoon = mailTemplate('due-soon', {
  props: t.Object({ title: t.String(), dueOn: t.String() }),
  subject: (p) => `"${p.title}" is due on ${p.dueOn}`,
  render: (p) => <DueSoonEmail {...p} />,
})
```

Start the app with `tmn dev`. It prints a second address:

```text
[react-email] mail preview: http://127.0.0.1:4410/3fJx…/
```

Open it and choose the template. You see it as on a computer, on a phone, as plain text and as HTML, with its subject. Save the file and the page follows.

The preview needs values to show. It takes each property's first `examples` entry, then its `default`, then something of the right type. `t.String({ examples: ['Dune'] })` shows Dune.

You can also type other values beside the preview.

Send it like this:

```ts
export const reminderRoutes = routes('/reminders').post(
  '/',
  async ({ body }) => {
    // sends now; throws if the provider refuses
    await mail.send({
      to: body.email,
      template: DueSoon,
      props: { title: body.title, dueOn: body.dueOn },
    })
    // sends in the background: retried up to 5 times, and never sent twice if the provider supports it
    await mail.queue({
      to: body.email,
      template: DueSoon,
      props: { title: body.title, dueOn: body.dueOn },
    })
    return { ok: true }
  },
  { body: t.Object({ email: t.String(), title: t.String(), dueOn: t.String() }) },
)
```

### In the terminal

```bash
tmn mail                                  # every template and its file
tmn mail render due-soon                  # the HTML, with sample values
tmn mail render due-soon --text --props '{"title":"Dune","dueOn":"5 January"}'
```

## Options

Give them in `temenos.config.ts`:

```ts
// temenos.config.ts
defineProjectConfig({
  tools: [['@temenosjs/react-email', { port: 4500, files: ['emails/**/*.tsx'] }]],
})
```

| Option | Default | What it does |
|---|---|---|
| `port` | `4410` | The page's port |
| `files` | `src/**/*.mail.tsx` | Where the templates are |
| `preview` | `true` | `false` leaves the page out and keeps `tmn mail` |

## Environment variables

| Variable | What it is |
|---|---|
| `TMN_MAIL_PORT` | The page's port, for you alone |

## When it fails

| What you see | Why | Fix |
|---|---|---|
| A template is not in the list | It is not exported, or the file's name does not end in `.mail.tsx` | Export it, rename the file, or set `files` |
| The page shows a message about the values | They do not fit the template's `props` | Correct them beside the preview |
| JSX is an error in your editor | `"jsx": "react-jsx"` is missing in `tsconfig.json` | Run `bunx temenos add react-email` again |

The page listens on your own machine only and shows a mail in a frame that runs no script.

This tool does not send anything. To deliver mail, add [`@temenosjs/resend`](https://temenosjs.github.io/temenos/reference/plugins/resend) or [`@temenosjs/smtp`](https://temenosjs.github.io/temenos/reference/plugins/smtp).

See [Email](https://temenosjs.github.io/temenos/guides/mail#preview).
