<script setup lang="ts">
import { useData, useRoute, withBase } from 'vitepress'
import { Check, Copy, X } from '@lucide/vue'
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
  <div v-if="since || canCopy" class="mb-5 flex flex-wrap gap-2">
    <span v-if="since" class="inline-flex min-h-7 items-center rounded-full bg-brand-soft px-2.5 text-xs font-medium text-brand">Since {{ since }}</span>
    <button v-if="canCopy" type="button" class="inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 text-xs font-medium text-muted transition-colors hover:border-brand hover:text-brand" @click="copyPage">
      <Copy v-if="state === 'idle'" :size="13" aria-hidden="true" />
      <Check v-else-if="state === 'copied'" :size="13" aria-hidden="true" />
      <X v-else :size="13" aria-hidden="true" />
      <span v-if="state === 'idle'">Copy page for AI</span>
      <span v-else-if="state === 'copied'" role="status">Copied as markdown</span>
      <span v-else role="status">Could not copy</span>
    </button>
  </div>
</template>
