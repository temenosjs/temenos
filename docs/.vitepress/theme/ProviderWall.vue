<script setup lang="ts">
import { type DefaultTheme, useData, withBase } from 'vitepress'
import { computed } from 'vue'

const { theme } = useData()

// the plugin sidebar already groups the official plugins by contract
const groups = computed(() => {
  const sidebar = (theme.value.sidebar as DefaultTheme.SidebarMulti)['/reference/plugins']
  return (sidebar as DefaultTheme.SidebarItem[]).slice(1)
})
</script>

<template>
  <dl class="providers">
    <div v-for="group in groups" :key="group.text">
      <dt>{{ group.text }}</dt>
      <dd>
        <a v-for="item in group.items" :key="item.text" :href="withBase(item.link ?? '')">
          {{ item.text?.replace('@temenosjs/', '') }}
        </a>
      </dd>
    </div>
  </dl>
</template>
