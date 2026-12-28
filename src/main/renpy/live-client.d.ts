declare module '*.rpy?raw' {
  const source: string;
  export default source;
}
declare module '*.png?inline' {
  const dataUrl: string;
  export default dataUrl;
}
