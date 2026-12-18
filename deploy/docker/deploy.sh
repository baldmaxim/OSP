#!/usr/bin/env bash
# Выкладка портала ОСП на сервере (Docker Compose, проект osp). Запускать от владельца каталога портала:
#
#   bash deploy.sh install <каталог выпуска>   # сверить суммы, загрузить образы, выложить, проверить
#   bash deploy.sh rollback                    # вернуть предыдущий выпуск (его образы уже на сервере)
#   bash deploy.sh status                      # что выложено и отвечает ли
#   bash deploy.sh covers-copy <копия>.covers.csv  # обложки объектов из Supabase — в cloud.ru, журнал сверки
#   bash deploy.sh larix probe | sync [--force] [--target db|supabase]  # договорные расценки из Larix.CPM
#   bash deploy.sh signal probe | sync | accept-held --run <id> --expected-generation <n> --reason <текст>  # сверка договоров с SIGNAL
#   bash deploy.sh docreview backfill-sha256 [--dry-run] [--limit N] | verify-sha256 [--limit N] [--fix]  # SHA-256 файлов выгрузки заявок
#   bash deploy.sh api-restart                 # пересоздать API того же выпуска (перечитать secrets/osp-api.env)
#   bash deploy.sh postgrest-restart           # пересоздать только PostgREST (перечитать secrets/postgrest.env)
#   bash deploy.sh auth-config                 # режим входа, который отдаёт API (/api/auth/config)
#   bash deploy.sh require-capability <имя>    # закрепить возможность образа API как нижнюю границу выпуска (state/required-capabilities)
#
# Каталог выпуска собирает deploy/docker/build.sh на машине сборки; на сервере ничего не собирается.
# Первый раз скрипт запускается из каталога выпуска; после установки он же (и neighbors.sh) лежит в
# каталоге портала: bash /opt/portals/osp/deploy.sh status.
#
# Каталог портала OSP_HOME (/opt/portals/osp) — создаётся один раз при установке (deploy/docker/README.md):
#   server.env                 — OSP_PROXY_NETWORK=<сеть общего nginx сервера>
#   secrets/osp-api.env, secrets/postgrest.env — настройки с ключами, права 600
#   certs/yandex-root.crt      — корневой сертификат базы (не секрет)
#   shared/config.json         — флаги портала (необязателен)
#   state/                     — барьер записи: файл state/db-readonly; нижняя граница возможностей выпуска:
#                                state/required-capabilities (по строке на возможность; пишет require-capability)
#   compose.server.yml         — необязательные правки под этот сервер (добавляются к compose.yml выпуска)
#   releases/<метка>/, current, previous — выложенные выпуски; пишет этот скрипт
#
# Соседи по серверу. Скрипт работает только с проектом Compose «osp» и образами osp-api / osp-web со
# своими метками: общих команд Docker (prune, остановка всех контейнеров, удаление томов) в нём нет,
# общий nginx сервера он не трогает. Новый выпуск не прошёл проверку — возвращается прежний; прежнего
# нет (первая установка) — проект останавливается: непроверенный выпуск не работает.
#
# Нижняя граница возможностей. Образ API объявляет, что он умеет, меткой ru.su10.osp.capabilities (deploy/docker/
# api.Dockerfile; список через запятую). Закреплённая require-capability возможность записывается в
# state/required-capabilities — вне releases/, current и previous, поэтому она переживает выпуски. Выпуск, чей образ API
# не объявляет все возможности границы, не запускается: ни install, ни rollback, ни api-restart / postgrest-restart, ни разовые
# команды (larix, signal, identity, docreview, covers-copy). Автоматический возврат после неуспешной проверки готовности тоже
# не запускает такой прежний выпуск: проект останавливается (закрытый режим) до выкладки совместимого. Граница пуста — проверок
# нет. Проверяется образ, который запустит compose (docker compose config osp-api: release.env, server.env, окружение и
# compose.server.yml), его метка читается docker image inspect — контейнер не запускается. Файл границы читается один раз за
# запуск; он нечитаем, не обычный файл или повреждён — отказ, а не «граница пуста».
set -euo pipefail

OSP_HOME="${OSP_HOME:-/opt/portals/osp}"
PROJECT="${OSP_PROJECT:-osp}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"
HEALTH_TRIES="${HEALTH_TRIES:-45}"
HEALTH_PAUSE="${HEALTH_PAUSE:-2}"

die() { echo "FAIL $*" >&2; exit 1; }
for bin in docker flock sha256sum; do command -v "$bin" >/dev/null || die "нужен $bin"; done

