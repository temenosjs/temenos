---
'temenos': minor
---

`sms` now has `send()` and `queue()`. `queue()` sends from a background job (3 tries). Texts are checked
for an E.164 number and string variables. Outside production, with no SMS plugin, `sms.send` prints the
template with the number masked.
