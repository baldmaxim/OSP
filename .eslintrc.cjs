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
            // Публичный API компонента слоя общих примитивов — только его index.js: shared/ui/<компонент>.
            { group: ['**/shared/ui/*/*'], message: 'Импортируйте компонент через shared/ui/<компонент> (index.js), без глубоких путей.' },
          ],
        }],
      },
    },
    {
      // Слой общих UI-примитивов src/shared — без знаний о предметной области (src/shared/ui/README.md).
      // Правило no-restricted-imports в override ЗАМЕНЯЕТ опции предыдущего, а не сливает их, поэтому запреты Supabase
      // повторены. Override стоит после общего для src/**, иначе для src/shared/** сработал бы тот набор.
      files: ['src/shared/**/*.{js,jsx}'],
      rules: {
        'no-restricted-imports': ['error', {
          patterns: [
            { group: ['@supabase/*'], message: 'Клиент Supabase — только в src/api/. Используйте db, auth, objectPhotos, invokeFunction, subscribeTable из src/api.' },
            { group: ['**/api/supabaseClient', '**/api/supabaseClient.js'], message: 'Клиент напрямую не импортируется — используйте адаптеры из src/api.' },
            {
              group: [
                '**/pages', '**/pages/**', '**/services', '**/services/**', '**/api', '**/api/**',
                '**/contexts', '**/contexts/**', '**/hooks', '**/hooks/**', '**/utils', '**/utils/**',
              ],
              message: 'Слой src/shared не знает о страницах, сервисах, API, контекстах, хуках и утилитах приложения: данные и поведение приходят через props.',
            },
            {
              // Иконки components/icons — временное исключение до переноса иконок в слой (src/shared/ui/README.md).
              // Gitignore-стиль: вложенное из исключённой папки не вернуть, поэтому запрещены прямые потомки components,
              // а затем папка icons возвращается целиком.
              group: ['**/components/*', '!**/components/icons'],
              message: 'Слой src/shared не импортирует прочие компоненты приложения; разрешены только иконки из components/icons (временно).',
            },
          ],
        }],
      },
    },
  ],
}
