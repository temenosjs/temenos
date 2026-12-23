// Writes ops/prometheus/temenos-rules.yaml, the alert rules of ops/prometheus/temenos-alerts.yml as a
// Prometheus Operator PrometheusRule for Kubernetes (ADR-132). Run: bun scripts/build-prometheus-rule.ts.
// A test checks the file is up to date, so the two never differ.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dir, '..', 'ops', 'prometheus')
export const ALERTS_PATH = join(dir, 'temenos-alerts.yml')
export const RULE_PATH = join(dir, 'temenos-rules.yaml')

/** The PrometheusRule holding the `groups` of `alerts` (the text of temenos-alerts.yml), unchanged. */
export function ruleYaml(alerts: string): string {
  const start = alerts.search(/^groups:\s*$/m)
  if (start < 0) throw new Error('temenos-alerts.yml has no top-level `groups:`')
  const groups = alerts
    .slice(start)
    .replace(/\s+$/, '')
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n')
  return `# Generated from temenos-alerts.yml by scripts/build-prometheus-rule.ts: edit that file, not this one.
#
# The Temenos JS alert rules as a Prometheus Operator PrometheusRule (kube-prometheus-stack and the
# like). Apply it in the namespace of your apps: kubectl apply -n <namespace> -f temenos-rules.yaml.
# Your Prometheus picks it up when its ruleSelector matches the labels below; kube-prometheus-stack's
# default selector wants \`release: <its release name>\`, so add that label if yours does.
# Thresholds are starting points: tune them to your own traffic before you page anyone with them.
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: temenos-alerts
  labels:
    app.kubernetes.io/name: temenos-alerts
    app.kubernetes.io/part-of: temenos
spec:
${groups}
`
}

if (import.meta.main) {
  writeFileSync(RULE_PATH, ruleYaml(readFileSync(ALERTS_PATH, 'utf8')))
  console.log(`wrote ${RULE_PATH}`)
}
