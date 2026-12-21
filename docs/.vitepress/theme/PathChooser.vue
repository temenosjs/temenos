<script setup lang="ts">
import { ArrowRight, Building2, Clock, Globe, Network, Sparkles, Webhook } from '@lucide/vue'
import { withBase } from 'vitepress'
import { PATHS, type StartPath } from './start'

const ICONS: Record<StartPath['icon'], unknown> = {
  globe: Globe,
  building: Building2,
  sparkles: Sparkles,
  clock: Clock,
  webhook: Webhook,
  network: Network,
}
</script>

<template>
  <ul class="path-chooser m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 min-[1100px]:grid-cols-3">
    <li v-for="path in PATHS" :key="path.id" class="m-0">
      <a
        :href="withBase(`/guides/path-${path.id}`)"
        class="group flex h-full flex-col rounded-card border border-line bg-page p-5 text-ink no-underline transition-[border-color,transform] duration-150 hover:-translate-y-0.5 hover:border-brand focus-visible:outline-2 focus-visible:outline-brand"
      >
        <span class="mb-3 grid size-9 place-items-center rounded-lg bg-brand-soft text-brand" aria-hidden="true">
          <component :is="ICONS[path.icon]" :size="18" :stroke-width="1.75" />
        </span>
        <span class="font-display text-[15.5px] font-semibold leading-snug tracking-tight">{{ path.title }}</span>
        <span class="mt-1.5 flex-1 text-[14px] leading-relaxed text-muted">{{ path.summary }}</span>
        <span class="mt-4 flex flex-wrap gap-1.5">
          <span v-for="tag in path.tags" :key="tag" class="rounded-md border border-line px-1.5 py-0.5 font-mono text-[11px] text-muted">{{ tag }}</span>
        </span>
        <span class="mt-4 inline-flex items-center gap-1 text-[13.5px] font-semibold text-brand">
          Follow this path
          <ArrowRight :size="14" class="transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
        </span>
      </a>
    </li>
  </ul>
</template>
