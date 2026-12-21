<script setup lang="ts">
import { useData, withBase } from 'vitepress'

const { theme } = useData()
</script>

<template>
  <a
    class="order-0 ml-1 hidden h-6 items-center rounded-full border border-line px-2.5 font-mono text-xs text-muted hover:border-brand hover:text-brand md:inline-flex"
    :href="withBase('/reference/changelog')"
    >{{ theme.version }}</a
  >
</template>
