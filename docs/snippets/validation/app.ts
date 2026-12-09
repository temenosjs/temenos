import { createApp, t } from 'temenos'
import { Email } from 'temenos/schemas'

// #region route
export const app = createApp().post('/members', ({ body }) => body, {
  body: t.Object({
    name: t.String({ minLength: 3 }),
    email: Email(),
    password: t.String({ trim: false }), // keep spaces exactly as sent
  }),
})
// #endregion route
