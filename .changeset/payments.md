---
'temenos': minor
'@temenosjs/stripe': minor
'@temenosjs/razorpay': minor
---

New `Payments` contract and `payments` service: `checkout` (hosted payment page), `get` and `refund`, plus the events `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`. `@temenosjs/stripe` (Stripe Checkout) and `@temenosjs/razorpay` (Razorpay Payment Links) provide it and mount a signature-verified webhook route that emits the events once per delivery. `tmn add stripe|razorpay`.
