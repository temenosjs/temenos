// #region client
// services/loans/src/clients.ts: one client per service this service calls

// only the type: no code of the members service runs here
import type { App as MembersApp } from '@library/members'
import { service } from 'temenos/services'

export const members = service<MembersApp>('members')
// #endregion client
