<script setup lang="ts">
// what happens from `.use(plugin())` to a call in your code, as the plugin guide describes it
const steps = [
  { title: 'Your app', body: 'Adds the plugin with .use() and passes its options.', code: '.use(plugin(options))' },
  {
    title: 'Temenos JS checks it',
    body: 'Reads the Temenos JS version range, the options and the environment variables. A problem stops startup and names it.',
    code: 'temenos · options · env',
  },
  {
    title: 'The plugin provides a contract',
    body: 'In setup it registers its implementation of the contract it lists in provides.',
    code: 'provides: Mail',
  },
  {
    title: 'Your modules use the contract',
    body: 'They call the contract, never the vendor, so swapping the plugin changes one line.',
    code: 'mail.send()',
  },
  {
    title: 'It runs with the app',
    body: 'onStart and onStop follow the app. health feeds /ready, which answers 503 while it fails.',
    code: 'onStart · onStop · health',
  },
]
</script>

<template>
  <ol class="my-6 flex list-none flex-col gap-2 p-0" aria-label="How a plugin fits in">
    <li
      v-for="(s, i) in steps"
      :key="s.title"
      class="m-0 flex items-start gap-3 rounded-[10px] border border-line bg-panel px-3.5 py-3"
    >
      <span class="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full bg-brand-soft text-[11px] font-semibold text-brand">{{ i + 1 }}</span>
      <div class="min-w-0 flex-1">
        <h3 class="m-0 text-[14px] font-semibold leading-snug tracking-normal text-ink">{{ s.title }}</h3>
        <p class="m-0 mt-0.5 text-[13px] leading-[1.55] text-muted">{{ s.body }}</p>
      </div>
      <code class="mt-0.5 hidden flex-none rounded bg-page px-1.5 py-0.5 font-mono text-[11.5px] text-brand sm:inline">{{ s.code }}</code>
    </li>
  </ol>
</template>
