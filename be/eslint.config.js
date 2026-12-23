import js from '@eslint/js'
import globals from 'globals'

export default [
  { ignores: ['node_modules/', 'storage/'] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      // Express error handlers must take (err, req, res, next) even when they do not use every argument
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_|^next$' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
]
