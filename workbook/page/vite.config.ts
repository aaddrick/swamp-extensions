import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// swamp writes .swamp-platform on app init, dev and build
import { swampApp } from "./.swamp-platform/app-sdk/vite.ts";

export default defineConfig({
  // Names without a hash: manifest.yaml and the behavior's `install` list these files.
  build: { rollupOptions: { output: { entryFileNames: "assets/page.js", assetFileNames: "assets/page[extname]" } } },
  plugins: [react(), tailwindcss(), swampApp()],
});
