# @temenosjs/nats

## 1.1.0

### Minor Changes

- 088e1bb: New plugin `@temenosjs/nats` (ADR-110): the `Broker` contract on NATS JetStream (server 2.12+), the default for production. One stream for events with the message id as `Nats-Msg-Id`, one durable pull consumer per service and event, redeliveries through `nak(delay)`, dead letters in their own stream and retried for one service only. `tmn add nats` adds it.

### Patch Changes

- Updated dependencies [509cbb4]
- Updated dependencies [088e1bb]
- Updated dependencies [f1d69b4]
- Updated dependencies [4ba9169]
- Updated dependencies [87f1253]
- Updated dependencies [43d6ea9]
- Updated dependencies [088e1bb]
- Updated dependencies [2a0f935]
- Updated dependencies [90fc998]
- Updated dependencies [fc8fb4a]
  - temenos@1.1.0
