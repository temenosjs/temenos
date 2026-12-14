<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{ command: string }>()
const state = ref<'idle' | 'copied' | 'failed'>('idle')

async function copy() {
  try {
    await navigator.clipboard.writeText(props.command)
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
  <div class="flex min-h-12 max-w-full items-center gap-3 rounded-xl border border-line bg-panel py-0.5 pl-4 pr-0.5">
    <code class="overflow-x-auto whitespace-nowrap rounded-none border-0 bg-transparent p-0 font-mono text-[12px] text-ink sm:text-[13px]"><span class="select-none text-muted" aria-hidden="true">$ </span>{{ command }}</code>
    <button
      type="button"
      aria-label="Copy the command"
      class="min-h-10 min-w-[68px] flex-none rounded-lg text-[13px] font-semibold text-brand hover:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand"
      @click="copy"
    >
      {{ state === 'idle' ? 'Copy' : state === 'copied' ? 'Copied' : 'Failed' }}
    </button>
    <span class="visually-hidden" role="status">{{ state === 'copied' ? 'Command copied' : '' }}</span>
  </div>
</template>
