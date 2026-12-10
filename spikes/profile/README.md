# Profiling the per-request cost

Answers ADR-030. **Measure each variant in its own process** (`run.sh` does): an earlier variant's
JIT and GC state skews the next one badly enough to make a faster variant look slower — the first
attempt at this spike reported an improvement as a 3× regression for exactly that reason.

```bash
bash spikes/profile/run.sh 4                 # all variants, best of 4
VARIANTS="plain real:validation" bash spikes/profile/run.sh 4
N=100000 bun spikes/profile/alloc.ts full    # allocations per request

# CPU profile of one variant (markdown, grep-friendly)
bun --cpu-prof --cpu-prof-md --cpu-prof-interval=200 spikes/profile/variant.ts real:validation
```

`alloc.ts` settles the heap with five GC passes before measuring: Bun needs more than one cycle to
clear WeakMap entries, and a single pass makes normal churn look like a leak.

## The finding

`bisect.ts` isolates what made `validationDefaults` cost ~0.95 µs/request: its `onError` handler
rest-spread the context and passed it into a call, so Elysia built the whole context — cookie jar
included — for every request. Rest-spreading and only reading it is free; passing it on is not.

```
plain            0.530
rest-unused      0.545   +0.015   rest spread, never passed on
rest-passed-on   1.391   +0.861   what Temenos did
named            0.550   +0.020   the fix: name the properties the call needs
```

**Rule:** in a hook, name every context property the handler uses; never rest-spread it and pass it on.

## Auditing for it

```bash
bash spikes/profile/cookie-audit.sh
```

Profiles each layer and reports the share of CPU in Elysia's cookie functions. A layer that builds
the cookie jar has the bug; a clean layer shows 0 %. The detector is validated against the known-bad
shape: `bisect.ts rest-passed-on` profiles at **70 %** cookie time, `named` and `plain` at 0 %.

Audited 2026-12-10, all clean: context, timeout, response, validation, auth, errors, logging.
