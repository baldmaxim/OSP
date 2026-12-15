module.exports = {
  root: true,
  env: { browser: true, es2020: true },
  extends: [
    'eslint:recommended',
    'plugin:react/recommended',
    'plugin:react/jsx-runtime',
    'plugin:react-hooks/recommended',
  ],
  ignorePatterns: ['dist', '.eslintrc.cjs', 'dont push'],
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  settings: { react: { version: '18.3' } },
  plugins: ['react-refresh'],
  rules: {
    'react/jsx-no-target-blank': 'off',
    // Проект на чистом JS без PropTypes/TypeScript — правило только шумит.
    'react/prop-types': 'off',
    // HMR-only хинт; контексты в проекте намеренно держат провайдер + хук + константы в одном файле.
    'react-refresh/only-export-components': 'off',
  },
  overrides: [
    {
      // Свой API (server/osp-api) — Node, не браузер.
      files: ['server/**/*.js'],
      env: { node: true, browser: false, es2022: true },
    },
    {
      // Программа выгрузки на ПК (clients/doc-sync) — Node, без браузера и без сторонних зависимостей.
      files: ['clients/**/*.js'],
      env: { node: true, browser: false, es2022: true },
    },
    {
      // Доступ к серверу — только через адаптеры src/api/ (Р3, migration/PLAN.md).
      files: ['src/**/*.{js,jsx}'],
      excludedFiles: ['src/api/**'],
      rules: {
        'no-restricted-imports': ['error', {
          patterns: [
            { group: ['@supabase/*'], message: 'Клиент Supabase — только в src/api/. Используйте db, auth, objectPhotos, invokeFunction, subscribeTable из src/api.' },
            { group: ['**/api/supabaseClient', '**/api/supabaseClient.js'], message: 'Клиент напрямую не импортируется — используйте адаптеры из src/api.' },
          ],
        }],
      },
    },
  ],
}
