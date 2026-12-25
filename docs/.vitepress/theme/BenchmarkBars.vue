<script setup lang="ts">
import { computed, ref } from 'vue'
import { data } from './benchmarks.data'

/**
 * One route of a suite at a time, every variant from best to worst. `metrics` adds the switch between
 * speed, processor time and response time; `route` is the one shown first.
 */
const props = defineProps<{ suite: 'production' | 'basics'; metrics?: boolean; route?: string }>()

const METRICS = {
  rps: { label: 'Requests per second', better: 'Longer is better', show: (n: number) => n.toLocaleString('en-US') },
  cpuUs: { label: 'Processor time', better: 'Shorter is better', show: (n: number) => `${n.toFixed(0)} µs` },
  p99Ms: { label: 'Slowest 1%', better: 'Shorter is better', show: (n: number) => `${n.toFixed(1)} ms` },
}
type Metric = keyof typeof METRICS
const metric = ref<Metric>('rps')
const shown = computed(() => METRICS[metric.value])
const routes = computed(() => data[props.suite])
const routeName = ref(props.route ?? routes.value[0]?.name)
const results = computed(() => {
  const found = routes.value.find((r) => r.name === routeName.value)?.results ?? []
  const direction = metric.value === 'rps' ? -1 : 1
  return [...found].sort((a, b) => direction * (a[metric.value] - b[metric.value]))
})
const longest = computed(() => Math.max(...results.value.map((v) => v[metric.value])))
const ours = (name: string) => name.startsWith('temenos')
/** With nothing else on, the variants do not do the same work: each row says what its bar pays for. */
const does = (name: string) => {
  if (props.suite !== 'basics') return undefined
  if (!ours(name)) return 'Routing and validation only'
  return name === 'temenos' ? 'Also login lookup, limits, security headers, log line' : 'Also login lookup, limits, security headers'
}
</script>

<template>
  <figure class="m-0 min-w-0 rounded-xl border border-line px-4 py-4 sm:px-6 sm:py-5">
    <div v-if="metrics" class="mb-3 grid grid-cols-3 gap-1 rounded-[10px] bg-panel p-1" role="group" aria-label="What to compare">
      <button
        v-for="(m, key) in METRICS"
        :key="key"
        type="button"
        :aria-pressed="metric === key"
        class="min-h-11 rounded-[7px] border border-transparent px-1.5 text-[12.5px] font-semibold leading-tight text-muted transition-colors hover:text-ink aria-pressed:border-line aria-pressed:bg-page aria-pressed:text-ink focus-visible:outline-2 focus-visible:outline-brand"
        @click="metric = key"
      >
        {{ m.label }}
      </button>
    </div>
    <div class="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Route">
      <button
        v-for="r in routes"
        :key="r.name"
        type="button"
        :aria-pressed="routeName === r.name"
        class="min-h-8 rounded-[7px] border border-line px-2.5 text-[12px] leading-tight text-muted transition-colors hover:text-ink aria-pressed:border-brand aria-pressed:font-semibold aria-pressed:text-ink focus-visible:outline-2 focus-visible:outline-brand"
        @click="routeName = r.name"
      >
        {{ r.title }}
      </button>
    </div>
    <p v-if="suite === 'basics'" class="m-0 mb-4 rounded-lg bg-brand-soft px-3 py-2.5 text-[12.5px] leading-[1.5] text-ink">
      <strong>Not the same work.</strong> Temenos JS also runs its login lookup, limits, security headers and a
      log line on every request here. The others only route and validate.
    </p>
    <figcaption class="m-0 flex justify-between gap-4 text-[12px] leading-[18px] text-muted">
      <span>{{ shown.label }}, one core</span><span>{{ shown.better }}</span>
    </figcaption>
    <dl class="m-0 mt-2 border-t border-line pt-2" aria-live="polite">
      <div
        v-for="v in results"
        :key="v.name"
        class="grid items-center gap-x-3 py-[5px] text-[12.5px] leading-[18px]"
        :class="[
          ours(v.name) ? 'font-semibold text-ink' : 'text-muted',
          suite === 'basics'
            ? 'grid-cols-[150px_minmax(0,1fr)_56px] sm:grid-cols-[300px_minmax(0,1fr)_60px]'
            : 'grid-cols-[132px_minmax(0,1fr)_56px] sm:grid-cols-[190px_minmax(0,1fr)_60px]',
        ]"
      >
        <dt class="m-0 font-[inherit]">
          {{ v.title }}
          <span class="block text-[11px] font-normal leading-[14px] text-muted sm:inline">{{ v.runtime }}</span>
          <span v-if="does(v.name)" class="block text-[11px] font-normal leading-[14px] text-muted">{{ does(v.name) }}</span>
        </dt>
        <dd class="m-0 h-2.5" aria-hidden="true">
          <span
            class="block h-full rounded-r-[4px] transition-[width] duration-200 motion-reduce:transition-none"
            :class="ours(v.name) ? 'bg-brand' : 'bg-[#8b93a3] dark:bg-[#6f7788]'"
            :style="{ width: `${(v[metric] / longest) * 100}%` }"
          />
        </dd>
        <dd class="m-0 text-right tabular-nums">{{ shown.show(v[metric]) }}</dd>
      </div>
    </dl>
    <p class="m-0 mt-2 border-t border-line pt-3 text-[12px] leading-[1.55] text-muted">
      Temenos JS {{ data.version }}, on a {{ data.processor }} cloud machine. Medians of five rounds.
    </p>
  </figure>
</template>
