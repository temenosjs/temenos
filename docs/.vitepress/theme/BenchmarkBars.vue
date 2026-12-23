<script setup lang="ts">
import { computed, ref } from 'vue'
import { data } from './benchmarks.data'

/** The routes of one suite as bars. `metrics` adds the switch between speed, processor time and response time. */
const props = defineProps<{ suite: 'production' | 'basics'; metrics?: boolean }>()

const METRICS = {
  rps: { label: 'Requests per second', better: 'Longer is better', show: (n: number) => n.toLocaleString('en-US') },
  cpuUs: { label: 'Processor time', better: 'Shorter is better', show: (n: number) => `${n.toFixed(1)} µs` },
  p99Ms: { label: 'Slowest 1%', better: 'Shorter is better', show: (n: number) => `${n.toFixed(1)} ms` },
}
type Metric = keyof typeof METRICS
const metric = ref<Metric>('rps')
const shown = computed(() => METRICS[metric.value])
const routes = computed(() => data[props.suite])
const longest = computed(() =>
  Math.max(...routes.value.flatMap((r) => r.results.map((v) => v[metric.value]))),
)
</script>

<template>
  <figure class="m-0 min-w-0 rounded-xl border border-line px-4 py-4 sm:px-6 sm:py-5">
    <div v-if="metrics" class="mb-4 grid grid-cols-3 gap-1 rounded-[10px] bg-panel p-1" role="group" aria-label="What to compare">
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
    <figcaption class="m-0 flex justify-between gap-4 text-[12px] leading-[18px] text-muted">
      <span>{{ shown.label }}, one core</span><span>{{ shown.better }}</span>
    </figcaption>
    <div class="mt-2" aria-live="polite">
      <div v-for="r in routes" :key="r.name" class="border-t border-line py-2.5">
        <p class="m-0 mb-1 text-[13px] font-semibold leading-[20px] text-ink">{{ r.title }}</p>
        <dl class="m-0">
          <div
            v-for="v in r.results"
            :key="v.name"
            class="grid grid-cols-[80px_minmax(0,1fr)_60px] items-center gap-x-3 text-[12px] leading-[18px]"
            :class="v.name === 'temenos' ? 'font-semibold text-ink' : 'text-muted'"
          >
            <dt class="m-0 font-[inherit]">{{ v.title }}</dt>
            <dd class="m-0 h-2" aria-hidden="true">
              <span
                class="block h-full rounded-r-[4px] transition-[width] duration-200 motion-reduce:transition-none"
                :class="v.name === 'temenos' ? 'bg-brand' : 'bg-[#8b93a3] dark:bg-[#6f7788]'"
                :style="{ width: `${(v[metric] / longest) * 100}%` }"
              />
            </dd>
            <dd class="m-0 text-right tabular-nums">{{ shown.show(v[metric]) }}</dd>
          </div>
        </dl>
      </div>
    </div>
    <p class="m-0 border-t border-line pt-3 text-[12px] leading-[1.55] text-muted">
      Temenos JS {{ data.version }} on a {{ data.processor }} cloud machine. Medians of five rounds.
    </p>
  </figure>
</template>
