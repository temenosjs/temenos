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
  { id: 'rule', name: 'Your rule', from: 'bookService' },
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
        @click="picked = i"
      >
        <span class="explorer-label">{{ r.label }}</span>
        <span class="explorer-line"><b>{{ r.method }}</b> {{ r.path }}</span>
        <span class="explorer-status" :data-ok="r.status < 400">{{ r.status }}</span>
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

    <div class="explorer-answer" aria-live="polite">
      <div class="explorer-head">
        <span>{{ current.who === 'visitor' ? 'Not logged in' : `Logged in: ${current.who}` }}</span>
        <span class="explorer-status" :data-ok="current.status < 400">{{ current.status }}</span>
      </div>
      <div class="explorer-panes">
        <div>
          <h4>Request</h4>
          <pre><code>{{ current.method }} {{ current.path }}<template v-if="current.body">

{{ show(current.body) }}</template></code></pre>
        </div>
        <div>
          <h4>Response</h4>
          <pre><code>{{ show(current.answer) }}</code></pre>
        </div>
      </div>
    </div>
  </div>
</template>
