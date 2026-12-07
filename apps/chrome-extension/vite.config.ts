import { defineConfig } from "vite-plus";

// Chrome loads the unpacked build from a fixed folder, so file names stay stable.
export default defineConfig({
  plugins: [
    {
      name: "t3-extension-build-id",
      // The worker reloads itself when the folder holds a different build than it runs.
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "build.json",
          source: JSON.stringify({ build: new Date().toISOString() }),
        });
      },
    },
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome125",
    modulePreload: false,
    rollupOptions: {
      input: { background: "src/background.ts", popup: "popup.html" },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "[name].js",
        assetFileNames: "[name][extname]",
      },
    },
  },
});
