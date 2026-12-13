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
  <div class="install-box">
    <code><span aria-hidden="true">$ </span>{{ command }}</code>
    <button type="button" aria-label="Copy the command" @click="copy">
      {{ state === 'idle' ? 'Copy' : state === 'copied' ? 'Copied' : 'Failed' }}
    </button>
    <span class="visually-hidden" role="status">{{ state === 'copied' ? 'Command copied' : '' }}</span>
  </div>
</template>