# Отпечаток образа: слои и параметры запуска. Номер образа (.Id) для сверки не годится — он зависит от
# того, как Docker на машине хранит образы, и у машины сборки и сервера может не совпадать при одном и
# том же содержимом. Пустая строка — образа нет.
image_print() {
  local out
  out="$(docker image inspect "$1" --format '{{json .RootFS.Layers}}|{{json .Config.Entrypoint}}|{{json .Config.Cmd}}|{{json .Config.Env}}|{{.Config.User}}|{{.Config.WorkingDir}}|{{.Os}}/{{.Architecture}}' 2>/dev/null)" || return 0
  printf '%s' "$out" | sha256sum | cut -d' ' -f1
}
# Для машины сборки (deploy/docker/build.sh): тот же отпечаток, каталог портала не нужен.
if [ "${1:-}" = fingerprint ]; then
  [ -n "${2:-}" ] || die "укажите образ"
  image_print "$2"
  exit 0
fi

docker compose version >/dev/null 2>&1 || die "нужен docker compose"
[ -d "$OSP_HOME" ] || die "нет каталога портала $OSP_HOME"

exec 9>"$OSP_HOME/.deploy.lock"
flock -n 9 || die "выкладка уже идёт"

release_of() { if [ -L "$OSP_HOME/$1" ]; then basename "$(readlink "$OSP_HOME/$1")"; fi; }
point() { # point <current|previous> <метка> — атомарно
  ln -sfn "releases/$2" "$OSP_HOME/.$1.tmp"
  mv -T "$OSP_HOME/.$1.tmp" "$OSP_HOME/$1"
}
# Только наш проект: имя проекта, каталог и файлы заданы явно.
dc() { # dc <метка> <команда compose…>
  local rel="$OSP_HOME/releases/$1" extra=()
  if [ -f "$OSP_HOME/compose.server.yml" ]; then extra=(-f "$OSP_HOME/compose.server.yml"); fi
  docker compose -p "$PROJECT" --project-directory "$OSP_HOME" -f "$rel/compose.yml" "${extra[@]}" \
    --env-file "$rel/release.env" --env-file "$OSP_HOME/server.env" "${@:2}"
}

# Нижняя граница возможностей выпуска (описание — в шапке). Возможности образа API читаются без запуска контейнера.
CAP_LABEL="ru.su10.osp.capabilities"
FLOOR_FILE="$OSP_HOME/state/required-capabilities"
CAP_RE='^[a-z0-9][a-z0-9-]*$'
FLOOR=()          # возможности границы (load_floor)
FLOOR_LOADED=0    # граница прочитана в этом запуске скрипта: читается один раз, посреди switch_to не перечитывается
FLOOR_WHY=""      # причина, по которой floor_gap отказал

# Читает границу в FLOOR — один раз за запуск скрипта (ниже вызывается сразу после замка, вне условий). Не подоболочка: отказ (die)
# должен остановить скрипт. Файла нет — граница пуста. Файл есть, но это не обычный читаемый файл (каталог, ссылка в никуда,
# нет прав), не читается или повреждён — отказ: ошибка чтения не должна превращаться в «границы нет». Если файла нет, то и каталог
# state/ — если он есть — должен быть доступным каталогом: иначе «файла нет» и «файл не виден» неразличимы.
load_floor() {
  if [ "$FLOOR_LOADED" = 1 ]; then return 0; fi
  local state="$OSP_HOME/state" raw line
  FLOOR=()
  if [ -L "$FLOOR_FILE" ] || [ -e "$FLOOR_FILE" ]; then
    if [ ! -f "$FLOOR_FILE" ] || [ ! -r "$FLOOR_FILE" ]; then
      die "$FLOOR_FILE — не обычный читаемый файл (каталог, ссылка в никуда или нет прав): граница не определена, выкладка остановлена"
    fi
    raw="$(cat -- "$FLOOR_FILE" 2>/dev/null)" || die "не удалось прочитать $FLOOR_FILE: граница не определена, выкладка остановлена"
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line%$'\r'}"
      if [[ "$line" =~ ^[[:space:]]*$ ]]; then continue; fi
      [[ "$line" =~ $CAP_RE ]] || die "повреждён $FLOOR_FILE (строка «$line»): одна возможность на строку, латиница, цифры и дефис"
      FLOOR+=("$line")
    done <<<"$raw"
  elif [ -L "$state" ] || [ -e "$state" ]; then
    if [ ! -d "$state" ] || [ ! -r "$state" ] || [ ! -x "$state" ]; then
      die "$state — не доступный каталог: файл границы не виден, граница не определена, выкладка остановлена"
    fi
  fi
  FLOOR_LOADED=1
}
floor_text() { local c out=""; for c in ${FLOOR[@]+"${FLOOR[@]}"}; do out="${out:+$out, }$c"; done; printf '%s' "$out"; }

