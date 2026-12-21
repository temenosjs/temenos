---
"temenos": minor
"@temenosjs/react-email": minor
---

React Email as a plugin (ADR-147). `tmn add react-email` sets an app up for React Email 6 templates (`react-email`, `react`, `react-dom`, JSX in `tsconfig.json`) and adds the development tool `@temenosjs/react-email`: `tmn dev` serves a preview of every `mailTemplate()` in `src/**/*.mail.tsx` (desktop, mobile, plain text and HTML, props from the schema's `examples` and editable, refreshed on save), and `tmn mail` lists templates or prints one rendered. New `renderMail(template, props)` in `temenos` renders a template exactly as `mail.send` does, for previews and tests.
