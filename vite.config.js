
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1] || 'browser-strategy-shogi-ai';

export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? `/${repoName}/` : '/',

  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  },

  build: {
    rollupOptions: {
     input: {
      main: resolve(process.cwd(), 'index.html'),
      game: resolve(process.cwd(), 'game.html'),
      aiMatch: resolve(process.cwd(), 'ai-match.html'),
      analysis: resolve(process.cwd(), 'analysis.html')
     }
    }
  }
});
