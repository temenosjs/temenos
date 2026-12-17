<script setup lang="ts">
import { Check, Copy, X } from '@lucide/vue'
import { computed, reactive, ref, watch } from 'vue'
import {
  type Answers,
  commands,
  defaultFor,
  EXTRAS,
  ONE_OF,
  QUESTIONS,
  type SetupQuestion,
  unavailable,
} from './start'

const name = ref('library-api')
const answers = reactive(
  Object.fromEntries(QUESTIONS.map((q) => [q.key, q.default])) as Answers,
)
const extras = ref<string[]>([])

// a choice the database cannot carry falls back to what `tmn new` would pick
watch(
  () => answers.database,
  (database) => {
    for (const q of QUESTIONS.slice(1))
      if (unavailable(q.key, answers[q.key], database)) answers[q.key] = defaultFor(q.key, database)
  },
)

function toggle(plugin: string, group: string) {
  if (extras.value.includes(plugin)) {
    extras.value = extras.value.filter((p) => p !== plugin)
    return
  }
  const others = ONE_OF.includes(group)
    ? EXTRAS.filter((e) => e.group === group).map((e) => e.plugin)
    : []
  extras.value = [...extras.value.filter((p) => !others.includes(p)), plugin]
}

const groups = computed(() => [...new Set(EXTRAS.map((e) => e.group))])
const validName = computed(() => /^[a-z][a-z0-9-]*$/.test(name.value))
const lines = computed(() =>
  commands(validName.value ? name.value : 'my-app', answers, extras.value),
)
const why = (q: SetupQuestion, value: string) => unavailable(q.key, value, answers.database)

const state = ref<'idle' | 'copied' | 'failed'>('idle')
async function copy() {
  try {
    await navigator.clipboard.writeText(lines.value.join('\n'))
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
  <div class="setup-builder my-6 grid gap-5 rounded-card border border-line bg-panel p-4 sm:p-6">
    <label class="grid gap-1.5">
      <span class="text-[13px] font-semibold text-ink">App name</span>
      <input
        v-model.trim="name"
        class="w-full max-w-xs rounded-lg border border-line bg-page px-3 py-2 font-mono text-[13px] text-ink focus-visible:outline-2 focus-visible:outline-brand"
        spellcheck="false"
        autocomplete="off"
        :aria-invalid="!validName"
      >
      <span v-if="!validName" class="text-[12.5px] text-muted">Lower-case letters, digits and <code>-</code>, starting with a letter.</span>
    </label>

    <fieldset v-for="q in QUESTIONS" :key="q.key" class="m-0 grid gap-2 border-0 p-0">
      <legend class="mb-2 p-0 text-[13px] font-semibold text-ink">{{ q.label }}</legend>
      <div class="flex flex-wrap gap-2">
        <label
          v-for="o in q.options"
          :key="o.value"
          :title="why(q, o.value) ? `${o.label} ${why(q, o.value)}` : o.hint"
          class="relative cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] transition-colors has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-45 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand"
          :class="answers[q.key] === o.value ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-page text-ink hover:border-brand'"
        >
          <input v-model="answers[q.key]" class="visually-hidden" type="radio" :name="q.key" :value="o.value" :disabled="!!why(q, o.value)">
          {{ o.label }}
        </label>
      </div>
      <p class="m-0 text-[12.5px] leading-relaxed text-muted">
        {{ q.options.find((o) => o.value === answers[q.key])?.hint }}
      </p>
    </fieldset>

    <fieldset class="m-0 grid gap-3 border-0 p-0">
      <legend class="mb-2 p-0 text-[13px] font-semibold text-ink">Add later with <code>tmn add</code></legend>
      <div v-for="group in groups" :key="group" class="grid gap-1.5 sm:grid-cols-[150px_1fr] sm:items-center">
        <span class="text-[12.5px] text-muted">{{ group }}</span>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="e in EXTRAS.filter((x) => x.group === group)"
            :key="e.plugin"
            type="button"
            :aria-pressed="extras.includes(e.plugin)"
            class="cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-brand"
            :class="extras.includes(e.plugin) ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-page text-ink hover:border-brand'"
            @click="toggle(e.plugin, group)"
          >
            {{ e.label }}
          </button>
        </div>
      </div>
    </fieldset>

    <div class="relative overflow-hidden rounded-lg border border-line bg-code">
      <div class="flex items-center justify-between border-b border-line px-4 py-2">
        <span class="font-mono text-[12px] text-muted">terminal</span>
        <button
          type="button"
          aria-label="Copy the commands"
          :title="state === 'idle' ? 'Copy' : state === 'copied' ? 'Copied' : 'Could not copy'"
          class="grid size-8 cursor-pointer place-items-center rounded-md text-muted transition-colors hover:bg-brand-soft hover:text-brand focus-visible:outline-2 focus-visible:outline-brand"
          @click="copy"
        >
          <Copy v-if="state === 'idle'" :size="15" aria-hidden="true" />
          <Check v-else-if="state === 'copied'" :size="15" class="text-brand" aria-hidden="true" />
          <X v-else :size="15" aria-hidden="true" />
        </button>
      </div>
      <pre class="m-0 overflow-x-auto whitespace-pre-wrap break-words bg-transparent px-4 py-3 font-mono text-[12.5px] leading-[1.8] text-ink"><code class="bg-transparent p-0"><template v-for="line in lines" :key="line"><span class="select-none text-muted" aria-hidden="true">$ </span>{{ line }}
</template></code></pre>
      <span class="visually-hidden" role="status">{{ state === 'copied' ? 'Commands copied' : state === 'failed' ? 'Could not copy' : '' }}</span>
    </div>
  </div>
</template>