# Образ osp-api, который запустит compose для выпуска: тот, что получается после release.env, server.env, окружения и
# compose.server.yml (`config osp-api` — итоговая конфигурация, а не отдельные файлы). Пусто — определить не удалось.
# Вывод `config` — канонический YAML: берётся строка image в блоке службы osp-api. ВНИМАНИЕ: в этом выводе развёрнуты значения
# из env_file (секреты secrets/osp-api.env) — он идёт только в awk, на экран и в журналы не попадает (stderr — в /dev/null).
release_api_image() { # release_api_image <метка>
  dc "$1" config osp-api 2>/dev/null | awk '/^  osp-api:$/ { f = 1; next } /^  [^ ]/ { f = 0 } f && /^    image: / { v = $2; gsub(/"/, "", v); print v }' || true
}
# Возможности, объявленные образом, по строке. Образа на сервере нет — код 1.
image_caps() {
  local raw
  raw="$(docker image inspect "$1" --format "{{index .Config.Labels \"$CAP_LABEL\"}}" 2>/dev/null)" || return 1
  printf '%s\n' "$raw" | tr ', ' '\n\n' | sed '/^$/d'
}
# Образ osp-api выпуска — в API_IMAGE. Не определился или их несколько — код 1 и причина в FLOOR_WHY.
API_IMAGE=""
resolve_api_image() { # resolve_api_image <метка>
  API_IMAGE="$(release_api_image "$1")"
  if [ -z "$API_IMAGE" ] || [[ "$API_IMAGE" == *$'\n'* ]]; then
    API_IMAGE=""
    FLOOR_WHY="не удалось определить образ osp-api выпуска $1 (docker compose config osp-api)"
    return 1
  fi
}
# floor_gap <метка> — 0, если образ API выпуска объявляет все возможности границы (граница пуста — тоже 0, без вызовов docker).
# Иначе 1, а в FLOOR_WHY — чего не хватает. Образ не определился или его нет — недостаточно: граница не открывается по умолчанию.
floor_gap() {
  local ref have cap missing=""
  load_floor
  FLOOR_WHY=""
  [ "${#FLOOR[@]}" -gt 0 ] || return 0
  resolve_api_image "$1" || return 1
  ref="$API_IMAGE"
  if ! have="$(image_caps "$ref")"; then FLOOR_WHY="образа $ref на сервере нет"; return 1; fi
  for cap in "${FLOOR[@]}"; do
    if ! grep -qxF -- "$cap" <<<"$have"; then missing="${missing:+$missing, }$cap"; fi
  done
  if [ -z "$missing" ]; then return 0; fi
  FLOOR_WHY="образ $ref не объявляет возможность: $missing"
  return 1
}
# Перед любым запуском образа выпуска. Отказ — до смены ссылок и до `up`.
require_floor() { # require_floor <метка>
  floor_gap "$1" && return 0
  echo "Выпуск $1 не запускается: $FLOOR_WHY. Нижняя граница возможностей ($(floor_text)) — $FLOOR_FILE; нужен выпуск, который их объявляет." >&2
  return 1
}
# Выпуск current для разовой команды в контейнере API (`run --rm`): его образ должен проходить границу так же, как при запуске службы.
# Результат — в cur (не подоболочка: отказ должен остановить скрипт).
current_for_cli() {
  cur="$(release_of current)"
  [ -n "$cur" ] || die "портал не выложен: сначала bash deploy.sh install <каталог выпуска>"
  require_floor "$cur" || exit 1
}
# Граница читается сразу, до любой команды и вне условий: нечитаемый файл останавливает скрипт, а не «открывает» границу.
load_floor

# Что должно лежать на сервере до выкладки. Значения ключей не читаются и не выводятся.
preflight() {
  local f mode
  [ -f "$OSP_HOME/server.env" ] || die "нет $OSP_HOME/server.env (OSP_PROXY_NETWORK=<сеть общего nginx>)"
  local net
  net="$(grep -m 1 -E '^OSP_PROXY_NETWORK=' "$OSP_HOME/server.env" | cut -d= -f2-)"
  [ -n "$net" ] || die "в server.env не задана OSP_PROXY_NETWORK"
  docker network inspect "$net" >/dev/null 2>&1 || die "сети общего nginx «$net» на сервере нет"
  for f in secrets/osp-api.env secrets/postgrest.env; do
    [ -f "$OSP_HOME/$f" ] || die "нет $OSP_HOME/$f"
    mode="$(stat -c '%a' "$OSP_HOME/$f")"
    [ "$mode" = 600 ] || [ "$mode" = 400 ] || die "$f доступен не только владельцу (права $mode): нужно 600"
  done
  [ -s "$OSP_HOME/certs/yandex-root.crt" ] || die "нет корневого сертификата базы: $OSP_HOME/certs/yandex-root.crt"
  mkdir -p "$OSP_HOME/shared" "$OSP_HOME/state" "$OSP_HOME/releases"
}

# Готовность: API отвечает на /api/ready «ok» (обязательные зависимости проверены с текущими ключами),
# сайт отдаёт version.json, запрос сайта к API проходит. Проверки идут изнутри контейнеров — портов на
# сервере проект не открывает. В выводе готовности только ok / fail / not_configured.
READY_JS='fetch("http://127.0.0.1:8787/api/ready").then(async (r) => { process.stdout.write(await r.text()); process.exit(r.status === 200 ? 0 : 3) }).catch(() => process.exit(4))'
healthy() {
  local tag="$1" i out rc fails=0
  for ((i = 0; i < HEALTH_TRIES; i++)); do
    rc=0; out="$(dc "$tag" exec -T osp-api node -e "$READY_JS" 2>/dev/null)" || rc=$?
    if [ "$rc" = 0 ]; then
      if dc "$tag" exec -T osp-web wget -q -O /dev/null http://127.0.0.1:8080/version.json 2>/dev/null \
        && dc "$tag" exec -T osp-web wget -q -O /dev/null http://127.0.0.1:8080/api/health 2>/dev/null; then
        echo "Готовность: $out"
        return 0
      fi
    elif [ "$rc" = 3 ]; then
      fails=$((fails + 1))
      if [ "$fails" -ge 5 ]; then echo "Готовность: зависимости не отвечают — $out"; return 1; fi
    fi
    sleep "$HEALTH_PAUSE"
  done
  echo "Готовность: службы не ответили за $((HEALTH_TRIES * HEALTH_PAUSE)) с"
  return 1
}


# Журнал службы переживает замену контейнера. Хвост не больше 20 МБ, в каталоге — 10 последних файлов.
# Ошибка сохранения не останавливает выкладку: контейнер всё равно надо заменить.
save_service_logs() {
  local tag="${1:-}" service="${2:-}"
  [ -n "$tag" ] && [ -n "$service" ] || return 0
  case "$service" in
    osp-api|osp-postgrest) ;;
    *) return 0 ;;
  esac
  local dir="$OSP_HOME/logs" out
  mkdir -p "$dir"
  chmod 700 "$dir"
  out="$dir/${service}-$(date -u +%Y%m%d-%H%M%S).log"
  dc "$tag" logs --no-color --tail 50000 "$service" > "$out" 2>&1 || true
  if [ -f "$out" ]; then
    tail -c 20971520 "$out" > "$out.part" && mv -f "$out.part" "$out"
    chmod 600 "$out"
  fi
  local -a old=()
  mapfile -t old < <(find "$dir" -maxdepth 1 -type f -name "${service}-*.log" -printf '%T@ %p\n' | sort -rn | awk 'NR>10 { print $2 }')
  if [ "${#old[@]}" -gt 0 ]; then rm -f -- "${old[@]}"; fi
}

