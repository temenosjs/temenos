<script setup lang="ts">
import { useData, withBase } from 'vitepress'

const { theme } = useData()
</script>

<template>
  <a
    class="t-version order-0 hidden h-[22px] items-center rounded-md border border-line bg-panel px-2 text-[11.5px] leading-none font-medium tabular-nums text-muted hover:border-brand hover:text-brand md:inline-flex"
    :href="withBase('/reference/changelog')"
    >{{ theme.version }}</a
  >
</template>
