// Готовность служебного канала СУ-10 для заданий сотрудников «Контур.Фокус» (этап 3): воркер перед применением спрашивает у СУ-10 вживую,
// действует ли допуск сотрудника (kcAdmin.hasAccess, checkSubjectAccess в accessGrants.js). Наличие настроек KC_ADMIN_* — не готовность:
// неверный секрет клиента или нет права view-users дают ответ приёма 202, а воркер потом откладывает задание до исчерпания повторов.
// Поэтому приём (routes/counterpartyFocus.js) спрашивает не «настроено ли», а «прошла ли проба»: kcAdmin.probe() — те же адреса и права, что
// у `identity orgs-sync --check`, — с обязательным шагом user_access (включённый участник группы получает «допуск есть»; ложное «нет» —
// неверный путь или вид ответа — воркер превратил бы в отказ всем подряд).
//
// Состояние: проба при запуске службы и затем не реже раза в okMs. Результат «готов» держится okMs и обновляется в фоне (приём не ждёт: на пробе
// в запросе пользователя — до десятков запросов к СУ-10); «не готов» (проба не прошла, не уложилась в срок или не дошла до шага user_access —
// у группы доступа нет включённого участника) — missMs, и тогда следующий приём сам ждёт новой пробы (одна проба на всех, single-flight):
// приём отвечает 503 OSP_SSO_CHECK_UNAVAILABLE до тела. Пока проба не прошла ни разу, состояние — «не готов». Ответы СУ-10 не журналируются:
// в журнал уходят названия шагов и коды ошибок, смена состояния — одной строкой.
export const READINESS_DEFAULTS = { okMs: 300_000, missMs: 15_000, probeTimeoutMs: 30_000 }

// kcAdmin — createKcAdmin(…) (нужен probe); now — часы (тесты подменяют); okMs / missMs — сроки хранения результата, probeTimeoutMs — общий срок
// пробы (затем «не готов»; начатые запросы Admin API заканчиваются сами — у каждого свой срок).
export function createSsoCheckReadiness({ kcAdmin, log = null, now = Date.now, okMs, missMs, probeTimeoutMs } = {}) {
  const ttl = {
    ok: okMs ?? READINESS_DEFAULTS.okMs,
    miss: missMs ?? READINESS_DEFAULTS.missMs,
    probe: probeTimeoutMs ?? READINESS_DEFAULTS.probeTimeoutMs,
  }
  let state = { at: -Infinity, ok: false }
  let flight = null
  let reported = null // последнее сообщённое в журнал состояние (null — ещё не сообщали)

  async function runProbe() {
    let timer
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ timeout: true }), ttl.probe); timer.unref?.() })
    try {
      const res = await Promise.race([kcAdmin.probe(), timeout])
      if (res?.timeout) return { ok: false, failed: ['timeout'] }
      const steps = Array.isArray(res?.steps) ? res.steps : []
      const failed = steps.filter((s) => !s.ok).map((s) => `${s.step}${s.code ? `:${s.code}` : ''}${s.status ? `/${s.status}` : ''}`)
      // Без шага user_access (в группе доступа нет включённого участника) допуск проверить нечем — не готов.
      if (!steps.some((s) => s.step === 'user_access')) failed.push('user_access:not_run')
      return { ok: res?.ok === true && failed.length === 0, failed }
    } catch (err) {
      return { ok: false, failed: [`probe:${err?.code || 'error'}`] }
    } finally {
      clearTimeout(timer)
    }
  }

  function refresh() {
    flight ||= runProbe().then((r) => {
      state = { at: now(), ok: r.ok }
      if (reported !== r.ok) {
        reported = r.ok
        if (r.ok) log?.info?.({}, 'sso check: служебный канал СУ-10 готов (проба прошла)')
        else log?.warn?.({ failed: r.failed }, 'sso check: служебный канал СУ-10 не готов — приём файлов сотрудников СУ-10 отвечает 503')
      }
      return r.ok
    }).finally(() => { flight = null })
    return flight
  }

  return {
    // → true | false. «Готов» отдаётся сразу, устаревший — с обновлением в фоне; «не готов» устаревает быстрее и ждёт новой пробы.
    async ready() {
      if (typeof kcAdmin?.probe !== 'function') return false
      const age = now() - state.at
      if (state.ok) {
        if (age >= ttl.ok) refresh().catch(() => {})
        return true
      }
      if (age < ttl.miss) return false
      return refresh()
    },
    // Проба при запуске службы: не ждёт ответа, ошибок не бросает.
    start() { if (typeof kcAdmin?.probe === 'function') refresh().catch(() => {}) },
  }
}
