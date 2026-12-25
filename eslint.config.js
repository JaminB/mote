import js from '@eslint/js'
import globals from 'globals'

export default [
  { ignores: ['vendor/**', 'sw.min.js', 'node_modules/**', 'bridge/**', 'dist/**', 'coverage/**'] },
  js.configs.recommended,
  { files: ['js/**/*.js', 'remote/**/*.js', 'docs/**/*.js'], languageOptions: { globals: globals.browser } },
  // the service worker is a classic script (it importScripts() WebTorrent's vendored worker)
  { files: ['sw.js'], languageOptions: { sourceType: 'script', globals: globals.serviceworker } },
  { files: ['test/**/*.js', 'scripts/**/*.mjs', '*.config.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  // plugin code runs in Mote's plugin worker: CommonJS-style modules, the `mote` API object, no DOM (PLUGINS.md)
  { files: ['plugins/*/**/*.js'], languageOptions: { sourceType: 'commonjs', globals: { mote: 'readonly', console: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', TextDecoder: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' } } },
  { files: ['plugins/*/test/*.mjs'], languageOptions: { globals: { ...globals.node } } }
]
