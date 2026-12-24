---
layout: page
title: Temenos JS
titleTemplate: A backend framework for Bun and Elysia
pageClass: home-page
sidebar: false
aside: false
---

<section class="home-hero">
<div class="hero-grid">
<div class="hero-copy">

<a class="hero-pill" href="./guides/philosophy"><span class="pill-tag">Bun + Elysia</span><span>Why the decisions are made for you</span><IconArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>

<h1>Write the rule.<br><span class="hero-accent">The rest is decided.</span></h1>

<p class="home-lead">Temenos JS is a backend framework with a fixed module structure. Login, roles, validation, typed errors, jobs and an AI kit are already in place, so the code you write is the code only you can write.</p>

<div class="home-start">
<a class="home-button primary" href="./guides/installation">Get started <IconArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>
<a class="home-button" href="./guides/tutorial">Build your first API</a>
<a class="home-button" href="./guides/start">What are you building?</a>
</div>
<div class="home-install">
<InstallBox command="bun add -g temenos" />
<InstallBox command="tmn new library-api" />
</div>
<HomeFacts />

</div>
<div class="hero-code-wrap">
<div class="home-code vp-doc">
<p class="window-bar"><span aria-hidden="true"><i></i><i></i><i></i></span>src/modules/books</p>

::: code-group

```ts [books.routes.ts] include=snippets/tutorial/src/modules/books/books.routes.ts#routes
```

```ts [books.service.ts] include=snippets/tutorial/src/modules/books/books.service.ts#service
```

```ts [books.schema.ts] include=snippets/tutorial/src/modules/books/books.schema.ts#schema
```

```ts [books.test.ts] include=snippets/tutorial/src/modules/books/books.test.ts#test
```

:::

</div>
<p class="home-caption">One module is four files, the same four in every app.</p>
</div>
</div>
</section>

<section class="home-section home-cli">
<div class="home-cli-copy">
<p class="eyebrow">The tmn command line</p>
<h2>Install one command, then let it do the boring part</h2>
<p class="home-sub"><code>tmn</code> creates the app, adds a module in the right place, wires in a plugin and writes the migration. You write the rules; it writes the rest, as plain code you own.</p>
<ul class="home-cli-list">
<li><code>tmn gen resource books</code><span>A table, CRUD routes with roles, and a test, mounted in <code>src/app.ts</code>.</span></li>
<li><code>tmn add stripe</code><span>The package, the <code>.use()</code> and the env variables, shown before anything changes.</span></li>
<li><code>tmn doctor</code><span>Checks the module rules, the versions and <code>/ready</code> before you ship.</span></li>
</ul>
<div class="home-start">
<a class="home-button primary" href="./guides/cli">Learn the CLI <IconArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>
<a class="home-button" href="./reference/cli">Every command, with examples</a>
</div>
</div>
<div class="home-code vp-doc">
<p class="window-bar"><span aria-hidden="true"><i></i><i></i><i></i></span>library-api</p>

::: code-group

```bash [Start an app]
# once: installs the tmn command
bun add -g temenos

# leave the flags out, and it asks for a database, a login, a queue...
tmn new library-api --database none --auth none --queue none --yes --install
cd library-api
cp .env.example .env

# runs it, and restarts when a file changes
tmn dev
```

```bash [Build a feature]
# a table, CRUD routes and a test in src/modules/books/
tmn gen resource books

# a module for your own rules, with a typed error and a job
tmn gen module loans
tmn gen error LOAN_OVERDUE --module loans --status 409
tmn gen job send-reminder --module loans

# the tables, in the database
tmn db generate
tmn db migrate
```

```bash [Add a provider]
# mail through Resend: shows the changes, asks, installs
tmn add resend

# rate limits and the cache shared by every instance
tmn add redis

# changed your mind? takes it all out again
tmn remove resend
```

```bash [Check and ship]
tmn test       # every test
tmn routes     # who may call each route
tmn doctor     # module rules, versions, /ready
tmn build --binary
```

:::

</div>
</section>

<section class="home-section">
<p class="eyebrow">Start from your goal</p>
<h2>What are you building?</h2>
<p class="home-sub">Each path gives you the command that creates the app, the plugins to add, the guides to read in order and a finished example. Not sure which plugins you need? <a href="./guides/setup">Choose your setup</a> prints the commands.</p>
<div class="home-paths"><PathChooser /></div>
</section>

