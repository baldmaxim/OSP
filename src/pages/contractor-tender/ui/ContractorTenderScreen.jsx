import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import TenderScreen, { deadlineFact, periodFact } from '../../../components/tender-screen/TenderScreen'
import useTenderTabParam from '../../../components/tender-screen/useTenderTabParam'
import { IconUser, IconDocsStack } from '../../../components/icons/ToolbarIcons'
import { IconBulb } from '../../../components/icons/ActionIcons'
import { GuidedTour } from '../../../shared/ui/guided-tour'
import { requestParticipation, setParticipationStatus } from '../../../services/contractorBids'
import { TENDER_MAILBOX, phoneHref } from '../../../utils/siteContacts'
import { toTenderView, CONTRACTOR_TAB_PARAM, PACKAGE_BLOCKS } from '../../../utils/tenderScreenModel'
import {
  isTenderOpen, hasAccess, canOpenOffer, canEditOffer, canJoin, canDecline, isDeclined, offerDisabledReason, headChip, packageSummary,
  offerSummary, packageLink, OFFER_TAB, PACKAGE_TAB,
} from '../model/contractorTenderModel'
import { usePackageBlocks, useTenderFiles, useTenderResult } from '../model/useContractorTenderData'
import { canAutoShowTour, offerTourSteps, packageTourSteps } from '../model/contractorTour'
import useContractorTour from '../model/useContractorTour'
import PackageBlocks from './PackageBlocks'
import PackageZipButton from './PackageZipButton'
import { IconSend } from './icons'
import '../../../components/Tenders.css'
import '../../../components/tender-screen/TenderScreen.css'
import '../../../styles/fonts.css'
import '../../../styles/workUi.css'
// Общее с разделом «Договоры» — строго перед стилями экрана: при равной силе правил решает порядок.
import '../../../components/contractor/CabinetScreen.css'
import './ContractorTender.css'

// Экран тендера подрядчика (кабинет, 12.2026, решение владельца В6; вид — утверждённое превью П2): каркас экрана сотрудника
// (TenderScreen: шапка со сведениями, вкладки-карточки) и две вкладки:
//   • «Тендерный пакет» (по умолчанию) — раскрытые блоки «ВОР», «Рабочая документация», «Документы» (скачиванием, без предпросмотра и
//     веса; свёрнутые вручную запоминаются в браузере по тендеру) и ссылка на пакет отдела; у учётки с регистрации — блоки «ВОР» (отдельным маршрутом) и
//     «Документы», документов s3_documents у неё нет;
//   • «Отправка КП» — рабочее место расценки (BidWorkspace: сводка ВОР и «КП письмом», цены, подтверждение КП, цены снабжения и
//     просмотр счёта; анкета — в «Моей компании») и «Отказаться от участия». Доступна после заявки или приглашения; до этого — недоступная карточка с подсказкой, а прямая
//     ссылка ведёт в пакет (у отклонённой заявки — с объяснением). Завершённый тендер — только чтение. У подавшего заявку — та же
//     строка «Что дальше», что у участника, без жёлтой плашки (решение 24.12.2026 № 8).
// В шапке: статус участия (плашка между № и объектом), срок «до …» и «Участвовать и расценить» (пока заявки нет и идёт приём); у завершённого — итог
// (bid_tender_result): «Вы победили» / «Вы на 2-м месте · победитель дешевле на N %» / «Итоги подводятся» / «Тендер завершён» /
// «Тендер перезапущен».
// Там же на вкладке «Отправка КП» — «Инструкции» (на телефоне вместо кнопки панель шагов), на «Тендерном пакете» — лампочка подсказок
// (GuidedTour: четыре шага и продолжение на «Отправке КП», сами — один раз на браузер, решения 28.12.2026).
// Вкладка — в адресе ?view=package|offer (прежняя ссылка &sub=vor|rd|docs раскрывает свой блок пакета): ?tab= в кабинете занят «Моей компанией». Рабочее место — один
// экземпляр на тендер и организацию: вкладка «Отправка КП» после первого открытия остаётся смонтированной (скрытой), чтобы ввод цен
// и очередь их записи не терялись при переходе в пакет (TenderScreen: keepAlive без sub).
//
// Экран не знает о странице кабинета: тендер и данные «Моей компании» приходят свойствами, изменения — наверх (onTenderChange,
// onSummary, onDeclined). Расценка на сайте (миграция 20261102) обязательна: прежний путь с шаблоном КП (база раньше неё) — у
// страницы. Стили кабинета (.cab-btn, .cab-chip — ContractorCabinetPage.css) подключает страница.

const loadBidWorkspace = () => import('../../../components/contractor/BidWorkspace')
const BidWorkspace = lazy(loadBidWorkspace)

