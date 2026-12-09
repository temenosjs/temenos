---
'temenos': patch
---

The `role` route option now answers `403` before the request body is validated, so a user without the role never sees validation errors. Request logging and the validation hook are faster.
