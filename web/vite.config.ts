/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const page = (name: string) => fileURLToPath(new URL(`./${name}.html`, import.meta.url));

export default defineConfig({
  // Relative paths: the site lives under /UEticketingsystem/ on GitHub Pages.
  base: './',
  build: { outDir: 'dist', rollupOptions: { input: { index: page('index'), demo: page('demo') } } },
  test: { environment: 'happy-dom' },
});
