---
'temenos': minor
'@temenosjs/razorpay': minor
'@temenosjs/paypal': minor
'@temenosjs/paddle': minor
'@temenosjs/mollie': minor
'@temenosjs/cashfree': minor
'@temenosjs/paystack': minor
---

Five more payment providers (ADR-170): `@temenosjs/paypal`, `@temenosjs/paddle` (payments and subscriptions, with sales tax and VAT handled by Paddle), `@temenosjs/mollie`, `@temenosjs/cashfree` and `@temenosjs/paystack`. Add one with `tmn add paypal`; the code that takes payments stays the same. `verifyWebhook` knows `'paypal'`, `'paddle'`, `'paystack'` and `'cashfree'`, and `payments.checkout()` takes a `customerPhone`, which Cashfree needs and Razorpay fills in.
