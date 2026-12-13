<script setup lang="ts">
import { ref, watch } from 'vue'

defineProps<{ label: string }>()
const query = ref('')
const matches = ref<number | null>(null)

// the tables are plain markdown, so the rows are filtered where they are
watch(query, (value) => {
  const words = value.trim().toLowerCase().split(/\s+/)
  let shown = 0
  for (const box of document.querySelectorAll<HTMLElement>('.vp-doc .table-wrap')) {
    let rows = 0
    for (const row of box.querySelectorAll<HTMLElement>('tbody tr')) {
      const text = row.textContent?.toLowerCase() ?? ''
      row.hidden = !words.every((w) => text.includes(w))
      if (!row.hidden) rows += 1
    }
    box.hidden = rows === 0
    shown += rows
  }
  matches.value = value.trim() ? shown : null
})
</script>

<template>
  <div class="table-filter">
    <label>
      <span class="visually-hidden">{{ label }}</span>
      <input v-model="query" type="search" :placeholder="label">
    </label>
    <p role="status">{{ matches === null ? '' : `${matches} ${matches === 1 ? 'row' : 'rows'}` }}</p>
  </div>
</template>
