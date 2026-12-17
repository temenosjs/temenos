---
"temenos": minor
---

Sagas undo work whose reply comes too late. When a step's `waitFor` reply arrives after the saga gave up on it (it timed out, or a later step failed), for example a charge that ran once the payments service came back, the step's `undo` now runs with the reply as its result, so the money is refunded. Before, the late reply was ignored. The saga log shows it as `undone` with the reason. Write each `undo` to do nothing for an `undefined` result and to be safe to run twice (`ctx.key` is the same both times). Only replies tied to the saga through the request id are handled; a reply found with `match` is not.
