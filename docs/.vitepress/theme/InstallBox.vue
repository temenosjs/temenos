<script setup lang="ts">
import { Check, Copy, X } from '@lucide/vue'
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
      :title="state === 'idle' ? 'Copy' : state === 'copied' ? 'Copied' : 'Could not copy'"
      class="grid size-10 flex-none cursor-pointer place-items-center rounded-lg text-muted transition-colors hover:bg-brand-soft hover:text-brand focus-visible:outline-2 focus-visible:outline-brand"
      @click="copy"
    >
      <Copy v-if="state === 'idle'" :size="16" aria-hidden="true" />
      <Check v-else-if="state === 'copied'" :size="16" class="text-brand" aria-hidden="true" />
      <X v-else :size="16" aria-hidden="true" />
    </button>
    <span class="visually-hidden" role="status">{{ state === 'copied' ? 'Command copied' : state === 'failed' ? 'Could not copy' : '' }}</span>
  </div>
</template>
