import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const hub = process.env.CROSSTALK_DEV_HUB || "http://127.0.0.1:7420";

export default defineConfig({
  plugins: [react(), {
    name: "native-startup",
    apply: "build",
    // Warm the native-only imports while WebKit parses the page. A browser does
    // not fetch the bridge or these styles, and the hub hashes this inline code.
    transformIndexHtml(html, { bundle }) {
      const entry = Object.values(bundle ?? {}).find(chunk => chunk.type === "chunk" &&
        chunk.facadeModuleId?.endsWith("/src/native/bridge.ts"));
      if (!entry) return html;
      const files = Object.values(bundle ?? {}).filter(chunk => chunk.fileName === entry.fileName ||
        /^assets\/bridge-[\w-]+\.css$/.test(chunk.fileName)).map(chunk => "./" + chunk.fileName);
      const styles: Record<string, string> = {};
      for (const { fileName } of Object.values(bundle ?? {})) {
        const match = /^assets\/(controls|ios|android|macos|windows|gnome)-[\w-]+\.css$/.exec(fileName);
        if (match) styles[match[1]] = "./" + fileName;
      }
      return html.replace("<script>", `<script>
        if (window === window.top && window.crosstalkNative && window.crosstalkNative.protocol >= 1) {
          (function (platform, styles) {
          var urls = ${JSON.stringify(files)};
          var sheet = styles[platform === "linux" ? "gnome" : platform];
          if (typeof sheet === "string" && styles.controls) urls.push(styles.controls, sheet);
          urls.forEach(function (url) {
            var link = document.createElement("link");
            link.rel = url.indexOf("./assets/bridge-") === 0 && url.endsWith(".css")
              ? "stylesheet" : url.endsWith(".css") ? "preload" : "modulepreload";
            link.as = url.endsWith(".css") ? "style" : "script";
            link.crossOrigin = "";
            link.href = url;
            document.head.appendChild(link);
          });
          })(window.crosstalkNative.platform, ${JSON.stringify(styles)});
        }`);
    }
  }],
  base: "./",
  server: {
    port: 5180,
    strictPort: true,
    host: "127.0.0.1",
    // Browser tests (CROSSTALK_WEB_NO_WATCH=1 in playwright.config.ts) hold the tree still: a file saved while the
    // suite runs would reload the page under a test, and from then on the dev server serves the app
    // "/src/store.ts?t=…", so a test's own `import("/src/store.ts")` is a second copy of the store with none of the
    // app's state. Only the test run stops watching; `bun run dev` by hand keeps its live reload.
    watch: process.env.CROSSTALK_WEB_NO_WATCH ? { ignored: ["**/*"] } : undefined,
    proxy: {
      "/api": { target: hub, ws: true, changeOrigin: false },
    },
  },
  // noVNC (the Screen page's viewer) awaits at the top of a module: browsers have had that since 2021.
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          xterm: ["@xterm/xterm", "@xterm/addon-fit"],
          markdown: ["react-markdown", "remark-gfm"],
        },
      },
    },
  },
});
