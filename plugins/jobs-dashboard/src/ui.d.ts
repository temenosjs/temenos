// `import styles from './ui/style.css' with { type: 'text' }`
declare module '*.css' {
  const source: string
  export default source
}
// `import font from './ui/inter-latin.txt' with { type: 'text' }`
declare module '*.txt' {
  const source: string
  export default source
}
