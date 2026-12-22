<script setup lang="ts">
import { useData, withBase } from 'vitepress'

const { theme } = useData()
</script>

<template>
  <a
    class="t-version hidden md:inline-flex"
    :href="withBase('/reference/changelog')"
    ><span>{{ theme.version }}</span></a
  >
</template>
