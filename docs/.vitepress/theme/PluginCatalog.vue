<script setup lang="ts">
import { Check, Copy, Plus, Search } from '@lucide/vue'
import { withBase } from 'vitepress'
import { computed, ref } from 'vue'
import { CONTRACTS } from './contracts'
import PluginTile from './PluginTile.vue'
import { data as plugins } from './plugins.data'
import { commands, meets, toggle } from './stack'

type Sort = 'contract' | 'az' | 'za'

const search = ref('')
const only = ref('')
const sort = ref<Sort>('contract')
const chosen = ref<string[]>([])
const copied = ref<string>('')
const trayCopied = ref<'idle' | 'copied' | 'failed'>('idle')

// categories come from the plugins that exist: an empty one is never shown
const categories = computed(() =>
  CONTRACTS.map((c) => ({ ...c, count: plugins.filter((p) => p.provides === c.id).length })).filter(
    (c) => c.count,
  ),
)
const label = (id: string) => CONTRACTS.find((c) => c.id === id)?.label ?? id
const hue = (id: string) => CONTRACTS.find((c) => c.id === id)?.hue ?? 228
const installCommand = (name: string) => commands([name])[0]

const matches = computed(() => {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const list = plugins.filter(
    (p) =>
      (!only.value || p.provides === only.value) &&
      words.every((w) => `${p.package} ${p.summary} ${label(p.provides)}`.toLowerCase().includes(w)),
  )
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
  if (sort.value === 'az') return [...list].sort(byName)
  if (sort.value === 'za') return [...list].sort((a, b) => byName(b, a))
  return list
})
// "by category" keeps the contracts in the order an app picks them
const groups = computed(() =>
  sort.value === 'contract'
    ? categories.value
        .map((c) => ({ ...c, plugins: matches.value.filter((p) => p.provides === c.id) }))
        .filter((g) => g.plugins.length)
    : [{ id: 'all', label: 'All plugins', calls: '', hue: 228, count: 0, plugins: matches.value }],
)
const filtered = computed(() => Boolean(search.value.trim() || only.value || sort.value !== 'contract'))
const list = computed(() => commands(chosen.value))

