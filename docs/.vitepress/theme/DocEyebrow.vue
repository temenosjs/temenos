<script setup lang="ts">
import { type DefaultTheme, useData, useRoute, withBase } from 'vitepress'
import { computed } from 'vue'

const { theme, frontmatter } = useData()
const route = useRoute()

const clean = (path: string) => path.replace(/\.html$/, '').replace(/\/index$/, '/')

/** The sidebar group the current page sits in ("Routes and requests"), shown over the title. */
const group = computed(() => {
  if (frontmatter.value.eyebrow === false) return undefined
  const sidebar = theme.value.sidebar as DefaultTheme.SidebarMulti | undefined
  if (!sidebar) return undefined
  const here = clean(route.path)
  // the longest matching sidebar key wins, as in VitePress itself
  const key = Object.keys(sidebar)
    .filter((k) => here.startsWith(withBase(k)))
    .sort((a, b) => b.length - a.length)[0]
  const groups = (key ? sidebar[key] : []) as DefaultTheme.SidebarItem[]
  const holds = (item: DefaultTheme.SidebarItem): boolean =>
    (item.link !== undefined && clean(withBase(item.link)) === here) ||
    (item.items ?? []).some(holds)
  const found = groups.find((g) => (g.items ?? []).some(holds))
  // a group name is plain text; plugin names carry their tile's HTML and are never groups
  return found?.text && !found.text.includes('<') ? found.text : undefined
})
</script>

<template>
  <p v-if="group" class="doc-eyebrow">{{ group }}</p>
</template>