<section class="home-section">
<p class="eyebrow">Start here</p>
<h2>From zero to a tested API in four steps</h2>
<p class="home-sub">Read them in order. Each one ends where the next begins.</p>
<ol class="home-path">
<li><a href="./guides/installation"><span class="step">01</span><h3>Install the CLI</h3><p>Install <code>tmn</code> and create an app with it. The app starts with a health check, a test and the files your coding agent reads.</p><span class="go">Installation</span></a></li>
<li><a href="./guides/tutorial"><span class="step">02</span><h3>Your first API</h3><p>Build a small library API with roles, validation, typed errors and a test, in about half an hour.</p><span class="go">Tutorial</span></a></li>
<li><a href="./guides/project-structure"><span class="step">03</span><h3>Learn the layout</h3><p>See where every file lives and why it is the same in every app, so nothing has to be looked for.</p><span class="go">Project structure</span></a></li>
<li><a href="./guides/build-with-ai"><span class="step">04</span><h3>Build with an agent</h3><p>Hand the app to your coding agent. The AGENTS.md, skills and MCP server tell it the rules.</p><span class="go">Build with AI</span></a></li>
</ol>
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
<article class="wide"><span class="icon" aria-hidden="true"><IconFolderTree :stroke-width="1.75" /></span><code>routes · service · schema · test</code><h3>Four files per module</h3><p>The structure is the same in every app, so people and AI agents find things where they expect them. <a href="./guides/project-structure">Project structure</a></p></article>
<article><span class="icon" aria-hidden="true"><IconTriangleAlert :stroke-width="1.75" /></span><code>errors({ … })</code><h3>Typed errors</h3><p>Every error has a stable code and a typed response. Clients branch on the code. <a href="./guides/errors">Errors</a></p></article>
<article><span class="icon" aria-hidden="true"><IconShieldCheck :stroke-width="1.75" /></span><code>createApp()</code><h3>Safe by default</h3><p>Security headers, CSRF checks, rate limits and request size limits are on until you turn them off. <a href="./guides/security">Security</a></p></article>
<article class="wide"><span class="icon" aria-hidden="true"><IconClock :stroke-width="1.75" /></span><code>emit · job · cron</code><h3>Background work that survives</h3><p>Events leave through an outbox after the transaction commits. Jobs retry. Cron runs once across instances. <a href="./guides/events">Events</a></p></article>
<article class="wide"><span class="icon" aria-hidden="true"><IconFlask :stroke-width="1.75" /></span><code>testApp(app)</code><h3>Tests that need no setup</h3><p>Log in as anyone with one call, run against fakes for mail, storage and queues, and roll the database back after each test. <a href="./guides/testing">Testing</a></p></article>
<article><span class="icon" aria-hidden="true"><IconBot :stroke-width="1.75" /></span><code>tmn mcp</code><h3>Built for AI agents</h3><p>An AGENTS.md, skills, llms.txt and an MCP server come with every app. <a href="./guides/build-with-ai">Build with AI</a></p></article>
<article><span class="icon" aria-hidden="true"><IconLayoutDashboard :stroke-width="1.75" /></span><code>/admin/jobs · /admin/users</code><h3>Dashboards in the app</h3><p>See, retry and cancel jobs, and manage users, on pages the app serves itself. No frontend build. <a href="./guides/jobs-dashboard">Job dashboard</a></p></article>
<article class="wide"><span class="icon" aria-hidden="true"><IconBlocks :stroke-width="1.75" /></span><code>notify · audit · webhooks · subscriptions</code><h3>The parts every product needs</h3><p>Notifications by app, email, SMS and push, an audit log saved with each change, outgoing webhooks for your customers, subscriptions on Stripe, Razorpay or Paddle, and feature flags from PostHog or LaunchDarkly. <a href="./guides/path-saas">A SaaS backend</a></p></article>
</div>
</section>

<HomeBenchmarks />

<section class="home-section">
<p class="eyebrow">Providers, not lock-in</p>
<h2>Change the service, keep your code</h2>
<p class="home-sub">Your modules talk to a contract. Add the plugin for the service you use with <code>tmn add</code>. <a href="./reference/plugins">Browse the plugins</a></p>
<ProviderWall />
</section>

<section class="home-band">
<div class="home-band-inner">
<div>
<p class="eyebrow">Get started</p>
<h2>A running app in a minute</h2>
<p>You need Bun 1.2 or newer, and nothing else: add a database and a login when you want them. The new app has a health check, a test and the files your coding agent reads.</p>
<div class="home-start">
<a class="home-button primary" href="./guides/installation">Read the installation guide <IconArrowRight class="t-icon t-arrow" aria-hidden="true" /></a>
</div>
</div>
<div class="vp-doc">

```bash
bun add -g temenos      # the tmn command
tmn new library-api --database none --auth none --queue none --yes --install
cd library-api
cp .env.example .env
tmn dev
```

</div>
</div>
</section>
