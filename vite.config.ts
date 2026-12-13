import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import fs from "node:fs";
import { gzipSync } from "node:zlib";

function bundleMetrics(): Plugin {
  return {
    name: "bundle-metrics",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const chunks = Object.values(bundle).filter((item) => item.type === "chunk").map((chunk) => ({
          fileName: chunk.fileName,
          bytes: Buffer.byteLength(chunk.code),
          gzipBytes: gzipSync(chunk.code).length,
          imports: chunk.imports,
          dynamicImports: chunk.dynamicImports,
          isEntry: chunk.isEntry,
          modules: Object.keys(chunk.modules).map((id) => id.startsWith("\0") ? id.replaceAll(__dirname, ".") : path.relative(__dirname, id).replaceAll("\\", "/")),
        }));
        this.emitFile({ type: "asset", fileName: "bundle-report.json", source: JSON.stringify({ chunks }, null, 2) });
      },
    },
  };
}

function localPdfResources(): Plugin {
  const files = new Map<string, string>();
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    const directory = path.resolve(__dirname, "node_modules/pdfjs-dist", folder);
    if (!fs.existsSync(directory)) continue;
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name);
      if (fs.statSync(file).isFile() && !name.startsWith("quickjs")) files.set(`pdfjs/${folder}/${name}`, file);
    }
  }
  return {
    name: "local-pdf-resources",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = (req.url || "").split("?")[0].replace(/^\//, "");
        const file = files.get(name);
        if (!file) return next();
        res.setHeader("Content-Type", name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        res.end(fs.readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: "asset", fileName, source: fs.readFileSync(file) });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), localPdfResources(), bundleMetrics()],
  base: "/",
  optimizeDeps: { include: ["pdfjs-dist/legacy/build/pdf.mjs"] },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  clearScreen: false,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id, { getModuleInfo }) {
          const moduleId = id.replaceAll("\\", "/");

          if (
            moduleId.includes("/node_modules/react/") ||
            moduleId.includes("/node_modules/react-dom/") ||
            moduleId.includes("/node_modules/react-router/") ||
            moduleId.includes("/node_modules/react-router-dom/") ||
            moduleId.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }

          if (moduleId.includes("/node_modules/lucide-react/")) {
            return "icons-vendor";
          }

          if (moduleId.includes("/node_modules/pdfjs-dist/")) {
            return "pdfjs-vendor";
          }

          const apiDomain = moduleId.match(/\/src\/lib\/api\/([^/]+)\.ts$/)?.[1];
          if (apiDomain) return `app-api-${apiDomain}`;

          if (moduleId.endsWith("/src/lib/tauri.ts")) return "app-bridge";

          if (moduleId.includes("/node_modules/@province-city-china/") || moduleId.endsWith("/src/lib/companyReferenceData.js")) return "region-data";

          if (moduleId.includes("/src/lib/")) {
            // Keep the bridge's static dependency graph together without pulling lazy workflows into startup.
            const runtime = new Set<string>();
            const visit = (dependency: string) => {
              if (runtime.has(dependency)) return;
              runtime.add(dependency);
              for (const imported of getModuleInfo(dependency)?.importedIds || []) visit(imported);
            };
            visit(path.resolve(__dirname, "src/lib/tauri.ts").replaceAll("\\", "/"));
            if (runtime.has(id)) return "app-workflows";
          }

          if (moduleId.endsWith("/src/lib/api.ts")) {
            return "app-api";
          }
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
