// `import styles from './ui/style.css' with { type: 'text' }`
declare module '*.css' {
  const source: string
  export default source
}