function clear() {
  search.value = ''
  only.value = ''
  sort.value = 'contract'
}
function pick(name: string) {
  chosen.value = toggle(plugins, chosen.value, name)
}
async function write(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
async function copyOne(name: string) {
  copied.value = (await write(installCommand(name))) ? name : ''
  setTimeout(() => {
    copied.value = ''
  }, 1600)
}
async function copyTray() {
  trayCopied.value = (await write(list.value.join('\n'))) ? 'copied' : 'failed'
  setTimeout(() => {
    trayCopied.value = 'idle'
  }, 2000)
}

</script>

<template>
  <div class="catalog">
    <header class="catalog-hero">
      <p class="catalog-eyebrow">{{ plugins.length }} official plugins · {{ categories.length }} categories</p>
      <h1>Plug in the service.<br><span class="hero-accent">Keep your code.</span></h1>
      <p class="catalog-lead">
        Your modules talk to a contract, so changing the service behind it changes one line. Pick what
        your app needs: <code>tmn add</code> installs it, wires it into <code>src/app.ts</code> and
        adds the environment variables it needs.
      </p>
      <div class="catalog-tools">
        <label class="catalog-search">
          <Search aria-hidden="true" />
          <span class="visually-hidden">Search the plugins</span>
          <input v-model="search" type="search" placeholder="Search: postgres, redis, payments…">
        </label>
        <label class="catalog-sort">
          <span class="visually-hidden">Sort</span>
          <select v-model="sort">
            <option value="contract">By category</option>
            <option value="az">Name A–Z</option>
            <option value="za">Name Z–A</option>
          </select>
        </label>
      </div>
      <div class="catalog-chips" role="group" aria-label="Filter by category">
        <button type="button" :aria-pressed="only === ''" @click="only = ''">
          All <span>{{ plugins.length }}</span>
        </button>
        <button
          v-for="c in categories"
          :key="c.id"
          type="button"
          :aria-pressed="only === c.id"
          :style="{ '--h': c.hue }"
          @click="only = only === c.id ? '' : c.id"
        >
          <i aria-hidden="true" />{{ c.label }} <span>{{ c.count }}</span>
        </button>
        <button v-if="filtered" type="button" class="catalog-clear" @click="clear">Clear</button>
      </div>
    </header>
    <p class="visually-hidden" role="status">{{ matches.length }} plugins shown</p>

    <div v-if="!matches.length" class="catalog-empty">
      <p><strong>No plugin matches your filters.</strong></p>
      <p>
        Try a different word, or <button type="button" @click="clear">clear the filters</button>. Not here?
        <a :href="withBase('/guides/write-a-plugin')">Write your own</a>.
      </p>
    </div>

    <section v-for="group in groups" :key="group.id" class="catalog-group" :style="{ '--h': group.hue }">
      <div class="catalog-group-head">
        <h2>{{ group.label }}</h2>
        <span v-if="group.calls" class="catalog-calls">your code calls <code>{{ group.calls }}</code></span>
      </div>
      <ul class="catalog-grid">
        <li
          v-for="p in group.plugins"
          :key="p.name"
          class="catalog-card"
          :data-chosen="chosen.includes(p.name)"
          :style="{ '--h': hue(p.provides) }"
        >
          <a class="catalog-card-link" :href="withBase(`/reference/plugins/${p.name}`)">
            <PluginTile :name="p.name" :hue="hue(p.provides)" size="lg" />
            <span class="catalog-name">
              <strong>{{ p.name }}</strong>
              <small>{{ p.package }}</small>
            </span>
            <span class="catalog-tag">{{ label(p.provides) }}</span>
          </a>
          <p class="catalog-summary">{{ p.summary }}</p>
          <p v-if="p.needs.length" class="catalog-needs">Needs <code>{{ p.needs.flatMap((n) => meets(p, n)).join(' / ') }}</code></p>
          <div class="catalog-actions">
            <button
              type="button"
              class="catalog-copy"
              :aria-label="`Copy the install command for ${p.name}`"
              @click="copyOne(p.name)"
            >
              <span aria-hidden="true">$</span> <b>{{ installCommand(p.name) }}</b>
              <em aria-hidden="true">
                <Check v-if="copied === p.name" />
                <Copy v-else />
              </em>
            </button>
            <button
              type="button"
              class="catalog-pick"
              :aria-pressed="chosen.includes(p.name)"
              :aria-label="`Use ${p.name} in my stack`"
              :title="chosen.includes(p.name) ? 'In your stack' : 'Add to your stack'"
              @click="pick(p.name)"
            >
              <Check v-if="chosen.includes(p.name)" class="t-icon" aria-hidden="true" />
              <Plus v-else class="t-icon" aria-hidden="true" />
            </button>
          </div>
        </li>
      </ul>
    </section>

    <p class="catalog-credits">
      Service logos are trademarks of their owners, shown to name the service each plugin connects to.
      Icons from <a href="https://simpleicons.org" target="_blank" rel="noreferrer">Simple Icons</a> (CC0);
      the OpenTelemetry logo is CC BY 4.0, © The OpenTelemetry Authors.
    </p>

    <aside v-if="chosen.length" class="catalog-tray" aria-label="Your stack">
      <div class="catalog-tray-head">
        <strong>Your stack · {{ chosen.length }}</strong>
        <span>Run in your app; skip what it already has.</span>
        <button type="button" class="ghost" @click="chosen = []">Clear</button>
        <button type="button" class="primary" @click="copyTray">
          <Check v-if="trayCopied === 'copied'" class="t-icon" aria-hidden="true" />
          <Copy v-else class="t-icon" aria-hidden="true" />
          {{ trayCopied === 'idle' ? 'Copy commands' : trayCopied === 'copied' ? 'Copied' : 'Could not copy' }}
        </button>
      </div>
      <pre><code>{{ list.join('\n') }}</code></pre>
    </aside>
  </div>
</template>
