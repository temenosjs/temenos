// #region client
// services/loans/src/clients.ts: one client per service, shared by every module
import { service } from 'temenos/services'
// in the workspace the catalog's package exports its source: import type from '@library/catalog'
import type { App as CatalogApp } from '../../catalog/src/app'

export const catalog = service<CatalogApp>('catalog')
// #endregion client
