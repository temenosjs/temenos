<script setup lang="ts">
import { ArrowRight, ArrowUpRight } from '@lucide/vue'
import { withBase } from 'vitepress'
import { computed } from 'vue'
import { monogram } from './contracts'
import InstallBox from './InstallBox.vue'
import { data as tools } from './tools.data'

const props = defineProps<{ name: string }>()
const tool = computed(() => tools.find((t) => t.name === props.name))
const source = computed(() => `https://github.com/temenosjs/temenos/tree/main/plugins/${tool.value?.name}`)
</script>

<template>
  <div v-if="tool" class="plugin-header" style="--h: 290">
    <div class="plugin-add">
      <span class="plugin-tile plugin-tile-xl" aria-hidden="true">{{ monogram(tool.name) }}</span>
      <InstallBox :command="`bun run tmn add ${tool.name}`" />
    </div>

    <dl class="plugin-facts">
      <div>
        <dt>Kind</dt>
        <dd>Development tool</dd>
      </div>
      <div>
        <dt>Runs</dt>
        <dd>On your machine only</dd>
      </div>
      <div>
        <dt>Package</dt>
        <dd><code>{{ tool.package }}</code></dd>
      </div>
    </dl>

    <p class="plugin-links">
      <a :href="withBase('/guides/devtools')">Guide<ArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>
      <a :href="source" target="_blank" rel="noreferrer">Source<ArrowUpRight class="t-icon t-arrow-out" aria-hidden="true" /></a>
    </p>
  </div>
</template>
