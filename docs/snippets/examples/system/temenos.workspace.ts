// #region workspace
// temenos.workspace.ts, at the root of the repository
import { defineWorkspace } from 'temenos/workspace'

export default defineWorkspace({
  name: 'library',
  broker: 'postgres',
  services: {
    gateway: { path: 'services/gateway', port: 3000 },
    catalog: { path: 'services/catalog', port: 3001 },
    members: { path: 'services/members', port: 3002 },
    loans: { path: 'services/loans', port: 3003 },
    notifications: { path: 'services/notifications', port: 3004 },
  },
})
// #endregion workspace
