---
"temenos": minor
---

Commands and contract versions between services (ADR-113). `command(name, schema, { owner, version })` declares a request to one service; `send` it from any service (outbox, after commit) and `handle` it exactly once, in its owner (checked at start and by `tmn doctor --system`). `event(…, { version: 2, alsoAs: { event: V1, map } })` publishes the earlier version too while its consumers move, and listeners of v1 and v2 stay apart. New `tmn contracts check | update | graph`: fails on a breaking change against `packages/contracts/contracts.json`, records compatible ones, and shows who publishes and consumes each contract. `tmn new system` writes the snapshot and a `contracts` script.
