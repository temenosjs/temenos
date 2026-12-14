<script setup lang="ts">
import { withBase } from 'vitepress'
import { computed, ref } from 'vue'
import { CONTRACTS } from './contracts'
import { data as plugins } from './plugins.data'
import { commands, toggle } from './stack'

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
    : [{ id: 'all', label: 'All plugins', calls: '', plugins: matches.value }],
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

const ring = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'
</script>

<template>
  <div class="mx-auto max-w-[1160px] px-5 pb-24 pt-12 md:px-10">
    <header class="mb-8 max-w-[640px]">
      <p class="mb-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-brand">
        {{ plugins.length }} official plugins
      </p>
      <h1 class="text-[32px] font-semibold leading-[1.15] tracking-[-0.025em] text-ink md:text-[40px]">
        Extend your application.
      </h1>
      <p class="mt-3 text-[15px] leading-relaxed text-muted">
        Discover plugins that add capabilities to your Temenos application. Your modules talk to a
        contract, so changing the service behind it changes one line. Find the integration you need and
        get started in minutes.
      </p>
    </header>

    <div class="mb-4 flex flex-col gap-3 sm:flex-row">
      <label class="relative flex-1">
        <span class="visually-hidden">Search the plugins</span>
        <input
          v-model="search"
          type="search"
          placeholder="Search by name or description: postgres, redis, payments…"
          :class="[
            'h-9 w-full rounded-lg border border-line bg-panel px-3 text-[13px] text-ink placeholder:text-muted hover:border-brand',
            ring,
          ]"
        >
      </label>
      <label class="flex items-center gap-2 text-[13px] text-muted">
        Sort
        <select
          v-model="sort"
          :class="['h-9 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink', ring]"
        >
          <option value="contract">By category</option>
          <option value="az">Name A–Z</option>
          <option value="za">Name Z–A</option>
        </select>
      </label>
      <button
        v-if="filtered"
        type="button"
        :class="['h-9 rounded-lg px-3 text-[13px] font-medium text-brand hover:bg-brand-soft', ring]"
        @click="clear"
      >
        Clear filters
      </button>
    </div>

    <div class="mb-10 flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
      <button
        type="button"
        :aria-pressed="only === ''"
        :class="[
          'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
          only === ''
            ? 'border-transparent bg-brand-soft text-brand'
            : 'border-line text-muted hover:border-brand hover:text-ink',
          ring,
        ]"
        @click="only = ''"
      >
        All <span class="ml-1 opacity-70">{{ plugins.length }}</span>
      </button>
      <button
        v-for="c in categories"
        :key="c.id"
        type="button"
        :aria-pressed="only === c.id"
        :class="[
          'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
          only === c.id
            ? 'border-transparent bg-brand-soft text-brand'
            : 'border-line text-muted hover:border-brand hover:text-ink',
          ring,
        ]"
        @click="only = only === c.id ? '' : c.id"
      >
        {{ c.label }} <span class="ml-1 opacity-70">{{ c.count }}</span>
      </button>
    </div>
    <p class="visually-hidden" role="status">{{ matches.length }} plugins shown</p>

    <div
      v-if="!matches.length"
      class="rounded-xl border border-dashed border-line px-6 py-14 text-center"
    >
      <p class="text-[15px] font-medium text-ink">No plugin matches your filters.</p>
      <p class="mt-1 text-[13px] text-muted">
        Try a different word, or
        <button type="button" class="text-brand underline underline-offset-2" @click="clear">clear the filters</button>.
        Not here? <a class="text-brand underline underline-offset-2" :href="withBase('/guides/write-a-plugin')">Write your own</a>.
      </p>
    </div>

    <section v-for="group in groups" :key="group.id" class="mb-10">
      <div class="mb-3 flex items-baseline gap-3 border-b border-line pb-2">
        <h2 class="m-0 border-0 p-0 text-[15px] font-semibold tracking-normal text-ink">{{ group.label }}</h2>
        <p v-if="group.calls" class="m-0 text-xs text-muted">
          Your code: <code class="font-mono text-[11.5px]">{{ group.calls }}</code>
        </p>
      </div>
      <ul class="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
        <li
          v-for="p in group.plugins"
          :key="p.name"
          :data-chosen="chosen.includes(p.name)"
          :class="[
            'm-0 flex min-h-[188px] flex-col rounded-[10px] border bg-panel p-4 transition-[border-color,transform] duration-150 hover:-translate-y-px hover:border-brand',
            chosen.includes(p.name) ? 'border-brand' : 'border-line',
          ]"
        >
          <div class="mb-1.5 flex items-start justify-between gap-2">
            <h3 class="m-0 text-[14px] font-semibold leading-snug tracking-normal text-ink">
              <a :class="['hover:text-brand', ring]" :href="withBase(`/reference/plugins/${p.name}`)">
                <span class="font-normal text-muted">@temenosjs/</span>{{ p.name }}
              </a>
            </h3>
            <span class="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand">
              {{ label(p.provides) }}
            </span>
          </div>
          <p class="m-0 flex-1 text-[13px] leading-[1.55] text-muted">{{ p.summary }}</p>
          <p v-if="p.needs.length" class="mb-0 mt-2 text-[11px] text-muted">
            Needs <span class="font-mono">{{ p.needs.join(', ') }}</span>
          </p>
          <div
            class="mt-3 flex items-center gap-2 rounded-md border border-line bg-page py-1 pl-2.5 pr-1"
          >
            <code class="min-w-0 flex-1 truncate bg-transparent p-0 font-mono text-[11.5px] text-ink">
              <span class="text-muted" aria-hidden="true">$ </span>{{ installCommand(p.name) }}
            </code>
            <button
              type="button"
              :aria-label="`Copy the install command for ${p.name}`"
              :class="['rounded px-2 py-1 text-[11px] font-medium text-muted hover:bg-panel hover:text-brand', ring]"
              @click="copyOne(p.name)"
            >
              {{ copied === p.name ? 'Copied' : 'Copy' }}
            </button>
          </div>
          <div class="mt-3 flex items-center justify-between text-xs">
            <a :class="['font-medium text-brand hover:underline', ring]" :href="withBase(`/reference/plugins/${p.name}`)">
              Documentation →
            </a>
            <button
              type="button"
              :aria-pressed="chosen.includes(p.name)"
              :aria-label="`Use ${p.name} in my stack`"
              :class="[
                'rounded-md border px-2 py-1 font-medium transition-colors',
                chosen.includes(p.name)
                  ? 'border-transparent bg-brand-soft text-brand'
                  : 'border-line text-muted hover:border-brand hover:text-ink',
                ring,
              ]"
              @click="pick(p.name)"
            >
              {{ chosen.includes(p.name) ? '✓ In your stack' : '+ Add to stack' }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <aside
      v-if="chosen.length"
      class="fixed inset-x-3 bottom-3 z-20 mx-auto max-w-[760px] rounded-xl border border-line bg-panel p-4 shadow-xl"
      aria-label="Your stack"
    >
      <div class="flex flex-wrap items-center gap-3 text-[13px]">
        <strong class="font-semibold text-ink">Your stack · {{ chosen.length }}</strong>
        <span class="hidden text-muted sm:inline">Run in your app; skip what it already has.</span>
        <span class="ml-auto flex gap-2">
          <button type="button" :class="['rounded-md px-2.5 py-1 text-muted hover:text-ink', ring]" @click="chosen = []">
            Clear
          </button>
          <button
            type="button"
            :class="['rounded-md bg-brand px-3 py-1 font-medium text-page hover:opacity-90', ring]"
            @click="copyTray"
          >
            {{ trayCopied === 'idle' ? 'Copy commands' : trayCopied === 'copied' ? 'Copied' : 'Could not copy' }}
          </button>
        </span>
      </div>
      <pre class="mb-0 mt-3 overflow-x-auto rounded-md border border-line bg-page p-3 text-[12px] leading-relaxed"><code class="bg-transparent p-0 font-mono text-ink">{{ list.join('\n') }}</code></pre>
    </aside>
  </div>
</template>
