<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import { withBase } from 'vitepress'
import BenchmarkBars from './BenchmarkBars.vue'
import { data } from './benchmarks.data'

type Suite = 'production' | 'basics'
const rps = (suite: Suite, route: string, variant: string) =>
  data[suite].find((r) => r.name === route)?.results.find((v) => v.name === variant)?.rps ?? 0
/** Two digits that count: 8,377 is measured, 8,400 is what the text says. */
const about = (value: number) => Number(value.toPrecision(2)).toLocaleString('en-US')
/** How many times the speed of `other` Temenos JS has on the route with one row. */
const ahead = (other: string) =>
  (rps('production', 'book', 'temenos') / rps('production', 'book', other)).toFixed(1)
const byHand = (rps('production', 'me', 'bun') / rps('production', 'me', 'temenos')).toFixed(1)
</script>

<template>
  <section class="home-section grid grid-cols-1 items-center gap-10 min-[960px]:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] min-[960px]:gap-14">
    <div>
      <p class="eyebrow">What it costs</p>
      <h2>Measured, with production features on</h2>
      <p class="home-sub">
        One processor core answers about {{ about(rps('production', 'book', 'temenos')) }} requests a
        second, each with a login, a rate limit in Redis, metrics, a log line and a row from Postgres.
      </p>
      <p class="home-sub">
        With the same work in each, that is {{ ahead('express') }} times Express, {{ ahead('nest') }} times NestJS
        and {{ ahead('fastify') }} times Fastify. Those run on Node.js, and Temenos JS on Bun.
      </p>
      <p class="home-sub">
        Not everything is slower than Temenos JS. For a small answer without a query, plain Bun with the
        same features written by hand is {{ byHand }} times as fast. With nothing else on, Fastify, Hono and
        Elysia are faster too.
      </p>
      <div class="home-start mt-7 justify-start!">
        <a class="home-button primary" :href="withBase('/guides/benchmarks')">See the benchmarks <ArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>
        <a class="home-button" :href="withBase('/guides/benchmarks#why-the-numbers-come-out-this-way')">Where the time goes</a>
      </div>
    </div>
    <BenchmarkBars suite="production" route="book" />
  </section>
</template>
