---
"temenos": minor
---

The default security headers now cover Helmet's (ADR-151): `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Origin-Agent-Cluster: ?1`, `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none` and `X-XSS-Protection: 0`. `fetch()` from a `cors` origin is unaffected; files from `/_storage` send `Cross-Origin-Resource-Policy: cross-origin` so a frontend can show them. A route that serves images to another origin sets that header on its own `Response`, or the app overrides it in `security.headers`.
