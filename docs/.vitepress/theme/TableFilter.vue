<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

// `scope`: only the tables inside this selector (default: every table of the page)
const props = withDefaults(defineProps<{ label: string; scope?: string }>(), { scope: '.vp-doc' })
const query = ref('')
const matches = ref<number | null>(null)

// the tables are plain markdown, so the rows are filtered where they are
watch(query, (value) => {
  const words = value.trim().toLowerCase().split(/\s+/)
  let shown = 0
  for (const box of document.querySelectorAll<HTMLElement>(`${props.scope} .table-wrap`)) {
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

// `?q=REDIS_URL` opens the page filtered: the search links to a row this way
const fromUrl = () => {
  const q = new URLSearchParams(window.location.search).get('q')
  if (q) query.value = q
}
onMounted(() => {
  fromUrl()
  window.addEventListener('temenos:navigated', fromUrl)
})
onBeforeUnmount(() => window.removeEventListener('temenos:navigated', fromUrl))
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
