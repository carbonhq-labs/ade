// `?raw` imports arrive as the file's contents; next.config.ts holds the rule.
declare module "*?raw" {
  const text: string;
  export default text;
}
