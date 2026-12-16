<script setup lang="ts">
import { withBase } from 'vitepress'
import { ref } from 'vue'
import { monogram } from './contracts'
import { data as tools } from './tools.data'

/** Tools are not a contract, so they get their own tint. */
const HUE = 290
const copied = ref('')
const installCommand = (name: string) => `bun run tmn add ${name}`

async function copy(name: string) {
  try {
    await navigator.clipboard.writeText(installCommand(name))
    copied.value = name
  } catch {
    copied.value = ''
  }
  setTimeout(() => {
    copied.value = ''
  }, 1600)
}
</script>

<template>
  <div v-if="tools.length" class="catalog catalog-tools-section">
    <section class="catalog-group" :style="{ '--h': HUE }">
      <div class="catalog-group-head">
        <h2 id="development-tools">Development tools</h2>
        <span class="catalog-calls">on your machine only, never in your app</span>
      </div>
      <ul class="catalog-grid">
        <li v-for="p in tools" :key="p.name" class="catalog-card" :style="{ '--h': HUE }">
          <a class="catalog-card-link" :href="withBase(`/reference/plugins/${p.name}`)">
            <span class="plugin-tile plugin-tile-lg" aria-hidden="true">{{ monogram(p.name) }}</span>
            <span class="catalog-name">
              <strong>{{ p.name }}</strong>
              <small>{{ p.package }}</small>
            </span>
            <span class="catalog-tag">Dev tool</span>
          </a>
          <p class="catalog-summary">{{ p.summary.replace(/`/g, '') }}</p>
          <p class="catalog-needs"><a :href="withBase('/guides/devtools')">Read the guide</a></p>
          <div class="catalog-actions">
            <button
              type="button"
              class="catalog-copy"
              :aria-label="`Copy the install command for ${p.name}`"
              @click="copy(p.name)"
            >
              <span aria-hidden="true">$</span> <b>{{ installCommand(p.name) }}</b>
              <em aria-hidden="true">
                <svg v-if="copied === p.name" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                <svg v-else viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
              </em>
            </button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
