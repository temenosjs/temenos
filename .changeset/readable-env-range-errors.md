---
"temenos": patch
---

An environment value outside a number range (for example `t.Numeric({ minimum: 0 })` given `-2`) is now reported in one line, `FINE_PER_DAY is invalid: Expected number to be greater or equal to 0 (got '-2')`, at startup and in `tmn env set`, instead of a raw validation JSON report.