save_api_logs() { save_service_logs "$1" osp-api; }

# Замок сайта (OSP_WEB_GATE в compose выпуска): жетон OSP_WEB_TOKEN — годный и одинаковый в secrets/osp-web.env и
# secrets/osp-api.env, иначе API отвечал бы сайту 403. Значение не читается в вывод и не сравнивается вслух.
web_token_ready() { # web_token_ready <метка>
  local compose="$OSP_HOME/releases/$1/compose.yml" a b
  grep -qE '^[[:space:]]*OSP_WEB_GATE:[[:space:]]*"1"' "$compose" 2>/dev/null || return 0
  a="$(grep -m 1 -E '^OSP_WEB_TOKEN=' "$OSP_HOME/secrets/osp-api.env" 2>/dev/null | cut -d= -f2-)"
  b="$(grep -m 1 -E '^OSP_WEB_TOKEN=' "$OSP_HOME/secrets/osp-web.env" 2>/dev/null | cut -d= -f2-)"
  if [[ "$a" =~ ^[A-Za-z0-9]{32,128}$ ]] && [ "$a" = "$b" ]; then return 0; fi
  echo "Выпуск $1 закрывает API замком сайта, а OSP_WEB_TOKEN не задан или разный в secrets/osp-web.env и secrets/osp-api.env — сначала: bash scripts/deploy-server.sh web-token-init" >&2
  return 1
}

