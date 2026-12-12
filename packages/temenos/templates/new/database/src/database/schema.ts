// Every module's tables are re-exported here, so the database client knows them all.
// @if auth=better-auth
export * from '../auth/schema'
// @else
export {}
// @end
