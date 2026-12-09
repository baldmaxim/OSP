import { useState } from 'react'
import { IconTrophy } from '../../icons/ActionIcons'
import BlacklistMark from '../../BlacklistMark'
import ParticipantStatusSelect from '../../ParticipantStatusSelect'
import ParticipantContacts from '../../ParticipantContacts'
import ParticipantsCollapseToggle, { useParticipantsCollapsed } from '../../ParticipantsCollapseToggle'
import TenderFilesZipButton from '../../TenderFilesZipButton'
import TenderCounterpartyFiles from '../../TenderCounterpartyFiles'
import { tenderWinners } from '../../../utils/tenderScreenModel'

// Момент загрузки КП на сайт — «дд.мм.гггг, чч:мм».
const formatKpUploadedAt = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('ru-RU') + ', ' +
    d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

// Вкладка «Участники» (2.4) экрана тендера сотрудника: статус, контакты, файлы КП, «Скачать всё», «Свернуть всё», «+ Пригласить»,
// перетаскивание, примечания. Разметка перенесена из TenderDetailPage без изменения поведения; данные и обработчики — у страницы:
//   participants — tender_counterparties с контрагентами; tender — тендер (победители, «Скачать всё»); kpUploadedAt — карта
//   «контрагент → дата КП»; canEdit — правка «Тендеров»; hideNotes — примечания участников скрыты (привязан к объектам);
//   canEditNotes — примечания можно править (utils/tenderNotesAccess.js: руководитель строительства в ОС — только чтение);
//   onInvite() — окно приглашения; onStatus(id, статус); onNotes(id, текст) — сохранение при уходе из поля; onNotesDraft(id, текст) —
//   набор текста; onReorder(draggedId, targetId, position) — новый порядок (position — 'before' | 'after').
// Свои состояния раздела — «Свернуть всё» (общее с реестром, помнится в браузере), перетаскивание и раскрытое примечание.
export default function TenderParticipantsSection({
  participants, tender, tenderId, kpUploadedAt, canEdit: canEditTenders, hideNotes, canEditNotes, onInvite, onStatus, onNotes, onNotesDraft, onReorder,
}) {
  const tenderCounterparties = participants
  const [collapsed, setCollapsed] = useParticipantsCollapsed()
  // «Свернуть всё»: примечание участника — строкой с «…»; id участника, чьё примечание раскрыто для правки.
  const [noteEditingId, setNoteEditingId] = useState(null)
  // task 427: DnD-перестановка участников
  const [draggedTc, setDraggedTc] = useState(null) // { id }
  const [tcDragOver, setTcDragOver] = useState(null) // { id, position }
  // task 215: несколько победителей (с откатом на одиночного winner, если миграция не применена)
  const winnersList = tenderWinners(tender)
  const winnerIds = new Set(winnersList.map((w) => w.id))
  const reorder = (draggedId, targetId) => {
    const position = tcDragOver?.position || 'before'
    setDraggedTc(null)
    setTcDragOver(null)
    onReorder(draggedId, targetId, position)
  }

  return (
    <div className="participants-section">
      <div className="section-header">
        {/* «Свернуть всё» — сразу за заголовком, у всех ролей на одном месте: справа, у кнопки
            «Пригласить», без права правки (экономист, инженер) она висела одна в углу. */}
        <div className="tc-section-title">
          <h3>Участники тендера</h3>
          {tenderCounterparties.length > 0 && (
            <ParticipantsCollapseToggle collapsed={collapsed} onChange={setCollapsed} />
          )}
        </div>
        {canEditTenders && (
          <div className="section-actions">
            <button
              className="btn-primary"
              onClick={onInvite}
            >
              + Пригласить участников
            </button>
          </div>
        )}
      </div>

      {tenderCounterparties.length === 0 ? (
        <div className="empty-state">
          <p>Участники еще не добавлены</p>
          <p className="hint">Нажмите «Пригласить участников» чтобы добавить контрагентов</p>
        </div>
      ) : (
        <div className="table-container">
          <table className={`data-table tc-table${collapsed ? ' is-compact' : ''}`} style={{ fontSize: '0.8125rem' }}>
            <thead>
              <tr>
                {canEditTenders && <th style={{ width: '26px' }}></th>}
                <th style={{ width: '40px' }}>№</th>
                {/* Как в раскрытой строке реестра (29.10.2026): статус — под названием компании,
                    контакты — сразу за ней, затем КП и документы, примечание — справа. */}
                <th className="tc-col-company">Наименование компании</th>
                <th className="tc-col-contacts">Контакты</th>
                <th className="tc-col-files">
                  <div className="tc-files-head">
                    <TenderFilesZipButton tender={tender} participants={tenderCounterparties} />
                    <span>КП / Документы</span>
                  </div>
                </th>
                {!hideNotes && <th className="tc-col-notes">Примечание</th>}
              </tr>
            </thead>
            <tbody>
              {tenderCounterparties.map((tc, idx) => {
                const isWinner = winnerIds.has(tc.counterparty_id)
                const winnerScope = winnersList.find(w => w.id === tc.counterparty_id)?.scope || ''
                return (
                  <tr
                    key={tc.id}
                    className={`${isWinner ? 'is-winner' : ''}${draggedTc?.id === tc.id ? ' tc-dragging' : ''}${tcDragOver?.id === tc.id ? ` tc-drop-${tcDragOver.position}` : ''}`}
                    onDragOver={!canEditTenders ? undefined : (e) => {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      const rect = e.currentTarget.getBoundingClientRect()
                      const position = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
                      if (tc.id === draggedTc?.id) { setTcDragOver(null); return }
                      setTcDragOver(prev => (prev?.id === tc.id && prev?.position === position) ? prev : { id: tc.id, position })
                    }}
                    onDragLeave={!canEditTenders ? undefined : () => setTcDragOver(prev => prev?.id === tc.id ? null : prev)}
                    onDrop={!canEditTenders ? undefined : (e) => {
                      e.preventDefault()
                      const draggedId = e.dataTransfer.getData('text/plain')
                      reorder(draggedId, tc.id)
                    }}
                  >
                    {canEditTenders && (
                      <td className="tc-drag-cell">
                        <span
                          className="tc-drag-handle"
                          draggable
                          title="Перетащите, чтобы изменить порядок"
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('text/plain', tc.id)
                            setDraggedTc({ id: tc.id })
                          }}
                          onDragEnd={() => { setDraggedTc(null); setTcDragOver(null) }}
                        >⋮⋮</span>
                      </td>
                    )}
                    <td style={{ textAlign: 'center', color: 'var(--text-tertiary)' }}>{idx + 1}</td>
                    <td className="tc-company-cell">
                      <div className="tc-company-name">
                        {isWinner && <span className="winner-icon" title="Победитель" style={{ marginRight: '0.25rem' }}><IconTrophy size={14} /></span>}
                        {tc.counterparties?.name}
                        <BlacklistMark status={tc.counterparties?.status} />
                        {isWinner && winnerScope && (
                          <span className="tc-company-scope">— {winnerScope}</span>
                        )}
                      </div>
                      {tc.counterparties?.work_type && (
                        <div className="tc-company-sub" title={tc.counterparties.work_type}>{tc.counterparties.work_type}</div>
                      )}
                      {/* Когда КП загрузили на сайт — в подсказке статуса: у каждого файла КП
                          дата и время и так видны, отдельная строка перегружала ячейку. */}
                      <div
                        className="tc-company-status"
                        title={kpUploadedAt[tc.counterparty_id]
                          ? `КП загружено ${formatKpUploadedAt(kpUploadedAt[tc.counterparty_id])}`
                          : undefined}
                      >
                        <ParticipantStatusSelect
                          value={tc.status}
                          onChange={(v) => onStatus(tc.id, v)}
                          disabled={!canEditTenders}
                        />
                      </div>
                    </td>
                    <td>
                      <ParticipantContacts contacts={tc.counterparties?.counterparty_contacts} compact={collapsed} />
                    </td>
                    <td>
                      <TenderCounterpartyFiles
                        tenderId={tenderId}
                        counterpartyId={tc.counterparty_id}
                        canEdit={canEditTenders}
                        tender={tender}
                        counterpartyName={tc.counterparties?.name}
                        collapsed={collapsed}
                      />
                    </td>
                    {!hideNotes && (
                    <td>
                      {/* «Свернуть всё»: заполненное примечание — одной строкой с «…», полностью — в подсказке;
                          щелчок (Enter) раскрывает поле для правки. Раньше поле обрезалось по высоте 2rem
                          и вторая строка текста была видна наполовину (06.11.2026). */}
                      {collapsed && tc.notes && noteEditingId !== tc.id ? (
                        <div
                          className={`tc-note-line${canEditNotes ? ' is-editable' : ''}`}
                          title={tc.notes}
                          {...(canEditNotes ? {
                            role: 'button',
                            tabIndex: 0,
                            'aria-label': 'Изменить примечание',
                            onClick: () => setNoteEditingId(tc.id),
                            onKeyDown: (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setNoteEditingId(tc.id)
                              }
                            },
                          } : {})}
                        >
                          {/* Записи с новой строки — через «·», иначе в одной строке сливаются даты. */}
                          {tc.notes.trim().split(/\s*\n\s*/).join(' · ')}
                        </div>
                      ) : (
                      <textarea
                        className="tc-note-area"
                        value={tc.notes || ''}
                        onChange={(e) => {
                          onNotesDraft(tc.id, e.target.value)
                          e.target.style.height = 'auto'
                          e.target.style.height = e.target.scrollHeight + 'px'
                        }}
                        onBlur={(e) => {
                          if (noteEditingId === tc.id) setNoteEditingId(null)
                          onNotes(tc.id, e.target.value)
                        }}
                        ref={(el) => {
                          if (el && tc.notes) {
                            el.style.height = 'auto'
                            el.style.height = el.scrollHeight + 'px'
                          }
                          // Раскрыто из строки «Свернуть всё» — сразу в поле, курсор в конце текста.
                          if (el && noteEditingId === tc.id && document.activeElement !== el) {
                            el.focus()
                            const end = el.value.length
                            el.setSelectionRange(end, end)
                          }
                        }}
                        placeholder={canEditNotes ? 'Даты обзвонов, комментарии...' : ''}
                        readOnly={!canEditNotes}
                        disabled={!canEditNotes}
                      />
                      )}
                    </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