switch_to() { # switch_to <метка>; при отказе — назад на прежнюю
  local target="$1" before prev
  # До смены ссылок и до любого `up`: образ без нужных возможностей не запускается ни при install, ни при rollback.
  require_floor "$target" || return 1
  web_token_ready "$target" || return 1
  before="$(release_of current)"
  save_api_logs "$before"
  point current "$target"
  dc "$target" up -d --remove-orphans
  if healthy "$target"; then
    if [ -n "$before" ] && [ "$before" != "$target" ]; then
      if floor_gap "$before"; then
        point previous "$before"
      else
        # Прежний выпуск границе не удовлетворяет и предыдущим не становится. Ссылка previous остаётся, только если она сама
        # границу проходит и не совпадает с новым current (выпуск не бывает собственным предыдущим); иначе снимается:
        # откатываться на несовместимое всё равно нельзя.
        prev="$(release_of previous || true)"
        if [ -n "$prev" ] && { [ "$prev" = "$target" ] || ! floor_gap "$prev"; }; then rm -f "$OSP_HOME/previous"; fi
      fi
    fi
    echo "OK портал работает: выпуск $target"
    return 0
  fi
  echo "Выпуск $target не прошёл проверку"
  if [ -n "$before" ] && [ "$before" != "$target" ]; then
    if floor_gap "$before"; then
      point current "$before"
      dc "$before" up -d --remove-orphans
      if healthy "$before"; then echo "Возвращён прежний выпуск $before — работает"; else echo "Прежний выпуск $before тоже не отвечает"; fi
    else
      # Закрытый режим: прежний выпуск не удовлетворяет границе — его образ API открыл бы то, что граница закрывает.
      # Не запускаем его: проект останавливается. current возвращается на прежний выпуск (как при обычном возврате:
      # current — то, что выложено до неудачной попытки; previous не меняется), поэтому следующий install совместимого
      # выпуска проходит штатно, а status видит, что current границе не удовлетворяет.
      save_api_logs "$target"
      dc "$target" down
      point current "$before"
      echo "Прежний выпуск $before не запускается: $FLOOR_WHY" >&2
      echo "Закрытый режим: проект остановлен. Нужен совместимый выпуск: bash deploy.sh install <каталог выпуска> (или bash deploy.sh rollback, если предыдущий выпуск совместим); журнал API неудавшегося выпуска сохранён в $OSP_HOME/logs" >&2
      return 1
    fi
  elif [ -z "$before" ]; then
    dc "$target" down
    rm -f "$OSP_HOME/current"
    echo "Прежнего выпуска нет — проект остановлен"
  fi
  echo "Причина — в журналах: docker compose -p $PROJECT logs --tail 50 osp-api osp-postgrest osp-web"
  return 1
}

