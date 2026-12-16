// #region workspace
// temenos.workspace.ts, at the root of the repository
import { defineWorkspace } from 'temenos/workspace'

export default defineWorkspace({
  name: 'library-system',
  services: {
    catalog: { path: 'services/catalog', port: 3001 },
    loans: { path: 'services/loans', port: 3002 },
  },
})
// #endregion workspace
