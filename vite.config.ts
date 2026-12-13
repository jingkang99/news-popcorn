import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Bind to all interfaces so the dev server is reachable from other
    // devices on the LAN (phone/tablet), not just localhost.
    host: '0.0.0.0',
    watch: {
      // Windows: chokidar crashes the dev server (EBUSY) when it tries to
      // watch files that are mid-write or locked by another process —
      // editor temp files (`.xxx.tmpdir/*.tmp`) and archives being copied
      // in (e.g. news-pops.rar). Ignore everything that is not app source
      // and wait for writes to settle before touching a file.
      ignored: [
        '**/*.tmpdir/**',
        '**/*.tmp',
        '**/*.rar',
        '**/*.zip',
        '**/*.7z',
        '**/*.csv',
        '**/*.jsonl',
        '**/*.log',
        'node_modules/**',
        'dist/**',
      ],
      awaitWriteFinish: { stabilityThreshold: 300 },
    },
  },
});
