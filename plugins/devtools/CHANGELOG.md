# @temenosjs/devtools

## 0.1.1

### Patch Changes

- Updated dependencies [c7755b8]
- Updated dependencies [ec8055d]
- Updated dependencies [0aec38b]
  - temenos@0.3.0

## 0.1.0

### Minor Changes

- f62823e: First release: a development-only env editor. `tmn env` lists every variable of the app and its plugins (secrets masked), `tmn env set KEY=VALUE` and `tmn env unset KEY` write the gitignored `.env.local` (mode 0600) after checking the value against the app's schema, and `tmn dev` serves an editor page on 127.0.0.1 behind a random URL token, with Host and Origin checks; the app restarts after a change. Refuses to run in production, CI and containers.

### Patch Changes

- Updated dependencies [062b536]
- Updated dependencies [d134faa]
- Updated dependencies [f62823e]
  - temenos@0.2.0