case "${1:-}" in
  status)
    cur="$(release_of current)"
    [ -n "$cur" ] || { echo "Портал не выложен"; exit 1; }
    echo "Выпуск: $cur; предыдущий: $(release_of previous || true)"
    load_floor
    echo "Нижняя граница возможностей: $([ "${#FLOOR[@]}" -gt 0 ] && floor_text || echo 'не задана')"
    dc "$cur" ps
    # Закрытый режим (или граница поднята вручную): выпуск не удовлетворяет границе — ждать его готовности незачем.
    if ! floor_gap "$cur"; then
      echo "ВНИМАНИЕ выпуск $cur не удовлетворяет нижней границе: $FLOOR_WHY. Проект этим выпуском не запускается — нужен совместимый выпуск: bash deploy.sh install <каталог выпуска> (или bash deploy.sh rollback, если предыдущий выпуск совместим)" >&2
      exit 1
    fi
    healthy "$cur"
    ;;

  api-restart)
    # Окружение (secrets/osp-api.env) читается при создании контейнера: перезапуск без пересоздания его не
    # перечитал бы. Сайт и PostgREST не трогаются; не прошёл проверку — ненулевой выход (откат строки — у
    # вызывающего, scripts/deploy-server.sh auth-mode).
    preflight
    cur="$(release_of current)"
    [ -n "$cur" ] || die "портал не выложен"
    require_floor "$cur" || exit 1
    web_token_ready "$cur" || exit 1
    save_api_logs "$cur"
    dc "$cur" up -d --no-deps --force-recreate osp-api
    healthy "$cur"
    ;;

  postgrest-restart)
    # Срок жизни пула PostgREST читается при создании контейнера. Сайт и API не пересоздаются.
    preflight
    cur="$(release_of current)"
    [ -n "$cur" ] || die "портал не выложен"
    require_floor "$cur" || exit 1
    save_service_logs "$cur" osp-postgrest
    dc "$cur" up -d --no-deps --force-recreate osp-postgrest
    healthy "$cur"
    ;;

  auth-config)
    cur="$(release_of current)"
    [ -n "$cur" ] || die "портал не выложен"
    dc "$cur" exec -T osp-api node -e 'fetch("http://127.0.0.1:8787/api/auth/config").then(async (r) => { process.stdout.write(await r.text()); process.exit(r.ok ? 0 : 3) }).catch(() => process.exit(4))'
    echo
    ;;

  require-capability)
    # Закрепляет возможность образа API как нижнюю границу выпуска: с этого момента install, rollback и автоматический возврат
    # не запускают выпуск, чей образ её не объявляет (state/required-capabilities, вне releases/ и current). Закрепить можно только
    # то, что объявляет ТЕКУЩИЙ выпуск: иначе граница закрыла бы работающий портал. Повтор безопасен: дубля строки нет.
    # Снимать границу команды нет: файл правит владелец вручную, когда возможность больше не нужна (deploy/docker/README.md).
    cap="${2:-}"
    [[ "$cap" =~ $CAP_RE ]] || die "укажите имя возможности: bash deploy.sh require-capability <имя> (латиница, цифры и дефис)"
    cur="$(release_of current)"
    [ -n "$cur" ] || die "портал не выложен: сначала bash deploy.sh install <каталог выпуска>"
    resolve_api_image "$cur" || die "$FLOOR_WHY"
    ref="$API_IMAGE"
    have="$(image_caps "$ref")" || die "образа $ref на сервере нет"
    grep -qxF -- "$cap" <<<"$have" \
      || die "текущий выпуск $cur не объявляет возможность «$cap»: закрепить её нельзя — граница закрыла бы работающий портал. Сначала выложите выпуск, который её объявляет"
    load_floor
    for c in ${FLOOR[@]+"${FLOOR[@]}"}; do
      if [ "$c" = "$cap" ]; then echo "Граница уже содержит «$cap» — без изменений. Нижняя граница возможностей: $(floor_text)"; exit 0; fi
    done
    mkdir -p "$OSP_HOME/state"
    printf '%s\n' ${FLOOR[@]+"${FLOOR[@]}"} "$cap" | LC_ALL=C sort -u > "$OSP_HOME/state/.required-capabilities.tmp"
    chmod 644 "$OSP_HOME/state/.required-capabilities.tmp"
    mv -f "$OSP_HOME/state/.required-capabilities.tmp" "$FLOOR_FILE"
    FLOOR_LOADED=0
    load_floor
    echo "OK закреплена возможность «$cap» (текущий выпуск $cur её объявляет). Нижняя граница возможностей: $(floor_text)"
    prev="$(release_of previous || true)"
    if [ -n "$prev" ] && ! floor_gap "$prev"; then
      echo "ВНИМАНИЕ предыдущий выпуск $prev границе не удовлетворяет ($FLOOR_WHY): bash deploy.sh rollback на него теперь откажет" >&2
    fi
    ;;

  rollback)
    preflight
    prev="$(release_of previous)"
    [ -n "$prev" ] && [ -d "$OSP_HOME/releases/$prev" ] || die "предыдущего выпуска нет"
    switch_to "$prev"
    ;;

  install)
    REL="${2:-}"
    [ -n "$REL" ] && [ -d "$REL" ] || die "укажите каталог выпуска: bash deploy.sh install <каталог>"
    REL="$(cd "$REL" && pwd)"
    preflight
    # Первая установка — только на чистое место. Проект, том или сеть с нашим именем, которых выкладка
    # не создавала, — чужие: управлять ими она не будет.
    if [ -z "$(release_of current)" ]; then
      [ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ] \
        || die "на сервере уже есть контейнеры проекта «$PROJECT», которых эта выкладка не создавала"
      [ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ] && ! docker volume inspect "${PROJECT}_www" >/dev/null 2>&1 \
        || die "на сервере уже есть том проекта «$PROJECT», которого эта выкладка не создавала"
      ! docker network inspect "${PROJECT}_internal" >/dev/null 2>&1 \
        || die "на сервере уже есть сеть «${PROJECT}_internal», которую эта выкладка не создавала"
    fi
    # 1. Выпуск дошёл целиком и без изменений.
    (cd "$REL" && sha256sum --quiet -c SHA256SUMS) || die "контрольные суммы выпуска не совпали — файлы повреждены при переносе"
    TAG="$(grep -m 1 -E '^tag=' "$REL/MANIFEST" | cut -d= -f2)"
    [[ "$TAG" =~ ^[0-9a-f]{12}$ ]] || die "в MANIFEST нет метки выпуска"
    # 2. Образы: загрузить из выпуска (если они в нём есть) и в любом случае сверить отпечатки —
    #    работать будут ровно те образы, что собраны для этого выпуска.
    if [ -f "$REL/images.tar.gz" ]; then
      echo "Загрузка образов выпуска $TAG…"
      docker load -q -i "$REL/images.tar.gz" >/dev/null
    fi
    while read -r _ ref print; do
      got="$(image_print "$ref")"
      [ -n "$got" ] || die "образа $ref на сервере нет"
      [ "$got" = "$print" ] || die "образ $ref на сервере не тот, что в выпуске"
    done < <(grep -E '^image ' "$REL/MANIFEST")
    # 3. Файлы выпуска — в каталог портала (секреты, флаги и состояние не затрагиваются).
    stage="$OSP_HOME/releases/.$TAG.tmp"
    rm -rf "$stage"; mkdir -p "$stage"
    cp "$REL/compose.yml" "$REL/release.env" "$REL/MANIFEST" "$stage/"
    rm -rf "$OSP_HOME/releases/$TAG"
    mv -T "$stage" "$OSP_HOME/releases/$TAG"
    # 4. Переключение с проверкой.
    switch_to "$TAG" || exit 1
    # Скрипты этого выпуска — в каталог портала (заменой файла целиком: выполняемый скрипт не правится).
    for f in deploy.sh neighbors.sh; do
      cp "$REL/$f" "$OSP_HOME/.$f.tmp" && mv -f "$OSP_HOME/.$f.tmp" "$OSP_HOME/$f"
    done
    # 5. Уборка: старые выпуски и ИХ образы (только osp-api / osp-web с метками этих выпусков).
    cur="$(release_of current)"; prev="$(release_of previous)"
    mapfile -t old < <(find "$OSP_HOME/releases" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %f\n' | sort -rn | awk '{print $2}')
    n=0
    for r in "${old[@]}"; do
      n=$((n + 1))
      if [ "$n" -gt "$KEEP_RELEASES" ] && [ "$r" != "$cur" ] && [ "$r" != "$prev" ] && [[ "$r" =~ ^[0-9a-f]{12}$ ]]; then
        rm -rf "${OSP_HOME:?}/releases/$r"
        docker image rm "osp-api:$r" "osp-web:$r" >/dev/null 2>&1 || true
      fi
    done
    ;;

  covers-copy)
    # Обложки объектов из хранилища Supabase — в cloud.ru (covers/<имя>) со сверкой каждого файла обратным
    # скачиванием: server/osp-api/src/covers-copy.js в образе выложенного выпуска, ключи — из настроек
    # портала. Supabase только читается; в cloud.ru только добавляются объекты covers/…, лежащий там другой
    # файл не перезаписывается. Повторный запуск загружает лишь то, чего ещё нет. Список — из копии прода
    # (migration/backup/backup.sh), журнал — для migration/target/load.sh --covers.
    LIST="${2:-}"
    [ -n "$LIST" ] && [ -f "$LIST" ] || die "укажите список обложек копии: bash deploy.sh covers-copy <копия>.covers.csv"
    head -n 1 "$LIST" | grep -qx 'name,size,mimetype,created_at,updated_at' || die "это не список обложек копии (.covers.csv)"
    current_for_cli
    mkdir -p "$OSP_HOME/covers"; chmod 700 "$OSP_HOME/covers"
    journal="$OSP_HOME/covers/journal-$(date -u +%Y%m%d-%H%M%S).json"
    rc=0
    # Список — на стандартный ввод (файл копии закрыт, процесс контейнера его не прочитал бы); журнал — из stdout.
    (umask 077; dc "$cur" run --rm --no-deps -T osp-api node src/covers-copy.js - < "$LIST" > "$journal.tmp") || rc=$?
    if [ "$rc" != 0 ] && [ "$rc" != 4 ]; then
      rm -f -- "$journal.tmp"
      die "копирование обложек не выполнено (код $rc) — в cloud.ru могли остаться только полностью загруженные обложки, журнала нет"
    fi
    mv -f "$journal.tmp" "$journal"
    echo "Журнал: $journal"
    [ "$rc" = 0 ] || { echo "ВНИМАНИЕ не все обложки сверены — причины выше; повторите после устранения" >&2; exit 4; }
    ;;

  larix)
    # Договорные расценки из Larix.CPM — ручные команды server/osp-api/src/larix-cli.js в образе выложенного
    # выпуска, с настройками из secrets/osp-api.env: probe — только чтение (что отдаёт Larix, совпадают ли
    # договоры); sync — внеочередная загрузка (--force — принять ответ, отложенный защитой). Логин, пароль и
    # токен не печатаются. Выход: 0 — готово, 3 — отложено защитой, 4 — сбой.
    case "${2:-}" in probe | sync) ;; *) die "укажите команду: bash deploy.sh larix probe | sync [--force] [--target db|supabase]" ;; esac
    current_for_cli
    dc "$cur" run --rm --no-deps -T osp-api node src/larix-cli.js "${@:2}"
    ;;

  signal)
    # Сверка договоров с папками SIGNAL — ручные команды server/osp-api/src/signal-cli.js в образе выложенного выпуска, с
    # настройками из secrets/osp-api.env (SIGNAL_*): probe — только чтение (токен, число проектов, найден ли корень и сколько
    # в нём папок; названий и путей не печатает); sync — внеочередной обход корней с публикацией по правилам службы;
    # accept-held — принять отложенный защитой прогон (--run <id> --expected-generation <n> --reason <текст>; причина
    # попадает в журнал прогона). Секрет и токен не печатаются. Выход: 0 — готово, 3 — прогон отложен защитой, 4 — сбой.
    case "${2:-}" in probe | sync | accept-held) ;; *) die "укажите команду: bash deploy.sh signal probe | sync | accept-held --run <id> --expected-generation <n> --reason <текст>" ;; esac
    current_for_cli
    dc "$cur" run --rm --no-deps -T osp-api node src/signal-cli.js "${@:2}"
    ;;

  docreview)
    # Пересчёт SHA-256 файлов заявок и записей реестра для выгрузки ДП/ДС — ручные команды server/osp-api/src/doc-review-cli.js в
    # образе выложенного выпуска, с настройками из secrets/osp-api.env (OSP_DB_URL, S3_*): backfill-sha256 — хеш файлов с пустым
    # sha256 (только строки старше часа; --dry-run — числа из базы без обращения к хранилищу; --limit N — не больше N файлов);
    # verify-sha256 — сверка записанных значений с байтами (без --fix только отчёт; --fix — по решению владельца). В отчёте — числа и
    # ID строк, имён файлов и содержимого нет. Выход: 0 — готово, 3 — нужны решения владельца, 4 — сбой или барьер записи, 1 — аргументы.
    case "${2:-}" in backfill-sha256 | verify-sha256) ;; *) die "укажите команду: bash deploy.sh docreview backfill-sha256 [--dry-run] [--limit N] | verify-sha256 [--limit N] [--fix]" ;; esac
    current_for_cli
    dc "$cur" run --rm --no-deps -T osp-api node src/doc-review-cli.js "${@:2}"
    ;;

  identity)
    # Связи учёток с СУ-10 — ручные команды server/osp-api/src/identity-cli.js в образе выложенного выпуска (файлы — через
    # stdin и stdout: secrets/ в контейнер не монтируется). Почта и ФИО — только в выводе export-users; удобнее звать через
    # scripts/deploy-server.sh identity …, он пишет файлы с правами 600. Выход: 0 — готово, 3 — конфликты, 4 — сбой.
    case "${2:-}" in export-users | links-apply | links-report | sync | revoke-sessions | orgs-sync) ;; *) die "укажите команду: bash deploy.sh identity export-users | links-apply [--apply] | links-report | sync [--force] | revoke-sessions --kind keycloak|password | orgs-sync [--check] [--force]" ;; esac
    current_for_cli
    dc "$cur" run --rm --no-deps -T osp-api node src/identity-cli.js "${@:2}"
    ;;

  *)
    echo "Использование: bash deploy.sh install <каталог выпуска> | rollback | status | api-restart | postgrest-restart | auth-config | covers-copy <копия>.covers.csv | larix probe|sync | signal probe|sync|accept-held | identity … | docreview backfill-sha256|verify-sha256 | require-capability <имя>" >&2
    exit 1
    ;;
esac
