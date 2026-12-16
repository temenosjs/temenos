import { defineWorkspace } from '../../../src/workspace'

export default defineWorkspace({
  name: 'library-system',
  services: {
    catalog: { path: 'services/catalog', port: 4101 },
    loans: { path: 'services/loans', port: 4102 },
  },
})
