<script setup lang="ts">
import { useData, useRoute, withBase } from 'vitepress'
import { computed, ref } from 'vue'

const { frontmatter } = useData()
const route = useRoute()
const state = ref<'idle' | 'copied' | 'failed'>('idle')

const since = computed(() => (frontmatter.value.since as string | undefined) ?? '')
// the markdown of a guide is written next to its page at build time
const canCopy = computed(() => route.path.startsWith('/guides/'))

async function copyPage() {
  try {
    const response = await fetch(withBase(`${route.path.replace(/\.html$/, '')}.md`))
    const text = await response.text()
    if (!response.ok || text.trimStart().startsWith('<')) throw new Error('no markdown')
    await navigator.clipboard.writeText(text)
    state.value = 'copied'
  } catch {
    state.value = 'failed'
  }
  setTimeout(() => {
    state.value = 'idle'
  }, 2000)
}
</script>

<template>
  <div v-if="since || canCopy" class="page-meta">
    <span v-if="since" class="chip chip-since">Since {{ since }}</span>
    <button v-if="canCopy" type="button" class="chip chip-button" @click="copyPage">
      <span v-if="state === 'idle'">Copy page for AI</span>
      <span v-else-if="state === 'copied'" role="status">Copied as markdown</span>
      <span v-else role="status">Could not copy</span>
    </button>
  </div>
</template>
