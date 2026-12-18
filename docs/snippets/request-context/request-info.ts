import { createApp, currentRequest, currentUser, runWithContext } from 'temenos'

// #region audit
/** One line of an audit log: who did what, from which request and address. */
export function auditEntry(action: string) {
  const request = currentRequest()
  return {
    action,
    userId: currentUser()?.id ?? null,
    requestId: request?.id ?? null,
    ip: request?.ip ?? null,
  }
}
// #endregion audit

export const app = createApp()

// #region script
// scripts/close-overdue.ts: run with `bun scripts/close-overdue.ts`
export async function closeOverdue() {
  return runWithContext(app, { tenantId: 'acme' }, async () => {
    // db, transaction(), cache, mail and emit work here as they do in a job
    return auditEntry('loans.close-overdue')
  })
}
// #endregion script
