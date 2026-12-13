---
'@temenos/smtp': minor
'@temenos/twilio': minor
'temenos': minor
---

New `@temenos/smtp`: sends mail through any SMTP server with nodemailer (`SMTP_URL`), with `SmtpError` telling a refusal from a temporary failure. New `@temenos/twilio`: sends SMS through Twilio, from text templates with `{{variables}}` or Twilio Content templates. `tmn add smtp` and `tmn add twilio` set them up.
