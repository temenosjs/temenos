import type {
  NotificationOwner,
  NotificationPreference,
  NotificationRecord,
  NotificationStore,
  PushDevice,
} from '../plugins/contracts'

/**
 * Notifications, preferences and push devices kept in this process's memory: what an app without
 * the notification tables uses. Lost on restart and not shared between instances.
 *
 * @example
 * import { memoryNotificationStore } from 'temenos/testing'
 *
 * const store = memoryNotificationStore()
 */
export function memoryNotificationStore(): NotificationStore {
  let rows: NotificationRecord[] = []
  const choices = new Map<string, NotificationPreference>()
  const devices = new Map<string, PushDevice>()
  const visible = (owner: NotificationOwner) => (r: NotificationRecord) =>
    r.inApp && r.userId === owner.userId && (r.tenantId === null || r.tenantId === owner.tenantId)
  return {
    async insert(_tx, records) {
      const stored: string[] = []
      for (const record of records) {
        const taken =
          record.dedupeKey !== null &&
          rows.some((r) => r.userId === record.userId && r.dedupeKey === record.dedupeKey)
        if (taken) continue
        rows.push(structuredClone(record))
        stored.push(record.id)
      }
      return stored
    },
    async list(_tx, { unread, before, limit, ...owner }) {
      return rows
        .filter(visible(owner))
        .filter((r) => (!unread || r.readAt === null) && (before === undefined || r.id < before))
        .sort((a, b) => (a.id < b.id ? 1 : -1))
        .slice(0, limit)
        .map((r) => structuredClone(r))
    },
    async unread(_tx, owner) {
      return rows.filter(visible(owner)).filter((r) => r.readAt === null).length
    },
    async markRead(_tx, { ids, at, ...owner }) {
      const mine = visible(owner)
      let changed = 0
      rows = rows.map((r) => {
        if (!mine(r) || r.readAt !== null || (ids && !ids.includes(r.id))) return r
        changed++
        return { ...r, readAt: at }
      })
      return changed
    },
    async remove(_tx, { id, ...owner }) {
      const mine = visible(owner)
      const before = rows.length
      rows = rows.filter((r) => !(r.id === id && mine(r)))
      return rows.length < before
    },
    async prune(olderThan) {
      const before = rows.length
      rows = rows.filter((r) => r.createdAt >= olderThan)
      return before - rows.length
    },
    async preferences(_tx, userIds) {
      return [...choices.values()].filter((c) => userIds.includes(c.userId))
    },
    async setPreference(_tx, preference) {
      const { userId, category, channel } = preference
      choices.set(JSON.stringify([userId, category, channel]), { ...preference })
    },
    async devices(_tx, userIds) {
      return [...devices.values()]
        .filter((d) => userIds.includes(d.userId))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    },
    async saveDevice(_tx, device) {
      devices.set(device.id, structuredClone(device))
    },
    async removeDevice(_tx, { userId, id }) {
      return devices.get(id)?.userId === userId ? devices.delete(id) : false
    },
  }
}
