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
