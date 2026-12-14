import { existsSync, readFileSync } from 'node:fs'

/** What the safeguards look at; tests pass their own. */
export interface Surroundings {
  readonly env: Readonly<Record<string, string | undefined>>
  exists(path: string): boolean
  read(path: string): string | undefined
}

export const realSurroundings: Surroundings = {
  env: process.env,
  exists: (path) => existsSync(path),
  read: (path) => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return undefined
    }
  },
}

/** Variables CI services set (the generic `CI` covers most). */
const CI_VARIABLES = [
  'CI',
  'CONTINUOUS_INTEGRATION',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'BUILDKITE',
  'CIRCLECI',
  'TRAVIS',
  'JENKINS_URL',
  'TEAMCITY_VERSION',
  'TF_BUILD',
  'BITBUCKET_BUILD_NUMBER',
  'CODEBUILD_BUILD_ID',
  'DRONE',
  'SEMAPHORE',
  'APPVEYOR',
]

const on = (value: string | undefined) =>
  value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false'

/** Why this process looks like it runs in a container, or `undefined`. */
export function containerSign(s: Surroundings): string | undefined {
  if (s.exists('/.dockerenv')) return '/.dockerenv exists'
  if (s.exists('/run/.containerenv')) return '/run/.containerenv exists'
  if (on(s.env.KUBERNETES_SERVICE_HOST)) return 'KUBERNETES_SERVICE_HOST is set'
  if (on(s.env.container)) return `container=${s.env.container}`
  const cgroup = s.read('/proc/1/cgroup') ?? ''
  const match = /docker|kubepods|containerd|libpod|lxc/.exec(cgroup)
  if (match) return `/proc/1/cgroup mentions ${match[0]}`
  return undefined
}

/**
 * Why devtools must not run here, or `undefined` when it may: never in production, never in CI,
 * never in a container. A development container can opt in with `TMN_DEVTOOLS_ALLOW_CONTAINER=1`;
 * production and CI cannot.
 */
export function refusal(s: Surroundings = realSurroundings): string | undefined {
  if (s.env.NODE_ENV === 'production')
    return 'NODE_ENV is production. devtools only runs in development.'
  const ci = CI_VARIABLES.find((name) => on(s.env[name]))
  if (ci) return `this looks like CI (${ci} is set). devtools only runs on a developer's machine.`
  const container = containerSign(s)
  if (container && s.env.TMN_DEVTOOLS_ALLOW_CONTAINER !== '1')
    return `this looks like a container (${container}). devtools refuses to run in containers; in a development container you trust, set TMN_DEVTOOLS_ALLOW_CONTAINER=1.`
  return undefined
}
