import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import '@fontsource-variable/archivo'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './custom.css'
import PageMeta from './PageMeta.vue'

export default {
  extends: DefaultTheme,
  // under the page title: "Since x.y" and "Copy page for AI"
  Layout: () => h(DefaultTheme.Layout, null, { 'doc-before': () => h(PageMeta) }),
}
