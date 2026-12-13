<script setup lang="ts">
import { useData, withBase } from 'vitepress'

const { theme } = useData()
</script>

<template>
  <a class="version-pill" :href="withBase('/reference/changelog')">{{ theme.version }}</a>
</template>
