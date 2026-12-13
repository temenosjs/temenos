import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import '@fontsource-variable/archivo'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './custom.css'
import PageMeta from './PageMeta.vue'

export default {
  extends: DefaultTheme,
  // "Since x.y" and "Copy page for AI": page-meta.ts puts the tag under each page's lead
  enhanceApp({ app }) {
    app.component('PageMeta', PageMeta)
  },
} satisfies Theme
