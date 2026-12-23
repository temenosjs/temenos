---
'temenos': minor
'@temenosjs/sendgrid': minor
'@temenosjs/ses': minor
'@temenosjs/postmark': minor
'@temenosjs/mailgun': minor
'@temenosjs/brevo': minor
---

Five more email providers (ADR-169): `@temenosjs/sendgrid` (Twilio SendGrid), `@temenosjs/ses` (Amazon SES), `@temenosjs/postmark`, `@temenosjs/mailgun` and `@temenosjs/brevo`. Add one with `tmn add sendgrid`, or start with `tmn new my-app --mail sendgrid`; the code that sends mail stays the same. A new app made with `--mail smtp` now passes its own test before `.env` is filled in.
