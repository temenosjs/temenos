<script setup lang="ts">
import { BookOpen, Blocks, FileCode, LayoutGrid } from '@lucide/vue'
import { useRoute, withBase } from 'vitepress'
import { computed } from 'vue'

const route = useRoute()

/** The four parts of the site, at the top of every sidebar (the only nav on a phone). */
const links = [
  { text: 'Guides', link: '/guides/installation', match: /^\/guides\/(?!example)/, icon: BookOpen },
  { text: 'Examples', link: '/guides/examples', match: /^\/guides\/example/, icon: LayoutGrid },
  { text: 'Reference', link: '/reference/', match: /^\/reference\/(?!plugins)/, icon: FileCode },
  { text: 'Plugins', link: '/reference/plugins', match: /^\/reference\/plugins/, icon: Blocks },
]

const here = computed(() => {
  const base = withBase('/')
  return `/${route.path.slice(base.length)}`
})
</script>

<template>
  <nav class="sidebar-links" aria-label="Sections">
    <a
      v-for="item in links"
      :key="item.text"
      :href="withBase(item.link)"
      :class="{ active: item.match.test(here) }"
      :aria-current="item.match.test(here) ? 'page' : undefined"
    >
      <span class="icon" aria-hidden="true"><component :is="item.icon" :stroke-width="1.75" /></span>
      {{ item.text }}
    </a>
  </nav>
</template>
