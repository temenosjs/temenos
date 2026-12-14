import { describe, expect, it } from 'bun:test'
import { refusal, type Surroundings } from '../src/guard'
import { laptop } from './helpers'

const at = (env: Record<string, string>, files: Record<string, string> = {}): Surroundings => ({
  env,
  exists: (path) => path in files,
  read: (path) => files[path],
})

describe('refusal()', () => {
  it('allows a developer laptop', () => {
    expect(refusal(laptop)).toBeUndefined()
    expect(refusal(at({}))).toBeUndefined()
    expect(refusal(at({ CI: 'false' }))).toBeUndefined()
  })

  it('refuses production', () => {
    expect(refusal(at({ NODE_ENV: 'production' }))).toContain('production')
  })

  it('refuses CI', () => {
    for (const name of ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'JENKINS_URL'])
      expect(refusal(at({ [name]: 'true' }))).toContain(name)
  })

  it('refuses containers unless a development container opts in', () => {
    expect(refusal(at({}, { '/.dockerenv': '' }))).toContain('container')
    expect(refusal(at({}, { '/run/.containerenv': '' }))).toContain('container')
    expect(refusal(at({ KUBERNETES_SERVICE_HOST: '10.0.0.1' }))).toContain('container')
    expect(refusal(at({ container: 'podman' }))).toContain('container')
    expect(refusal(at({}, { '/proc/1/cgroup': '0::/kubepods/besteffort/pod1' }))).toContain(
      'kubepods',
    )
    expect(
      refusal(at({ TMN_DEVTOOLS_ALLOW_CONTAINER: '1' }, { '/.dockerenv': '' })),
    ).toBeUndefined()
  })

  it('never lets the container opt-in cover production or CI', () => {
    expect(
      refusal(
        at({ TMN_DEVTOOLS_ALLOW_CONTAINER: '1', NODE_ENV: 'production' }, { '/.dockerenv': '' }),
      ),
    ).toContain('production')
    expect(
      refusal(at({ TMN_DEVTOOLS_ALLOW_CONTAINER: '1', CI: '1' }, { '/.dockerenv': '' })),
    ).toContain('CI')
  })
})
