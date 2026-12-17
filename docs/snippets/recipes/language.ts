import { ConflictException, createApp, routes, t } from 'temenos'

// #region language
// app.ts: one catalogue per language, keyed by error code; English is the code's own message
export const app = createApp({
  i18n: {
    default: 'en',
    locales: {
      hi: {
        NOT_FOUND: 'नहीं मिला',
        BOOK_UNAVAILABLE: '"{title}" अभी उपलब्ध नहीं है',
      },
      ml: { BOOK_UNAVAILABLE: '"{title}" ഇപ്പോൾ ലഭ്യമല്ല' },
    },
  },
}).use(
  // loans.service.ts: throw as usual, with the values the message needs
  routes('/loans').post(
    '/',
    ({ body }) => {
      throw new ConflictException(`"${body.title}" is not available now`, {
        code: 'BOOK_UNAVAILABLE',
        details: { title: body.title },
      })
    },
    { body: t.Object({ title: t.String() }) },
  ),
)
// #endregion language