// Сведения подрядчика: те же, что у сотрудника, но «Приём КП» («до …») и «Ответственный инженер» (ФИО целиком и телефон, без почты).
function factColumns(facts) {
  const { responsible, tenderEnd, countdown } = facts
  const tel = phoneHref(responsible.phone)
  return [
    deadlineFact({ label: 'Приём КП', prefix: 'до ', date: tenderEnd, countdown }),
    periodFact(facts),
    {
      key: 'responsible',
      label: 'Ответственный инженер',
      icon: <IconUser size={14} />,
      content: responsible.name
        ? (
          <>
            <span className="tsc-person">{responsible.name}</span>
            {responsible.phone && <> {tel ? <a className="tsc-phone ui-num" href={tel}>{responsible.phone}</a> : <span className="tsc-phone ui-num">{responsible.phone}</span>}</>}
          </>
        )
        : <span className="tsc-muted">не назначен</span>,
    },
  ]
}

// Плашка участия или итога в шапке; рядом — пояснение (разница с победителем, часть работ).
function HeadChip({ chip }) {
  if (!chip) return null
  if (chip.tone === 'none') return <span className="cab-muted ctp-none">{chip.label}</span>
  const cls = { done: 'is-done', wait: 'is-wait', off: 'is-off', win: 'is-win', place: 'is-place' }[chip.tone] || ''
  return (
    <span className="ctp-result" data-chip={chip.tone}>
      <span className={`cab-chip ${cls}`}>{chip.label}</span>
      {chip.note && <small>{chip.note}</small>}
    </span>
  )
}

