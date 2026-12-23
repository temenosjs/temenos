# @temenosjs/paystack

## 1.1.0

### Minor Changes

- 11c46f8: Five more payment providers (ADR-170): `@temenosjs/paypal`, `@temenosjs/paddle` (payments and subscriptions, with sales tax and VAT handled by Paddle), `@temenosjs/mollie`, `@temenosjs/cashfree` and `@temenosjs/paystack`. Add one with `tmn add paypal`; the code that takes payments stays the same. `verifyWebhook` knows `'paypal'`, `'paddle'`, `'paystack'` and `'cashfree'`, and `payments.checkout()` takes a `customerPhone`, which Cashfree needs and Razorpay fills in.

### Patch Changes

- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0
