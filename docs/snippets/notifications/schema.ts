// #region schema
// src/database/schema.ts, next to your own tables
import { notificationTables } from '@temenosjs/drizzle'

export const { notifications, notificationPreferences, pushDevices } = notificationTables()
// #endregion schema
