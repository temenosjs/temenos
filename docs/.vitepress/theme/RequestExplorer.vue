<script setup lang="ts">
import { computed, ref } from 'vue'
// the same data the test replays against the tutorial app
import requests from '../../snippets/tutorial/home-requests.json'

type Request = (typeof requests)[number] & { stopsAt?: string; skips?: string[]; body?: object }

const gates = [
  { id: 'rate', name: 'Rate limit', from: 'on by default' },
  { id: 'login', name: 'Login', from: 'on by default' },
  { id: 'role', name: 'Role', from: "role: 'admin'" },
  { id: 'validation', name: 'Validation', from: 'body: NewBook' },
  { id: 'rule', name: 'Your rule', from: 'booksService' },
]

const list = requests as Request[]
const picked = ref(list.length - 1)
const current = computed(() => list[picked.value] as Request)

function stateOf(gate: string, index: number) {
  const stop = gates.findIndex((g) => g.id === current.value.stopsAt)
  if (stop !== -1 && index > stop) return 'unreached'
  if (current.value.stopsAt === gate) return 'stopped'
  return current.value.skips?.includes(gate) ? 'skipped' : 'passed'
}
const words = { passed: 'passed', stopped: 'refused', skipped: 'not needed', unreached: 'not reached' }

/** JSON on as few lines as stay readable. */
function show(value: unknown, indent = ''): string {
  const flat = JSON.stringify(value)?.replace(/([{,:])(?=["{[])/g, '$1 ').replace(/}/g, ' }')
  if (flat === undefined || flat.length + indent.length <= 46) return flat ?? ''
  const inner = `${indent}  `
  const rows = Array.isArray(value)
    ? value.map((v) => show(v, inner))
    : Object.entries(value as object).map(([k, v]) => `"${k}": ${show(v, inner)}`)
  const [open, close] = Array.isArray(value) ? ['[', ']'] : ['{', '}']
  return `${open}\n${rows.map((r) => inner + r).join(',\n')}\n${indent}${close}`
}
</script>

<template>
  <div class="explorer">
    <div class="explorer-requests" role="group" aria-label="Pick a request">
      <button
        v-for="(r, i) in list"
        :key="r.label"
        type="button"
        :aria-pressed="i === picked"
        class="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 rounded-[10px] border border-line px-3.5 py-2.5 text-left transition-colors hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-soft focus-visible:outline-2 focus-visible:outline-brand"
        @click="picked = i"
      >
        <span class="text-[13px] font-semibold text-ink">{{ r.label }}</span>
        <span class="row-start-2 font-mono text-[11.5px] text-muted"><b class="font-semibold">{{ r.method }}</b> {{ r.path }}</span>
        <span
          class="row-span-2 self-center font-mono text-[12px] font-semibold"
          :class="r.status < 400 ? 'text-[#17663a] dark:text-[#9fe3b9]' : 'text-[#a32a2a] dark:text-[#f2a2a2]'"
          >{{ r.status }}</span
        >
      </button>
    </div>

    <ol class="gates" aria-label="What the request passes">
      <li v-for="(g, i) in gates" :key="g.id" :data-state="stateOf(g.id, i)">
        <span class="gate-column" aria-hidden="true" />
        <span class="gate-name">{{ g.name }}</span>
        <code class="gate-from">{{ g.from }}</code>
        <span class="gate-state">{{ words[stateOf(g.id, i)] }}</span>
      </li>
    </ol>

    <div class="overflow-hidden rounded-xl border border-[#262b36] bg-[#0e1116] text-[#e6e8ee]" aria-live="polite">
      <div class="flex justify-between border-b border-[#262b36] px-5 py-2.5 text-[12px] text-[#a9b0bf]">
        <span>{{ current.who === 'visitor' ? 'Not logged in' : `Logged in: ${current.who}` }}</span>
        <span
          class="font-mono font-semibold"
          :class="current.status < 400 ? 'text-[#9fe3b9]' : 'text-[#f2a2a2]'"
          >{{ current.status }}</span
        >
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2">
        <div class="px-5 py-4">
          <h4 class="m-0 mb-2.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-[#a9b0bf]">Request</h4>
          <!-- as tall as the longest answer, so picking a request moves nothing -->
          <pre class="m-0 overflow-x-auto font-mono text-[12px] leading-[1.6] sm:min-h-[250px]"><code>{{ current.method }} {{ current.path }}<template v-if="current.body">

{{ show(current.body) }}</template></code></pre>
        </div>
        <div class="border-t border-[#262b36] px-5 py-4 sm:border-l sm:border-t-0">
          <h4 class="m-0 mb-2.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-[#a9b0bf]">Response</h4>
          <pre class="m-0 overflow-x-auto font-mono text-[12px] leading-[1.6] sm:min-h-[250px]"><code>{{ show(current.answer) }}</code></pre>
        </div>
      </div>
    </div>
  </div>
</template>
