<script setup lang="ts">
import { ArrowRight, ArrowUpRight } from '@lucide/vue'
import { withBase } from 'vitepress'
import { computed } from 'vue'
import { CONTRACTS } from './contracts'
import InstallBox from './InstallBox.vue'
import PluginTile from './PluginTile.vue'
import { data as plugins } from './plugins.data'
import { meets } from './stack'

const props = defineProps<{ name: string }>()

const plugin = computed(() => plugins.find((p) => p.name === props.name))
const contract = computed(() => CONTRACTS.find((c) => c.id === plugin.value?.provides))
const others = computed(() =>
  plugins.filter((p) => p.provides === plugin.value?.provides && p.name !== props.name),
)
const source = computed(
  () => `https://github.com/temenosjs/temenos/tree/main/plugins/${plugin.value?.name}`,
)
const needs = computed(() => {
  const p = plugin.value
  return p ? p.needs.flatMap((n) => meets(p, n)) : []
})
</script>

<template>
  <div v-if="plugin && contract" class="plugin-header" :style="{ '--h': contract.hue }">
    <div class="plugin-add">
      <PluginTile :name="plugin.name" :hue="contract.hue" size="xl" />
      <InstallBox :command="`bun run tmn add ${plugin.name}`" />
      <p v-if="plugin.needs.length">
        Add <template v-for="(n, i) in needs" :key="n"><template v-if="i"> or </template><a :href="withBase(`/reference/plugins/${n}`)">{{ n }}</a></template> first.
      </p>
    </div>

    <dl class="plugin-facts">
      <div>
        <dt>Provides</dt>
        <dd>{{ contract.label }}</dd>
      </div>
      <div>
        <dt>Your code calls</dt>
        <dd><code>{{ contract.calls }}</code></dd>
      </div>
      <div>
        <dt>Package</dt>
        <dd><code>{{ plugin.package }}</code></dd>
      </div>
    </dl>

    <div v-if="plugin.variables.length" class="plugin-env">
      <p class="plugin-label">Environment</p>
      <ul>
        <li v-for="v in plugin.variables" :key="v.name">
          <code>{{ v.name }}</code><span>{{ v.note }}</span>
        </li>
      </ul>
    </div>

    <p class="plugin-links">
      <a :href="withBase(`/reference/api/${plugin.package}/`)">API reference<ArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>
      <a :href="source" target="_blank" rel="noreferrer">Source<ArrowUpRight class="t-icon t-arrow-out" aria-hidden="true" /></a>
      <template v-if="others.length">
        <span>Or instead:</span>
        <a
          v-for="o in others"
          :key="o.name"
          class="plugin-other"
          :href="withBase(`/reference/plugins/${o.name}`)"
        >{{ o.name }}</a>
      </template>
    </p>
  </div>
</template>
