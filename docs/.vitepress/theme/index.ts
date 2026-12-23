import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './tailwind.css'
import './custom.css'
import './chrome.css'
import './home.css'
import './reference.css'
import './plugins.css'
import './search.css'
import {
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Bot,
  Clock,
  FlaskConical,
  FolderTree,
  LayoutDashboard,
  ShieldCheck,
  TriangleAlert,
} from '@lucide/vue'
import { h } from 'vue'
import BenchmarkBars from './BenchmarkBars.vue'
import BenchmarkParts from './BenchmarkParts.vue'
import DocEyebrow from './DocEyebrow.vue'
import HomeBenchmarks from './HomeBenchmarks.vue'
import HomeFacts from './HomeFacts.vue'
import InstallBox from './InstallBox.vue'
import PageMeta from './PageMeta.vue'
import PathChooser from './PathChooser.vue'
import PluginCatalog from './PluginCatalog.vue'
import PluginFlow from './PluginFlow.vue'
import PluginHeader from './PluginHeader.vue'
import ProviderWall from './ProviderWall.vue'
import RequestExplorer from './RequestExplorer.vue'
import SearchBox from './SearchBox.vue'
import SetupBuilder from './SetupBuilder.vue'
import SidebarLinks from './SidebarLinks.vue'
import TableFilter from './TableFilter.vue'
import ToolCatalog from './ToolCatalog.vue'
import ToolHeader from './ToolHeader.vue'
import VersionPill from './VersionPill.vue'

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      'nav-bar-content-before': () => [h(SearchBox), h(VersionPill)],
      'sidebar-nav-before': () => h(SidebarLinks),
      'doc-before': () => h(DocEyebrow),
    }),
  // "Since x.y" and "Copy page for AI": page-meta.ts puts the tag under each page's lead
  enhanceApp({ app }) {
    app.component('PageMeta', PageMeta)
    app.component('PluginFlow', PluginFlow)
    app.component('PluginHeader', PluginHeader)
    app.component('TableFilter', TableFilter)
    app.component('PluginCatalog', PluginCatalog)
    app.component('ToolCatalog', ToolCatalog)
    app.component('ToolHeader', ToolHeader)
    app.component('InstallBox', InstallBox)
    app.component('HomeFacts', HomeFacts)
    app.component('HomeBenchmarks', HomeBenchmarks)
    app.component('BenchmarkBars', BenchmarkBars)
    app.component('BenchmarkParts', BenchmarkParts)
    app.component('ProviderWall', ProviderWall)
    app.component('RequestExplorer', RequestExplorer)
    app.component('PathChooser', PathChooser)
    app.component('SetupBuilder', SetupBuilder)
    // Lucide icons for markdown pages (index.md); components import their own
    app.component('IconArrowRight', ArrowRight)
    app.component('IconArrowUpRight', ArrowUpRight)
    app.component('IconBlocks', Blocks)
    app.component('IconBot', Bot)
    app.component('IconClock', Clock)
    app.component('IconFlask', FlaskConical)
    app.component('IconFolderTree', FolderTree)
    app.component('IconLayoutDashboard', LayoutDashboard)
    app.component('IconShieldCheck', ShieldCheck)
    app.component('IconTriangleAlert', TriangleAlert)
  },
} satisfies Theme
