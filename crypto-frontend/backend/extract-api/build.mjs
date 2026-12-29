import { fileURLToPath } from "node:url";
import { build } from "vite";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
await build({
  configFile: false,
  build: {
    ssr: here("./data-worker.ts"),
    outDir: here("./dist"),
    emptyOutDir: false,
    target: "node22",
    rollupOptions: { output: { entryFileNames: "data-worker.mjs" } },
  },
});
