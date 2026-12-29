// Незавершённые загрузки файлов (миграция 20270120, osp_private.s3_upload_intents).
//
// Ссылку на загрузку (PUT в хранилище) служба выдаёт до того, как файл появится в базе: подтверждение (confirm) пишет строку.
// Без учёта загрузку без подтверждения можно повторять бесконечно и забить бакет. Поэтому:
//   • выданный ключ записывается; у пользователя за час — не больше MAX_OPEN незавершённых и MAX_BYTES заявленного;
//   • подтверждение снимает запись;
//   • уборка (cleanup, по такту службы) удаляет объекты, ссылку на которые выдали больше часа назад, а строки файла нет.
//     Удаляются только ключи из этой таблицы — чужие объекты бакета (прежний портал) не трогаются.
//   • записи со служебным пользователем — «.md» заявок ДП/ДС (миграция 20270411: незавершённые загрузки и прежние объекты при
//     замене и удалении) — в пределы пользователя не входят и убираются только на окончательной загрузке базы (finalLoad): на
//     репетиционной копии хранилище общее с рабочим порталом, и уборка удалила бы живые тексты. Так же — прежние и брошенные файлы
//     «ИИ-анализа» (миграция 20270422).
// Таблицы нет (база раньше миграции) — без учёта, как раньше. Служебные операции идут с пропуском (src/lib/db.js).
import { DeleteObjectCommand } from '@aws-sdk/client-s3'

export const INTENT_MAX_OPEN = 20
export const INTENT_MAX_BYTES = 2 * 1024 ** 3
export const INTENT_TTL_MS = 60 * 60 * 1000
// Объект удаляется внутри транзакции, держащей запись, поэтому срок меньше, чем база терпит простой сеанса (10 с).
export const INTENT_DELETE_TIMEOUT_MS = 8000
export const SERVICE_USER_ID = '00000000-0000-0000-0000-000000000000'
const MISSING_TABLE = new Set(['42P01', '3F000'])

export function createUploadIntents({ db }) {
  async function note(s3Key, userId, size) {
    if (!db) return null
    try {
      return await db.write(null, async (tx) => {
        const { rows } = await tx.query(
          `select count(*)::int as n, coalesce(sum(size_bytes), 0)::bigint as bytes from osp_private.s3_upload_intents
            where user_id = $1 and created_at > now() - interval '1 hour' and s3_key <> $2`, [userId, s3Key])
        if (rows[0].n >= INTENT_MAX_OPEN) return 'Слишком много незавершённых загрузок — подождите, пока они закончатся'
        if (Number(rows[0].bytes) + size > INTENT_MAX_BYTES) return 'Слишком большой объём незавершённых загрузок — подождите'
        await tx.query(`insert into osp_private.s3_upload_intents (s3_key, user_id, size_bytes) values ($1, $2, $3)
          on conflict (s3_key) do nothing`, [s3Key, userId, size])
        return null
      })
    } catch (err) {
      if (MISSING_TABLE.has(String(err?.code || ''))) return null
      throw err
    }
  }

  async function drop(s3Key) {
    if (!db) return
    try {
      await db.write(null, (tx) => tx.query('delete from osp_private.s3_upload_intents where s3_key = $1', [s3Key]))
    } catch (err) {
      if (!MISSING_TABLE.has(String(err?.code || ''))) throw err
    }
  }

  return { note, drop }
}

// Уборка: записи старше часа. Ключ стал файлом (строка s3_documents, tender_bid_files, .md заявки или файл «ИИ-анализа») — снимается
// только запись; нет — удаляется и объект. finalLoad — база окончательной загрузки (lib/loadStatus.js): без него записи служебного пользователя
// не берутся вовсе (условие в самом запросе: пропуск в цикле занял бы всю пачку самых старых и остановил уборку остальных).
// → { checked, removed } | { skipped: true }.
export async function cleanupUploadIntents({ db, s3, bucket, log, now = Date.now, batch = 200, finalLoad = false }) {
  if (!db || !s3 || !bucket) return { skipped: true }
  const cutoff = new Date(now() - INTENT_TTL_MS)
  // Условие «ключ стал файлом» для записи i.
  let live
  let rows
  try {
    rows = await db.read(null, async (tx) => {
      // Файлы подрядчика (tender_bid_files, 20270113) — только если таблица есть: иначе запрос не разберётся.
      const { bids, md, ai } = (await tx.query(`select to_regclass('public.tender_bid_files') is not null as bids,
        to_regclass('osp_private.doc_check_file_md') is not null as md,
        to_regclass('osp_private.doc_check_ai_analysis_files') is not null as ai`)).rows[0]
      const bidCheck = bids ? 'or exists (select 1 from public.tender_bid_files b where b.s3_key = i.s3_key)' : ''
      const mdCheck = md ? 'or exists (select 1 from osp_private.doc_check_file_md m where m.s3_key = i.s3_key)' : ''
      const aiCheck = ai ? 'or exists (select 1 from osp_private.doc_check_ai_analysis_files f where f.s3_key = i.s3_key)' : ''
      live = `exists (select 1 from public.s3_documents d where d.s3_key = i.s3_key) ${bidCheck} ${mdCheck} ${aiCheck}`
      return (await tx.query(
        `select i.s3_key, (${live}) as confirmed
           from osp_private.s3_upload_intents i where i.created_at < $1 and ($3 or i.user_id <> $4) order by i.created_at limit $2`,
        [cutoff, batch, finalLoad === true, SERVICE_USER_ID])).rows
    })
  } catch (err) {
    if (MISSING_TABLE.has(String(err?.code || ''))) return { skipped: true }
    throw err
  }
  let removed = 0
  for (const r of rows) {
    if (r.confirmed) {
      await db.write(null, (tx) => tx.query('delete from osp_private.s3_upload_intents where s3_key = $1', [r.s3_key]))
      continue
    }
    // Отбор мог устареть: пока удалялись прежние объекты, загрузку с тем же ключом повторили. Запись снимается, только если она всё
    // ещё просрочена и файла нет, а объект удаляется, пока снятие не зафиксировано: повтор загрузки ждёт и заводит запись заново.
    // Хранилище отказало — откат, запись остаётся до следующего такта. Не уложилось в срок — кончается и весь проход: молчащее
    // хранилище держало бы подключение к базе на всю пачку, а с ним такт службы и её остановку.
    let refused = null
    let signal = null
    try {
      const done = await db.write(null, async (tx) => {
        const { rowCount } = await tx.query(
          `delete from osp_private.s3_upload_intents i where i.s3_key = $1 and i.created_at < $2 and not (${live})`, [r.s3_key, cutoff])
        if (!rowCount) return false
        signal = AbortSignal.timeout(INTENT_DELETE_TIMEOUT_MS)
        try {
          await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: r.s3_key }), { abortSignal: signal })
        } catch (e) {
          refused = e
          throw new Error('osp-api: объект не удалён')
        }
        return true
      })
      if (done) removed += 1
    } catch (err) {
      if (!refused) throw err
      log?.warn({ msg: String(refused?.message || refused).slice(0, 120) }, 's3 upload intent: object not removed')
      if (signal?.aborted) break
    }
  }
  return { checked: rows.length, removed }
}
