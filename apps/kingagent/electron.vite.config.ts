import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // Native and heavy runtime modules stay in node_modules.
        external: ["@lydell/node-pty", "electron", "electron-updater"],
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        output: { format: "cjs", entryFileNames: "[name].js" },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    build: {
      // Minified: the UI bundle was ~1.4 MB of readable JavaScript, parsed at every start.
      minify: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
          splash: resolve(__dirname, "src/renderer/splash.html"),
          // The phone / browser page served by the remote server (docs/REMOTE_CONTROL_PLAN.md).
          remote: resolve(__dirname, "src/renderer/remote.html"),
        },
      },
    },
    plugins: [react()],
  },
});
