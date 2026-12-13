---
layout: page
title: Temenos
titleTemplate: A backend framework for Bun and Elysia
pageClass: home-page
sidebar: false
aside: false
---

<section class="home-hero">

<p class="eyebrow">For Bun and Elysia</p>

<h1>Write the rule.<br><em>The rest is decided.</em></h1>

<p class="home-lead">Temenos is a backend framework with a fixed module structure. Login, roles, validation, typed errors, jobs and an AI kit are already in place, so the code you write is the code only you can write.</p>

<div class="home-start">
<InstallBox command="bunx temenos new library-api" />
<a class="home-button primary" href="./guides/installation">Get started</a>
<a class="home-button" href="./guides/tutorial">Build your first API</a>
</div>

<div class="home-code vp-doc">
<p class="window-bar"><span aria-hidden="true"><i></i><i></i><i></i></span>src/modules/books</p>

::: code-group

```ts [books.routes.ts] include=snippets/tutorial/books.routes.ts#routes
```

```ts [books.service.ts] include=snippets/tutorial/books.service.ts#service
```

```ts [books.schema.ts] include=snippets/tutorial/books.schema.ts#schema
```

```ts [books.test.ts] include=snippets/tutorial/books.test.ts#test
```

:::

</div>
<p class="home-caption">One module is four files, the same four in every app.</p>

</section>

<section class="home-section">
<p class="eyebrow">One request at a time</p>
<h2>See what your four files already do</h2>
<p class="home-sub">These are the answers of the module above. Pick a request and see where it stops.</p>
<RequestExplorer />
</section>

<section class="home-section">
<p class="eyebrow">What you get</p>
<h2>Decided once, so you do not decide it again</h2>
<div class="home-cards">
<article class="wide"><code>routes · service · schema · test</code><h3>Four files per module</h3><p>The structure is the same in every app, so people and AI agents find things where they expect them. <a href="./guides/project-structure">Project structure</a></p></article>
<article><code>errors({ … })</code><h3>Typed errors</h3><p>Every error has a stable code and a typed response. Clients branch on the code. <a href="./guides/errors">Errors</a></p></article>
<article><code>createApp()</code><h3>Safe by default</h3><p>Security headers, CSRF checks, rate limits and request size limits are on until you turn them off. <a href="./guides/security">Security</a></p></article>
<article class="wide"><code>emit · job · cron</code><h3>Background work that survives</h3><p>Events leave through an outbox after the transaction commits. Jobs retry. Cron runs once across instances. <a href="./guides/events">Events</a></p></article>
<article class="wide"><code>testApp(app)</code><h3>Tests that need no setup</h3><p>Log in as anyone with one call, run against fakes for mail, storage and queues, and roll the database back after each test. <a href="./guides/testing">Testing</a></p></article>
<article><code>tmn mcp</code><h3>Built for AI agents</h3><p>An AGENTS.md, skills, llms.txt and an MCP server come with every app. <a href="./guides/build-with-ai">Build with AI</a></p></article>
</div>
</section>

<section class="home-section">
<p class="eyebrow">Providers, not lock-in</p>
<h2>Change the service, keep your code</h2>
<p class="home-sub">Your modules talk to a contract. Add the plugin for the service you use with <code>tmn add</code>.</p>
<ProviderWall />
</section>

<section class="home-band">
<div class="home-band-inner">
<div>
<p class="eyebrow">Get started</p>
<h2>A running app in one command</h2>
<p>You need Bun 1.2 or newer. The new app has a health check, a test and the files your coding agent reads.</p>
<a class="home-button primary" href="./guides/installation">Read the installation guide</a>
</div>
<div class="vp-doc">

```bash
bunx temenos new library-api
cd library-api
bun install
cp .env.example .env    # then fill in the values it lists
bun run dev
```

</div>
</div>
</section>
