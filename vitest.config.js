import { defineConfig } from 'vitest/config'

// Coverage is enforced on every module that can run without a browser. The browser-bound
// modules (DOM, WebTorrent, ffmpeg, service worker) are listed in `exclude` on purpose and
// are exercised by the manual/e2e checks described in AGENTS.md and agents/page.md. Adding a file to `exclude`
// needs a reason in the PR.
export default defineConfig({
  test: {
    include: ['test/**/*.test.js', 'plugins/*/test/*.test.mjs'], // each reference plugin carries its own tests
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['js/**/*.js'],
      exclude: ['js/app.js', 'js/ui.js', 'js/engine.js', 'js/bridge.js', 'js/fixaudio.js'],
      reporter: ['text', 'lcov'],
      thresholds: { lines: 95, statements: 95, functions: 90, branches: 85 }
    }
  }
})
