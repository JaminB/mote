import js from '@eslint/js'
import globals from 'globals'

export default [
  { ignores: ['vendor/**', 'sw.min.js', 'node_modules/**', 'bridge/**', 'dist/**', 'coverage/**'] },
  js.configs.recommended,
  { files: ['js/**/*.js'], languageOptions: { globals: globals.browser } },
  // the service worker is a classic script (it importScripts() WebTorrent's vendored worker)
  { files: ['sw.js'], languageOptions: { sourceType: 'script', globals: globals.serviceworker } },
  { files: ['test/**/*.js', 'scripts/**/*.mjs', '*.config.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } }
]
