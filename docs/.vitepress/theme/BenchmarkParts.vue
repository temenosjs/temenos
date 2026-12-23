<script setup lang="ts">
import { data } from './benchmarks.data'

// each bar starts where the one above it ends, so the last one ends at the whole request
const total = data.parts.reduce((sum, p) => sum + p.adds, 0)
const percent = (us: number) => `${(us / total) * 100}%`
</script>

<template>
  <figure class="m-0 my-5 rounded-xl border border-line px-4 py-4 sm:px-6 sm:py-5">
    <figcaption class="m-0 flex justify-between gap-4 text-[12px] leading-[18px] text-muted">
      <span>Processor time of one small answer</span><span>{{ total.toFixed(1) }} µs in all</span>
    </figcaption>
    <dl class="m-0 mt-2">
      <div
        v-for="(p, i) in data.parts"
        :key="p.title"
        class="grid grid-cols-[minmax(0,1fr)_64px] items-center gap-x-3 border-t border-line py-2 text-[12.5px] leading-[18px] sm:grid-cols-[250px_minmax(0,1fr)_64px]"
      >
        <dt class="m-0 font-semibold text-ink">{{ p.title }}</dt>
        <dd class="col-span-2 row-start-2 m-0 mt-1 h-2 sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:mt-0" aria-hidden="true">
          <span
            class="block h-full rounded-[2px]"
            :class="i === 0 ? 'bg-[#8b93a3] dark:bg-[#6f7788]' : 'bg-brand'"
            :style="{ marginLeft: percent(p.from), width: percent(p.adds) }"
          />
        </dd>
        <dd class="col-start-2 row-start-1 m-0 text-right tabular-nums text-muted sm:col-start-3">{{ i ? '+' : '' }}{{ p.adds.toFixed(1) }} µs</dd>
      </div>
    </dl>
  </figure>
</template>
