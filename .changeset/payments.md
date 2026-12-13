---
'temenos': minor
'@temenos/stripe': minor
'@temenos/razorpay': minor
---

New `Payments` contract and `payments` service: `checkout` (hosted payment page), `get` and `refund`, plus the events `PaymentSucceeded`, `PaymentFailed` and `PaymentRefunded`. `@temenos/stripe` (Stripe Checkout) and `@temenos/razorpay` (Razorpay Payment Links) provide it and mount a signature-verified webhook route that emits the events once per delivery. `tmn add stripe|razorpay`.
