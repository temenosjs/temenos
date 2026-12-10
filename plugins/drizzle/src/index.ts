// `resource()` is built and tested (test/resource.test.ts) but not exported yet: TypeScript
// cannot serialise its inferred return type into the package's .d.ts (TS7056, ADR-031).
export { type FromTableOptions, fromTable } from './from-table'
export { type ListQueryValues, type Page, type PaginateOptions, paginate } from './paginate'
export { type DrizzleClient, drizzle } from './plugin'