function ContractorTenderBody({
  tender: tenderProp, contractor, previewCounterpartyId = null, previewAccountId = null, tenderNumbers = null,
  companyCard, companyAnswers, onCompanyAnswers, backTo = '/contractor', onTenderChange, onSummary, onDeclined,
}) {
  const selfRegistered = contractor?.selfRegistered === true
  const contractorId = contractor?.id || null
  const [searchParams] = useSearchParams()
  // Что экран изменил сам (заявка подана, отказ): поверх тендера страницы; страница получает то же через onTenderChange.
  const [patch, setPatch] = useState({})
  const tender = useMemo(() => ({ ...tenderProp, ...patch }), [tenderProp, patch])
  const open = isTenderOpen(tender)
  const access = tender.access || null
  const offerOn = canOpenOffer(access)

  const files = useTenderFiles({ tender, contractorId, selfRegistered, previewing: !!previewCounterpartyId })
  const result = useTenderResult({ tender, selfRegistered, accountId: previewAccountId, previewing: !!previewCounterpartyId })
  const [bid, setBid] = useState(null) // сводка рабочего места: { priced, total, items }
  const handleSummary = useCallback((s) => {
    setBid((prev) => (prev && prev.priced === s.priced && prev.total === s.total && prev.items === s.items ? prev : s))
    onSummary?.(s)
  }, [onSummary])
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState('')
  const [headSlot, setHeadSlot] = useState(null) // узел шапки под кнопку «Инструкции»
  const [explainReject, setExplainReject] = useState(false) // щелчок по недоступной «Отправке КП» у отклонённой заявки

  const addressTabs = useMemo(() => [
    { key: PACKAGE_TAB, subs: [] },
    { key: OFFER_TAB, subs: [], disabled: !offerOn },
  ], [offerOn])
  const { tab, sub, setTab, setSub } = useTenderTabParam(addressTabs, { param: CONTRACTOR_TAB_PARAM, fallback: PACKAGE_TAB })
  // Прежняя ссылка ?sub= (подвкладки пакета до 24.12.2026) — читается до первого переключения вкладки: оно параметр убирает.
  const [linkedBlock] = useState(() => {
    const wanted = searchParams.get('sub')
    return PACKAGE_BLOCKS.includes(wanted) ? wanted : null
  })
  const blocksOpen = usePackageBlocks(tender.id, linkedBlock)

  // «Отправка КП»: после первого открытия остаётся смонтированной (скрытой) — один экземпляр рабочего места.
  const [offerOpened, setOfferOpened] = useState(false)
  useEffect(() => { if (tab === OFFER_TAB) setOfferOpened(true) }, [tab])
  // Код рабочего места — заранее: открытие вкладки не ждёт его отдельно.
  useEffect(() => { if (offerOn) loadBidWorkspace().catch(() => {}) }, [offerOn])

  const view = useMemo(() => toTenderView(tender, { audience: 'contractor', backTo }), [tender, backTo])

  const join = async () => {
    if (joining) return
    setJoining(true)
    setJoinError('')
    try {
      const next = await requestParticipation(tender.id)
      setPatch((p) => ({ ...p, access: next }))
      onTenderChange?.({ access: next })
      setTab(OFFER_TAB)
    } catch (e) {
      setJoinError(`Не удалось подать заявку: ${e.message || e}`)
    } finally {
      setJoining(false)
    }
  }

  const decline = async () => {
    if (!window.confirm('Отказаться от участия в этом тендере? Отметку увидит отдел сопровождения подрядчиков, а тендер пропадёт из списка открытых. Вернуть участие можно через отдел.')) return
    try {
      await setParticipationStatus(tender.id, contractorId, 'declined')
      setPatch((p) => ({ ...p, participationStatus: 'declined' }))
      onTenderChange?.({ participationStatus: 'declined' })
      onDeclined?.(tender)
    } catch (e) {
      setJoinError(`Не удалось отказаться от участия: ${e.message || e}`)
    }
  }

  // Блоки пакета: у учётки с регистрации — без «Рабочей документации» (ей открыты только файлы ВОР).
  const packageBlocks = files.groups
    ? PACKAGE_BLOCKS.filter((key) => !selfRegistered || key !== 'rd')
      .map((key) => ({
        key, files: files.groups[key], loading: key === 'docs' && files.templateLoading,
        failed: !!files.error || (key === 'docs' && files.templateFailed),
      }))
    : null

  // Подсказки — когда открыт пакет и в нём есть файлы (список прочитан целиком); нет файлов — нет и значка.
  const shownBlocks = packageBlocks && !files.error && !files.templateLoading ? packageBlocks.filter((b) => b.files.length).map((b) => b.key) : []
  const [offerLoaded, setOfferLoaded] = useState(false)
  const tour = useContractorTour({
    tab,
    packageReady: offerOn && shownBlocks.length > 0,
    offerReady: offerLoaded && canEditOffer(tender),
    auto: canAutoShowTour(tender, { previewing: !!previewCounterpartyId }),
  })

  const chip = headChip(tender, result)
  const lead = chip ? <HeadChip chip={chip} /> : null
  const actions = canJoin(tender)
    ? <button type="button" className="ctp-join" disabled={joining} onClick={join}>{joining ? 'Подаём заявку…' : 'Участвовать и расценить'}</button>
    // Заявка есть — вместо этой кнопки (вместе они не бывают) место под «Инструкции»: её ставит сюда рабочее место, оно знает шаги и окно.
    : offerOn
      ? (
        <>
          <span ref={setHeadSlot} className="ctp-head-slot" />
          {tab === PACKAGE_TAB && shownBlocks.length > 0 && (
            <button type="button" id="ctp-tour-btn" className="tsc-ibtn ctp-tour-btn" title="Показать подсказки" aria-label="Показать подсказки"
              aria-haspopup="dialog" onClick={tour.start}>
              <IconBulb size={16} />
            </button>
          )}
        </>
      )
      : null

  // ── «Тендерный пакет» ──
  const link = packageLink(tender)
  const rejectedNote = access === 'rejected' && (explainReject || searchParams.get(CONTRACTOR_TAB_PARAM) === OFFER_TAB)
  const renderPackage = () => (
    <>
      {rejectedNote && (
        <p className="ctp-note is-off" role="status" data-note="rejected">
          Заявка на участие отклонена, отправка КП недоступна. Вопросы — <a href={`mailto:${TENDER_MAILBOX}`}>{TENDER_MAILBOX}</a>.
        </p>
      )}
      {!access && open && (
        <p className="ctp-note" data-note="join">
          Файлы тендера откроются после заявки на участие. Чтобы расценить ВОР и отправить КП, нажмите «Участвовать и расценить» в шапке тендера.
        </p>
      )}
      {joinError && <p className="ctp-note is-warn" role="alert">{joinError}</p>}
      {files.error && <p className="ctp-note is-warn" role="alert">{files.error}</p>}
      {files.downloadError && <p className="ctp-note is-warn" role="alert">{files.downloadError}</p>}
      {hasAccess(access) && files.templateFailed && (
        <p className="ctp-note is-warn" role="alert" data-note="template">Шаблон договора не загрузился — обновите страницу</p>
      )}
      {hasAccess(access) && (packageBlocks
        ? (
          <>
            {/* Пока имя шаблона читается или список файлов не прочитан, кнопки нет: архив был бы неполным молча. */}
            {!files.error && !files.templateLoading && packageBlocks.some((block) => block.files.length) && (
              <PackageZipButton key={tender.id} tenderId={tender.id} tender={tender} groups={files.groups} templateFailed={files.templateFailed} />
            )}
            <PackageBlocks blocks={packageBlocks} closed={blocksOpen.closed} onToggle={blocksOpen.toggle} onDownload={files.download} />
          </>
        )
        : <p className="ctp-empty">Загрузка файлов…</p>)}
      {link && (
        <a className="ctp-pkg-link" href={link} target="_blank" rel="noopener noreferrer">Тендерный пакет целиком (ссылка отдела)</a>
      )}
    </>
  )

  // ── «Отправка КП» ──
  const editable = canEditOffer(tender)
  const offerNote = !open
    ? { cls: 'is-off', text: 'Приём КП завершён — расценка и анкета только для чтения.' }
    : isDeclined(tender)
      ? { cls: 'is-off', text: 'Вы отказались от участия в тендере — расценка и анкета только для чтения.' }
      : null // «что дальше» показывает строка шагов рабочего места
  const ownCp = previewCounterpartyId || contractorId
  const numbers = tenderNumbers || new Map([[tender.id, tender.public_tender_number]])
  const offerNode = (
    <div className="ctp-offer">
      {offerNote && <p className={`ctp-note ${offerNote.cls}`.trim()} data-note="offer">{offerNote.text}</p>}
      {joinError && <p className="ctp-note is-warn" role="alert">{joinError}</p>}
      {offerOn && (
        <Suspense fallback={<p className="ctp-empty">Загрузка расценки…</p>}>
          <BidWorkspace
            key={`${tender.id}:${ownCp || ''}`}
            tender={{ ...tender, object_name: tender.objects?.name }}
            canEdit={editable}
            previewCounterpartyId={previewCounterpartyId}
            counterpartyName={contractor?.name || ''}
            counterpartyId={contractorId}
            tenderNumbers={numbers}
            onSummary={handleSummary}
            serverOnly={selfRegistered}
            companyCard={companyCard}
            companyAnswers={companyAnswers}
            onCompanyAnswers={onCompanyAnswers}
            headSlot={headSlot}
            onReady={setOfferLoaded}
            priceView={tour.priceView}
            onPriceView={tour.onPriceView}
            keepInput
          />
        </Suspense>
      )}
      {canDecline(tender, { selfRegistered }) && (
        <button type="button" className="cab-btn cab-btn-ghost ctp-decline" onClick={decline}>Отказаться от участия</button>
      )}
    </div>
  )

  const counts = files.counts
  const screenTabs = [
    {
      key: PACKAGE_TAB,
      title: 'Тендерный пакет',
      icon: <IconDocsStack size={18} />,
      summary: packageSummary(tender, { counts, selfRegistered, failed: !!files.error }),
      subs: [],
      render: renderPackage,
    },
    {
      key: OFFER_TAB,
      title: 'Отправка КП',
      icon: <IconSend size={18} />,
      summary: offerSummary(tender, { bid }),
      disabled: !offerOn,
      disabledReason: offerDisabledReason(tender),
      subs: [],
      render: () => null,
    },
  ]

  return (
    <TenderScreen
      className="ctp-screen"
      view={view}
      lead={lead}
      actions={actions}
      facts={factColumns(view.facts)}
      tabs={screenTabs}
      active={{ tab, sub }}
      onTab={(next) => { setExplainReject(false); setTab(next) }}
      onSub={setSub}
      onDisabledTab={() => { if (access === 'rejected') setExplainReject(true); setTab(PACKAGE_TAB) }}
      keepAlive={[{ tab: OFFER_TAB, mounted: offerOpened || tab === OFFER_TAB, node: offerNode }]}
    >
      {tour.part === PACKAGE_TAB && (
        <GuidedTour
          steps={packageTourSteps(tender, { blocks: shownBlocks })}
          onClose={tour.close}
          finishLabel="Открыть вкладку"
          onFinish={() => setTab(OFFER_TAB)}
          scope=".layout"
          returnFocus={() => document.getElementById('ctp-tour-btn') || document.getElementById(`tsc-tab-${OFFER_TAB}`)}
        />
      )}
      {tour.part === OFFER_TAB && (
        <GuidedTour
          steps={offerTourSteps({ phone: window.matchMedia('(max-width: 768px)').matches })}
          onClose={tour.close}
          scope=".layout"
          returnFocus={() => document.getElementById(`tsc-tab-${OFFER_TAB}`)}
        />
      )}
    </TenderScreen>
  )
}

// Свой экземпляр на тендер и организацию: при другом тендере (или другой организации в просмотре) всё состояние экрана — файлы, итог,
// рабочее место — начинается заново, а прежнее рабочее место закрывается и дописывает очередь цен.
export default function ContractorTenderScreen(props) {
  const { tender, contractor, previewCounterpartyId } = props
  return <ContractorTenderBody key={`${tender.id}:${previewCounterpartyId || contractor?.id || ''}`} {...props} />
}
