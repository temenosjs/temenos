<script setup lang="ts">
import { type DefaultTheme, useData } from 'vitepress'
import { computed } from 'vue'

const { theme } = useData()

// counted from the plugin sidebar, so the numbers follow the catalog: every group after "Official
// plugins" is a category of plugins, except the last, which holds the development tools
const counts = computed(() => {
  const sidebar = (theme.value.sidebar as DefaultTheme.SidebarMulti)['/reference/plugins']
  const groups = (sidebar as DefaultTheme.SidebarItem[]).slice(1)
  const tools = groups.at(-1)?.items?.length ?? 0
  return {
    plugins: groups.slice(0, -1).reduce((n, g) => n + (g.items?.length ?? 0), 0),
    tools,
  }
})
</script>

<template>
  <ul class="m-0 flex list-none flex-wrap items-center justify-center min-[1100px]:justify-start gap-x-4 gap-y-2 p-0 text-[12.5px] text-muted">
    <li class="flex items-center gap-2"><span class="size-1.5 rounded-full bg-brand" aria-hidden="true" />TypeScript end to end</li>
    <li class="flex items-center gap-2"><span class="size-1.5 rounded-full bg-brand" aria-hidden="true" />{{ counts.plugins }} official plugins</li>
    <li class="flex items-center gap-2"><span class="size-1.5 rounded-full bg-brand" aria-hidden="true" />{{ counts.tools }} development tools</li>
    <li class="flex items-center gap-2"><span class="size-1.5 rounded-full bg-brand" aria-hidden="true" />MIT licensed</li>
  </ul>
</template>
