import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// The web client lives in client/ and builds to dist/, which the server serves.
export default defineConfig({
    root: 'client',
    publicDir: 'public',
    build: {
        outDir: '../dist',
        emptyOutDir: true,
        chunkSizeWarningLimit: 800, // hls.js alone is ~500 kB
        rollupOptions: {
            input: {
                main: resolve(import.meta.dirname, 'client/index.html'),
                login: resolve(import.meta.dirname, 'client/login.html'),
            },
        },
    },
    // shared/ (code used by both browser and server) sits outside client/
    server: { fs: { allow: ['..'] } },
});
