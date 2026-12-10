// Vite's `?raw` import gives a file's text; tests read the hand-written Excalidraw fixtures this way.
declare module '*.excalidrawlib?raw' {
  const text: string;
  export default text;
}
