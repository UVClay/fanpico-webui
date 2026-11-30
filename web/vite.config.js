import { defineConfig } from "vite";

// FANPICO=http://192.168.1.50 npm run dev   -> proxy API to a real device
// default: proxy to the mock API (npm run mock, port 8088)
const target = process.env.FANPICO || "http://127.0.0.1:8088";

export default defineConfig({
  esbuild: { jsx: "automatic", jsxImportSource: "preact" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsDir: "a",
    target: "es2020",
    cssCodeSplit: false,
    modulePreload: false,
    reportCompressedSize: true,
    rollupOptions: { output: { manualChunks: undefined, entryFileNames: "a/app.js", assetFileNames: "a/[name][extname]" } },
  },
  server: { proxy: { "/api": target, "/status.json": target, "/status.csv": target } },
});
