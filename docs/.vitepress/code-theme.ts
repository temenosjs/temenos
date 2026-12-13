/**
 * The syntax colours of the site design, for code panels that are dark in both themes. Every colour
 * passes WCAG AA on the panel (`#0E1116`).
 */
const colour = (scope: string[], foreground: string) => ({ scope, settings: { foreground } })

export const codeTheme = {
  name: 'temenos-dark',
  type: 'dark' as const,
  colors: { 'editor.background': '#0e1116', 'editor.foreground': '#e6e8ee' },
  settings: [
    { settings: { foreground: '#e6e8ee', background: '#0e1116' } },
    colour(['comment', 'punctuation.definition.comment'], '#8a93a6'),
    colour(['keyword', 'storage', 'variable.language'], '#8db4ff'),
    // `=`, `?` and friends are punctuation to a reader, not keywords
    colour(['keyword.operator'], '#e6e8ee'),
    colour(['keyword.operator.new', 'keyword.operator.expression'], '#8db4ff'),
    colour(['entity.name.function', 'support.function'], '#9fe3b9'),
    colour(['string', 'punctuation.definition.string'], '#e8b96a'),
    // JSON keys are scoped as strings; they read as names
    colour(['support.type.property-name'], '#8db4ff'),
    colour(['constant.numeric', 'constant.language'], '#f2a2a2'),
  ],
}
