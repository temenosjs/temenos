<script setup lang="ts">
import { CornerDownLeft, Search, X } from '@lucide/vue'
import MiniSearch, { type SearchResult } from 'minisearch'
import { useRouter, withBase } from 'vitepress'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { expandTerm } from './search-terms'

/** One entry of docs/public/search-index.json (docs/scripts/search-index.ts). */
interface Entry {
  id: string
  kind: 'Guide' | 'Example' | 'Plugin' | 'API' | 'CLI' | 'Error' | 'Env' | 'Reference'
  title: string
  parent?: string
  text: string
  url: string
}
type Hit = Entry & { terms: string[]; score: number }

/** The tabs over the results, each a set of kinds. */
const SCOPES = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'guides', label: 'Guides', kinds: ['Guide', 'Example'] },
  { id: 'api', label: 'API', kinds: ['API'] },
  { id: 'plugins', label: 'Plugins', kinds: ['Plugin'] },
  { id: 'cli', label: 'CLI', kinds: ['CLI'] },
  { id: 'reference', label: 'Errors and env', kinds: ['Error', 'Env', 'Reference'] },
] as const
type Scope = (typeof SCOPES)[number]['id']

/** What a kind is called on its badge. */
const BADGE: Record<Entry['kind'], string> = {
  Guide: 'Guide',
  Example: 'Example',
  Plugin: 'Plugin',
  API: 'API',
  CLI: 'CLI',
  Error: 'Error code',
  Env: 'Env var',
  Reference: 'Reference',
}

/** Shown before anything is typed: where most people go. */
const START: Pick<Entry, 'kind' | 'title' | 'url'>[] = [
  { kind: 'Guide', title: 'Installation', url: '/guides/installation' },
  { kind: 'Guide', title: 'Your first API', url: '/guides/tutorial' },
  { kind: 'Guide', title: 'Routes', url: '/guides/routes' },
  { kind: 'API', title: 'createApp()', url: '/reference/api/temenos/functions/createApp' },
  { kind: 'CLI', title: 'tmn gen', url: '/reference/cli#tmn-gen' },
  { kind: 'Plugin', title: 'All plugins', url: '/reference/plugins' },
]

// guides answer most questions, so they lead; a whole page ranks over one of its sections
const WEIGHT: Record<Entry['kind'], number> = {
  Guide: 3,
  Example: 1.6,
  Plugin: 2.4,
  API: 1.4,
  CLI: 2.4,
  Error: 2,
  Env: 2,
  Reference: 2,
}

const router = useRouter()
const open = ref(false)
const query = ref('')
const scope = ref<Scope>('all')
const active = ref(0)
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const failed = ref(false)
const index = shallowRef<MiniSearch<Entry>>()
let loading: Promise<void> | undefined

/** Fetched on first use (hover or open), then kept. */
function load() {
  loading ??= fetch(withBase('/search-index.json'))
    .then((r) => r.json() as Promise<Entry[]>)
    .then((entries) => {
      const search = new MiniSearch<Entry>({
        fields: ['title', 'parent', 'text'],
        storeFields: ['kind', 'title', 'parent', 'text', 'url'],
        processTerm: (term) => term.toLowerCase(),
        searchOptions: {
          boost: { title: 6, parent: 1.5, text: 1 },
          prefix: true,
          fuzzy: (term) => (term.length > 4 ? 0.2 : false),
          boostDocument: (_id, _term, stored) => {
            const e = stored as Entry | undefined
            if (!e) return 1
            return WEIGHT[e.kind] * (e.url.includes('#') ? 1 : 1.5)
          },
        },
      })
      search.addAll(entries)
      index.value = search
    })
    .catch(() => {
      failed.value = true
      loading = undefined
    })
  return loading
}

const results = computed<Hit[]>(() => {
  const words = query.value.trim()
  if (!words || !index.value) return []
  const kinds = SCOPES.find((s) => s.id === scope.value)?.kinds
  const found = run(words).filter((r) => !kinds || (kinds as readonly string[]).includes(r.kind))
  return found.slice(0, 50)
})

