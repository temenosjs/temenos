<script setup lang="ts">
import { computed } from 'vue'
import { monogram } from './contracts'
import { LOGOS, tileStyle } from './logos'

/** A plugin's tile: its brand logo when there is one, else its monogram, on the contract's hue. */
const props = defineProps<{ name: string; hue: number; size?: 'lg' | 'xl' }>()
const logo = computed(() => LOGOS[props.name])
</script>

<template>
  <span
    class="plugin-tile"
    :class="[logo && 'plugin-logo', size && `plugin-tile-${size}`]"
    :style="tileStyle(name, hue)"
    aria-hidden="true"
  >
    <svg v-if="logo" viewBox="0 0 24 24"><path :d="logo.path" /></svg>
    <template v-else>{{ monogram(name) }}</template>
  </span>
</template>
