// Builds the page of a dashboard into its plugin: one script and one stylesheet, which the plugin serves
// as they are. They are committed, so an app that installs the plugin, its tests and `tmn build` need no
// frontend build. `--check` only says whether they are up to date with the source (a test runs it).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export interface Page {
  /** The folder with `src/app.jsx` and `src/style.css`. */
  readonly here: string
  /** The folder's name under `tools`, for the messages. */
  readonly name: string
  /** What the page is for, in the licence file. */
  readonly what: string
  /** The plugin's folder. */
  readonly plugin: string
  /** Where in the plugin the two files go. */
  readonly out: string
  /** Files outside the folder that the page also uses, as globs from it. */
  readonly shared?: readonly string[]
}

// The font goes along, because a computer without Inter would show another one with other proportions.
// As base64 text: a plugin imports its files as text, so they are in a bundle and a binary too.
const FONT = join(import.meta.dir, 'node_modules/@fontsource-variable/inter')
const FONTS = ['latin', 'latin-ext']

/** Of everything the result depends on: the source, these scripts and the locked versions. */
function fingerprint({ here, shared = [] }: Page): string {
  const globs = [
    'src/**/*',
    'build.ts',
    'package.json',
    '../user-dashboard/build-page.ts',
    ...shared,
  ]
  const files = [...new Set(globs.flatMap((glob) => [...new Bun.Glob(glob).scanSync(here)]))]
    .map((file) => file.replaceAll('\\', '/'))
    .sort()
  const hash = new Bun.CryptoHasher('sha256')
  for (const file of files)
    hash.update(file).update(readFileSync(join(here, file), 'utf8').replaceAll('\r\n', '\n'))
  return hash.digest('hex').slice(0, 16)
}

export async function buildPage(page: Page): Promise<void> {
  const { here, name, what, plugin, out } = page
  const print = fingerprint(page)
  const banner = `/* Built from tools/${name} by \`bun run build:ui\`; do not edit. Source ${print} */\n`

  if (process.argv.includes('--check')) {
    const stale = ['app.js', 'style.css'].filter(
      (name) => !readFileSync(join(out, name), 'utf8').startsWith(banner),
    )
    if (stale.length > 0) {
      console.error(`${stale.join(' and ')} is older than tools/${name}: bun run build:ui`)
      process.exit(1)
    }
    process.exit(0)
  }

  const script = await Bun.build({
    entrypoints: [join(here, 'src/app.jsx')],
    target: 'browser',
    minify: true,
    metafile: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'sonner-styles',
        setup(build) {
          // it adds a style element by itself, which the page's policy refuses; style.css imports the same rules
          build.onLoad({ filter: /sonner[/\\]dist[/\\]index\.mjs$/ }, async ({ path }) => {
            const source = await Bun.file(path).text()
            const contents = source.replace(/^__insertCSS\(.*\);?$/m, '')
            if (contents === source) throw new Error('sonner changed how it adds its styles')
            return { contents, loader: 'js' }
          })
        },
      },
    ],
  })
  const [bundle] = script.outputs
  if (!bundle || !script.metafile) throw new Error('No bundle')

  const temp = mkdtempSync(join(tmpdir(), `${name}-`))
  const css = join(temp, 'style.css')
  const tailwind = Bun.spawnSync(
    ['bunx', 'tailwindcss', '-i', 'src/style.css', '-o', css, '--minify'],
    { cwd: here, stdout: 'inherit', stderr: 'pipe' },
  )
  if (tailwind.exitCode !== 0) throw new Error(tailwind.stderr.toString())

  const wanted = `woff2?v=${manifest(FONT).version}`
  if (!readFileSync(css, 'utf8').includes(wanted))
    throw new Error(`style.css must ask for the font as ${wanted}`)

  writeFileSync(join(out, 'app.js'), `${banner}${await bundle.text()}`)
  writeFileSync(join(out, 'style.css'), `${banner}${readFileSync(css, 'utf8')}`)
  rmSync(temp, { recursive: true })
  for (const letters of FONTS) {
    const file = readFileSync(join(FONT, `files/inter-${letters}-wght-normal.woff2`))
    writeFileSync(join(out, `inter-${letters}.txt`), file.toString('base64'))
  }

  // --- whose code is in there

  const packages = new Map<string, { version: string; license: string; text: string }>()
  for (const input of Object.keys(script.metafile.inputs)) {
    if (!input.includes('node_modules')) continue
    let dir = dirname(join(process.cwd(), input))
    while (!(await Bun.file(join(dir, 'package.json')).exists()) || !manifest(dir).version)
      dir = dirname(dir)
    add(dir)
  }
  for (const name of ['tailwindcss']) add(join(here, 'node_modules', name))
  add(FONT)

  function manifest(dir: string): { name: string; version?: string; license?: string } {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  }

  function add(dir: string) {
    const { name, version = '', license = '' } = manifest(dir)
    if (packages.has(name)) return
    const file = [...new Bun.Glob('{LICENSE,LICENCE,license}*').scanSync(dir)][0]
    packages.set(name, {
      version,
      license,
      text: file ? readFileSync(join(dir, file), 'utf8').trim() : '',
    })
  }

  // packages that share a text share an entry
  const texts = new Map<string, string[]>()
  for (const [name, p] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const key = p.text || `Licence: ${p.license}. The package carries no licence file.`
    texts.set(key, [...(texts.get(key) ?? []), `${name} ${p.version}`])
  }
  const shadcn = `MIT License

Copyright (c) 2023 shadcn

${[...texts.keys()].find((t) => t.startsWith('MIT License') && t.includes('Permission is hereby'))?.replace(/^[\s\S]*?(?=Permission is hereby)/, '')}`
  writeFileSync(
    join(plugin, 'THIRD-PARTY-LICENSES.md'),
    `# Third-party code in this package

${what} is built from these projects. Its components follow shadcn/ui.
Written by \`bun run build:ui\`.

## shadcn/ui

\`\`\`text
${shadcn}
\`\`\`

${[...texts].map(([text, names]) => `## ${names.join(', ')}\n\n\`\`\`text\n${text}\n\`\`\`\n`).join('\n')}`,
  )

  const size = (name: string) => {
    const body = readFileSync(join(out, name))
    return `${name} ${Math.round(body.length / 1024)} kB, ${Math.round(Bun.gzipSync(body).length / 1024)} kB gzipped`
  }
  console.log(`${size('app.js')}\n${size('style.css')}\n${packages.size} packages`)
}
