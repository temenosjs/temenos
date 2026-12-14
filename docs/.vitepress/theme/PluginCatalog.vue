<script setup lang="ts">
import { withBase } from 'vitepress'
import { computed, ref } from 'vue'
import { CONTRACTS } from './contracts'
import { data as plugins } from './plugins.data'
import { commands, toggle } from './stack'

const search = ref('')
const only = ref('')
const chosen = ref<string[]>([])
const copied = ref<'idle' | 'copied' | 'failed'>('idle')

const count = (id: string) => plugins.filter((p) => p.provides === id).length
const groups = computed(() => {
  const words = search.value.trim().toLowerCase().split(/\s+/)
  return CONTRACTS.filter((c) => !only.value || c.id === only.value)
    .map((c) => ({
      ...c,
      plugins: plugins.filter(
        (p) =>
          p.provides === c.id &&
          words.every((w) => `${p.package} ${p.summary} ${c.label}`.toLowerCase().includes(w)),
      ),
    }))
    .filter((c) => c.plugins.length)
})
const found = computed(() => groups.value.reduce((n, g) => n + g.plugins.length, 0))
const list = computed(() => commands(chosen.value))

function pick(name: string) {
  chosen.value = toggle(plugins, chosen.value, name)
}

async function copy() {
  try {
    await navigator.clipboard.writeText(list.value.join('\n'))
    copied.value = 'copied'
  } catch {
    copied.value = 'failed'
  }
  setTimeout(() => {
    copied.value = 'idle'
  }, 2000)
}
</script>

<template>
  <div class="catalog">
    <header class="catalog-head">
      <p class="eyebrow">{{ plugins.length }} official plugins</p>
      <h1>Your services,<br><em>the same code.</em></h1>
      <p class="catalog-lead">
        Your modules talk to a contract, so changing the service behind it changes one line.
        Pick what you use and copy the commands.
      </p>
      <label class="catalog-search">
        <span class="visually-hidden">Search the plugins</span>
        <input v-model="search" type="search" placeholder="Search: postgres, redis, payments…">
      </label>
      <div class="catalog-filters" role="group" aria-label="Show one contract">
        <button type="button" :aria-pressed="only === ''" @click="only = ''">All</button>
        <button
          v-for="c in CONTRACTS"
          :key="c.id"
          type="button"
          :aria-pressed="only === c.id"
          @click="only = only === c.id ? '' : c.id"
        >
          {{ c.label }} <span>{{ count(c.id) }}</span>
        </button>
      </div>
      <p class="visually-hidden" role="status">{{ found }} plugins shown</p>
    </header>

    <p v-if="!found" class="catalog-none">
      No official plugin matches “{{ search }}”.
      <a :href="withBase('/guides/write-a-plugin')">Write your own</a>.
    </p>

    <section v-for="group in groups" :key="group.id" class="catalog-group">
      <div class="catalog-contract">
        <h2>{{ group.label }}</h2>
        <p>Your code: <code>{{ group.calls }}</code></p>
      </div>
      <ul>
        <li v-for="p in group.plugins" :key="p.name" :data-chosen="chosen.includes(p.name)">
          <h3>
            <a :href="withBase(`/reference/plugins/${p.name}`)">
              <span>@temenosjs/</span>{{ p.name }}
            </a>
          </h3>
          <p>{{ p.summary }}</p>
          <div class="catalog-card-foot">
            <span v-if="p.needs.length" class="catalog-needs">needs {{ p.needs.join(', ') }}</span>
            <button
              type="button"
              :aria-pressed="chosen.includes(p.name)"
              :aria-label="`Use ${p.name} in my stack`"
              @click="pick(p.name)"
            >
              {{ chosen.includes(p.name) ? '✓ In your stack' : '+ Add' }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <aside v-if="chosen.length" class="stack-tray" aria-label="Your stack">
      <div class="stack-head">
        <strong>Your stack · {{ chosen.length }}</strong>
        <span>Run in your app; skip what it already has.</span>
        <button type="button" class="stack-clear" @click="chosen = []">Clear</button>
        <button type="button" class="stack-copy" @click="copy">
          {{ copied === 'idle' ? 'Copy commands' : copied === 'copied' ? 'Copied' : 'Could not copy' }}
        </button>
      </div>
      <pre><code>{{ list.join('\n') }}</code></pre>
    </aside>
  </div>
</template>
