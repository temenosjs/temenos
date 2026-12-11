---
'temenos': minor
---

New `mailTemplate(name, { props, subject, render })` (React Email components, or an HTML string) and a
`mail` with `send()` and `queue()`. `queue()` renders now and sends from a background job, retried 5
times with one idempotency key. Outside production, with no mail plugin, `mail.send` prints the mail
to the log. The `Mail` contract's message gains `from`, `replyTo` and `idempotencyKey`.
`@react-email/render` and `react` are optional peers.
