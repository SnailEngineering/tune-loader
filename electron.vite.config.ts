import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

const root = import.meta.dirname;
const shared = { '@shared': resolve(root, 'src/shared') };

/**
 * Content-Security-Policy for the renderer (PLAN §3.1). The renderer never talks to the
 * network directly: covers come via jfimg:// and previews via jfaudio:// (both served by main).
 * Dev needs inline scripts and a websocket for React Fast Refresh, so it gets a looser policy.
 */
function cspPlugin(): Plugin {
  const common = [
    "default-src 'self'",
    "img-src 'self' data: jfimg:",
    "media-src 'self' jfaudio:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];
  const prod = [...common, "script-src 'self'", "style-src 'self'", "connect-src 'self'"];
  const dev = [
    ...common,
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' ws://localhost:* http://localhost:*",
  ];
  let isDev = false;
  return {
    name: 'tune-loader-csp',
    configResolved(config) {
      isDev = config.command === 'serve';
    },
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: (isDev ? dev : prod).join('; '),
          },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

export default defineConfig({
  main: {
    // @jellyfin/sdk uses extensionless deep imports that Node's ESM loader can't resolve at
    // runtime, so it is bundled (and tree-shaken) instead of loaded from node_modules.
    plugins: [externalizeDepsPlugin({ exclude: ['@jellyfin/sdk'] })],
    resolve: { alias: shared },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: shared },
    build: {
      rollupOptions: {
        // Sandboxed preloads must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(root, 'src/renderer'),
    resolve: { alias: { ...shared, '@renderer': resolve(root, 'src/renderer/src') } },
    plugins: [react(), cspPlugin()],
  },
});
