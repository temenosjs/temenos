# @temenosjs/twilio

Sends Temenos SMS through [Twilio](https://www.twilio.com)'s Messages API (no SDK). It implements the `Sms`
contract.

## Install

```bash
tmn add twilio
```

```ts
import { twilio } from '@temenosjs/twilio'

export const app = createApp()
  .use(twilio({ from: '+15005550006', templates: { 'due-reminder': 'Return {{title}} by Friday.' } }))
  .use(loanModule)
```

Set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`. A template is a text with `{{variables}}` or
`{ contentSid: 'HX…' }`. Failures throw `TwilioError` (`code` is Twilio's, `retryable` is true for 429 and
5xx). See the [SMS guide](https://temenosjs.github.io/temenos/guides/sms).
