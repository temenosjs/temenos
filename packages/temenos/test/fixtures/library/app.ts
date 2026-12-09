import { createApp } from '../../../src'
import { loanRoutes } from './loans'
import { memberRoutes } from './members'
import { smsOutbox } from './sms-outbox'

export const buildApp = () =>
  createApp({ timezone: 'Asia/Kolkata', docs: { title: 'Library API' } })
    .use(smsOutbox())
    .use(memberRoutes)
    .use(loanRoutes)

export type LibraryApp = ReturnType<typeof buildApp>
