---
"@temenosjs/better-auth": minor
"@temenosjs/jobs-dashboard": patch
---

The user dashboard has new sign-in pages (ADR-165). They look like the rest of the dashboard and cover what your Better Auth config has: passkeys, a code or link by mail, two-factor by app, mail or backup code, a trusted device, and "Forgot password?" with its own page for a new one.

Fixed: the link in "Send password reset mail" ended on an error page unless the app built its own address from the token.

Both dashboards bring their own font (Inter), so they look the same on every computer, and the text of buttons, labels and rows sits in the middle.

The page Authentication shows how many people use each method and the settings for sign-up, passwords and sessions. A user's page shows when they were last seen.
