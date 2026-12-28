import js from '@eslint/js'
import globals from 'globals'
import names from './scripts/lint-names.js'

export default [
  { ignores: ['vendor/**', 'sw.min.js', 'node_modules/**', 'bridge/**', 'dist/**', 'coverage/**', 'android/**'] },
  js.configs.recommended,
  { files: ['js/**/*.js', 'remote/**/*.js', 'docs/**/*.js'], languageOptions: { globals: globals.browser } },
  // a const read above its own line throws when it runs; functions may be used before they stand in the file
  { files: ['js/**/*.js', 'remote/**/*.js', 'docs/**/*.js'], plugins: { names }, rules: { 'no-use-before-define': ['error', { functions: false, classes: false, variables: false }], 'names/called-not-compared': 'error', 'names/ready-before-start': 'error' } },
  // the service worker is a classic script (it importScripts() WebTorrent's vendored worker)
  { files: ['sw.js'], languageOptions: { sourceType: 'script', globals: globals.serviceworker } },
  { files: ['test/**/*.js', 'scripts/**/*.mjs', '*.config.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  // plugin code runs in Mote's plugin worker: CommonJS-style modules, the `mote` API object, no DOM (PLUGINS.md)
  { files: ['plugins/*/**/*.js'], languageOptions: { sourceType: 'commonjs', globals: { mote: 'readonly', console: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', TextDecoder: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' } } },
  { files: ['plugins/*/test/*.mjs'], languageOptions: { globals: { ...globals.node } } }
]