/** The name a title is about: "createApp()" and "@temenosjs/redis" are "createapp" and "redis". */
const bare = (title: string) => title.toLowerCase().replace(/^@temenosjs\//, '').replace(/\(\)$/, '')

/**
 * Every typed word must match (AND), each through itself or a word it also means (OR): "login
 * test" finds pages about auth and testing. A title that is exactly what was typed comes first.
 */
function run(words: string): Hit[] {
  const search = index.value
  if (!search) return []
  const terms = words.toLowerCase().split(/\s+/).filter(Boolean)
  const found = search.search({
    combineWith: 'AND',
    queries: terms.map((term) => {
      const all = expandTerm(term)
      return { combineWith: 'OR', queries: Array.isArray(all) ? all : [all] }
    }),
  }) as (SearchResult & Entry)[]
  const exact = words.toLowerCase().replace(/\s+/g, ' ')
  return found
    .map((r) => ({ ...r, score: bare(r.title) === exact ? r.score * 4 : r.score }))
    .sort((a, b) => b.score - a.score)
}

/** How many results each tab would show, for its count. */
const counts = computed(() => {
  const words = query.value.trim()
  const out: Partial<Record<Scope, number>> = {}
  if (!words || !index.value) return out
  const all = run(words)
  for (const s of SCOPES)
    out[s.id] = s.kinds ? all.filter((r) => (s.kinds as readonly string[]).includes(r.kind)).length : all.length
  return out
})

const shown = computed(() => (query.value.trim() ? results.value : START))

watch([query, scope], () => {
  active.value = 0
  list.value?.scrollTo({ top: 0 })
})

async function show() {
  open.value = true
  load()
  await nextTick()
  input.value?.focus()
  input.value?.select()
}
function hide() {
  open.value = false
}

async function go(url: string) {
  hide()
  await router.go(withBase(url))
  // a table filtered by ?q= reads it again (the page may not have changed)
  window.dispatchEvent(new Event('temenos:navigated'))
}

function move(by: number) {
  const n = shown.value.length
  if (!n) return
  active.value = (active.value + by + n) % n
  nextTick(() => list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
}

function onKeys(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') move(1)
  else if (event.key === 'ArrowUp') move(-1)
  else if (event.key === 'Enter') {
    const hit = shown.value[active.value]
    if (hit) go(hit.url)
  } else if (event.key === 'Escape') hide()
  else if (event.key === 'Tab') {
    // Tab moves between the tabs, so the keyboard never leaves the field
    const at = SCOPES.findIndex((s) => s.id === scope.value)
    const next = SCOPES[(at + (event.shiftKey ? -1 : 1) + SCOPES.length) % SCOPES.length]
    if (next) scope.value = next.id
  } else return
  event.preventDefault()
}

/** ⌘K / Ctrl K anywhere, and "/" when not typing. */
function onGlobalKeys(event: KeyboardEvent) {
  const typing = (event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')
  if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    open.value ? hide() : show()
  } else if (event.key === '/' && !typing && !open.value) {
    event.preventDefault()
    show()
  }
}

/** The title with the words that matched in bold. */
function mark(text: string, terms: string[] = []) {
  const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  if (!terms.length) return safe
  const pattern = terms
    .filter((t) => t.length > 1)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  return pattern ? safe.replace(new RegExp(`(${pattern})`, 'gi'), '<mark>$1</mark>') : safe
}

const isMac = ref(true)
onMounted(() => {
  isMac.value = /Mac|iPhone|iPad/.test(navigator.platform)
  window.addEventListener('keydown', onGlobalKeys)
  // build the index while the reader reads, so the first ⌘K answers at once
  if ('requestIdleCallback' in window) window.requestIdleCallback(() => load(), { timeout: 4000 })
  else setTimeout(load, 2000)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeys))

watch(open, (value) => {
  document.documentElement.classList.toggle('t-search-open', value)
})
</script>

<template>
  <button type="button" class="t-search-button" aria-label="Search the docs" @click="show" @pointerenter="load" @focus="load">
    <Search class="t-icon" aria-hidden="true" :stroke-width="2" />
    <span class="label">Search docs</span>
    <span class="keys"><kbd>{{ isMac ? '⌘' : 'Ctrl' }}</kbd><kbd>K</kbd></span>
  </button>

  <Teleport to="body">
    <div v-if="open" class="t-search" role="dialog" aria-modal="true" aria-label="Search the docs" @keydown="onKeys">
      <div class="t-search-backdrop" @click="hide" />
      <div class="t-search-panel">
        <div class="t-search-field">
          <Search class="t-icon" aria-hidden="true" :stroke-width="2" />
          <input
            ref="input"
            v-model="query"
            type="search"
            placeholder="Search guides, API, plugins, commands, error codes…"
            aria-label="Search"
            aria-controls="t-search-results"
            :aria-activedescendant="shown.length ? `t-search-${active}` : undefined"
            autocomplete="off"
            spellcheck="false"
          >
          <button type="button" class="t-search-close" aria-label="Close search" @click="hide">
            <X class="t-icon" aria-hidden="true" :stroke-width="2" />
          </button>
        </div>

        <div class="t-search-scopes" role="tablist" aria-label="What to search">
          <button
            v-for="s in SCOPES"
            :key="s.id"
            type="button"
            role="tab"
            :aria-selected="scope === s.id"
            @click="scope = s.id; input?.focus()"
          >
            {{ s.label }}<span v-if="counts[s.id] !== undefined" class="count">{{ counts[s.id] }}</span>
          </button>
        </div>

        <ul id="t-search-results" ref="list" class="t-search-results" role="listbox">
          <li v-if="!query.trim()" class="t-search-note">Start here</li>
          <li
            v-for="(hit, i) in shown"
            :id="`t-search-${i}`"
            :key="hit.url"
            role="option"
            :aria-selected="i === active"
            @mousemove="active = i"
            @click="go(hit.url)"
          >
            <a :href="withBase(hit.url)" tabindex="-1" @click.prevent>
              <span class="badge" :data-kind="hit.kind">{{ BADGE[hit.kind] }}</span>
              <span class="main">
                <span class="title">
                  <span v-html="mark(hit.title, (hit as Hit).terms)" />
                  <span v-if="(hit as Hit).parent" class="parent">{{ (hit as Hit).parent }}</span>
                </span>
                <span v-if="(hit as Hit).text" class="text">{{ (hit as Hit).text }}</span>
              </span>
              <CornerDownLeft v-if="i === active" class="t-icon enter" aria-hidden="true" :stroke-width="2" />
            </a>
          </li>
          <li v-if="query.trim() && index && !results.length" class="t-search-empty">
            Nothing matches “{{ query.trim() }}”{{ scope !== 'all' ? ' here. Try All.' : '.' }}
          </li>
          <li v-if="query.trim() && !index && !failed" class="t-search-empty">Loading…</li>
          <li v-if="failed" class="t-search-empty">The search index did not load. Try again.</li>
        </ul>

        <div class="t-search-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>Tab</kbd> next tab</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>
