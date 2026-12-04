import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

function apiProxy(target?: string) {
  if (!target) return { target: "http://127.0.0.1:3001", ws: true };
  const origin = new URL(target).origin;
  return { target: origin, ws: true, changeOrigin: true, secure: true, headers: { origin } };
}

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // "@/..." is src/, so imports read the same from any folder.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  publicDir: "../../public",
  // Tests (Vitest runs in "test" mode) skip the developer's .env: they call
  // the API at "/api", whatever the local app is pointed to (src/test has no .env).
  envDir: mode === "test" ? "./src/test" : "../..",
  // Feature sheets are CSS Modules: `.room-card` is read as `styles.roomCard`.
  css: { modules: { localsConvention: "camelCaseOnly" } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // API_PROXY=https://app.noxxie.io points the web client at another API
    // (production) without CORS: the proxy presents itself as that site, whose
    // origin the realtime upgrade accepts.
    proxy: { "/api": apiProxy(process.env.API_PROXY) },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        // One chunk per language: only the one in use is downloaded (see `src/i18n/lazyTranslations.ts`).
        manualChunks: id => /\/locales\/(en|es)\//.exec(id)?.[1]?.replace(/^/, "locale-"),
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    restoreMocks: true,
    // Tests read CSS Modules as plain class names (`styles.roomCard` is "room-card").
    alias: [
      { find: /^.+\.module\.css$/, replacement: fileURLToPath(new URL("./src/test/cssModule.ts", import.meta.url)) },
      // Every language loaded up front, so tests switch languages synchronously.
      { find: /^\.\/lazyTranslations$/, replacement: fileURLToPath(new URL("./src/test/eagerTranslations.ts", import.meta.url)) },
    ],
    clearMocks: true,
  },
}));
