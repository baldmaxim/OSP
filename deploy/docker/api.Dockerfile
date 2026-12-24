# Образ своего API портала (server/osp-api). Собирается из корня репозитория (deploy/docker/build.sh):
#
#   docker build -f deploy/docker/api.Dockerfile -t osp-api:<коммит> .
#
# Зависимости — ровно по package-lock.json. Секретов в образе нет: ключи приходят из файла настроек на
# сервере (compose.yml, env_file). Процесс — не от root; файловая система контейнера только на чтение.
FROM node:24-alpine AS deps
WORKDIR /app
COPY server/osp-api/package.json server/osp-api/package-lock.json ./
COPY server/osp-api/vendor ./vendor
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY server/osp-api/package.json ./
COPY server/osp-api/src ./src
# Возможности образа — список через запятую; их читает выкладка (deploy/docker/deploy.sh, нижняя граница возможностей) без запуска
# контейнера и не запускает образ, которому нужной не хватает. Метка, а не файл выпуска: объявление едёт вместе с образом
# (docker save/load, --reuse в build.sh) и не зависит от того, как собран каталог выпуска.
#   counterparty-focus-guard — шлюз /api/db закрывает колонки отчёта «Контур.Фокус» таблицы counterparties
#   (focus_data, focus_report_date, focus_imported_at, ogrn, full_name); прежний образ отдал бы их через select=*.
#   counterparty-focus-guard-2 — то же и для focus_details (расширенные сведения детальной выгрузки, миграция 20270405): образ с одним
#   первым именем этой колонки в protected не знает и отдал бы её через select=focus_details и принял бы запись в неё.
#   counterparty-focus-guard-3 — закрыт обход защиты через адрес запроса («#», «\» в именах колонок, or / and с кавычками и скобками):
#   прежний образ отдаёт так все колонки, включая защищённые.
# Добавлять возможность сюда можно только вместе с кодом, который её обеспечивает.
# Имя защиты — GUARD_CAPABILITY в server/osp-api/src/lib/dbProtectedColumns.js; при исправлении обхода защиты оно меняется (…-3, …-4), а прежние
# имена остаются в метке (правило — deploy/docker/README.md, «Нижняя граница возможностей выпуска»).
LABEL ru.su10.osp.capabilities="counterparty-focus-guard,counterparty-focus-guard-2,counterparty-focus-guard-3"
USER node
EXPOSE 8787
# Жив ли процесс. Готовность зависимостей (/api/ready) проверяет выкладка — deploy/docker/deploy.sh.
# wget из busybox, а не node -e: проверка каждую минуту не должна запускать ещё один Node (40 МБ и 0,1 с процессора).
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "src/server.js"]
