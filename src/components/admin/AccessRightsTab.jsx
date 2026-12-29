import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { db } from '../../api'
import { useRole, SECTIONS } from '../../contexts/RoleContext'
import { NO_EDIT_SECTIONS, RETIRED_SECTIONS, VIEW_ONLY_SECTIONS } from '../../contexts/roleConstants'
import FilterDropdown from '../FilterDropdown'
import { IconPencil, IconTrash } from '../icons/ActionIcons'
import { IconObject, IconUser } from '../icons/ToolbarIcons'
import { roleKeyFromLabel, sameRoleLabel } from '../../utils/roleKey'
import { loadPreviewAccounts } from '../../services/contractorBids'

// «Администрирование» → «Права доступа» (03.11, решение пользователя): одна вкладка вместо трёх — «Роли», «Права доступа» и
// «Просмотр от имени роли». Всё про выбранную роль — рядом с её выбором:
//   • добавить роль — только название, служебный ключ выдаётся сам (roleKeyFromLabel); переименовать и удалить — у
//     заведённых администратором, системные не меняются;
//   • права по разделам — как раньше, сохраняются сразу;
//   • посмотреть от имени роли — в том числе подрядчика: у него нет разделов с галочками, только кабинет, поэтому вместо
//     таблицы — выбор организации, под которую кабинет фильтруется, и учётки этой организации: у неё бывают учётки, заведённые
//     отделом, и учётки с регистрации на сайте, а видят они разное (волна 18.12.2026). Учётка передаётся в просмотр (accountId):
//     по ней кабинет применяет правило списка и спрашивает итог завершённого тендера. У организации без учёток — просмотр по
//     организации, как раньше.

const ADMIN = 'admin'
const CONTRACTOR = 'contractor'
// Без разделов, которых в интерфейсе нет (RETIRED_SECTIONS: их галочки ничего не открывают).
const sectionKeys = Object.keys(SECTIONS).filter((s) => !RETIRED_SECTIONS.has(s))
const permissionColumns = 'id, role, section, can_view, can_edit'

// Подпись учётки в списке: имя, почта входа и отметка «с регистрации» — по ним администратор узнаёт нужную.
const accountLabel = (a) => [a.name || a.email || 'Учётка без имени', a.name && a.email ? a.email : null, a.selfRegistered ? 'с регистрации на сайте' : null]
  .filter(Boolean).join(' · ')

export default function AccessRightsTab({ objects, counterparties, onNeedCounterparties }) {
  const navigate = useNavigate()
  const {
    availableRoles, roleLabels, refreshAvailableRoles,
    canPreviewRoles, previewActive, previewInfo, startRolePreview, stopRolePreview,
  } = useRole()

  const [selected, setSelected] = useState('engineer')
  const [permissionRead, setPermissionRead] = useState({ role: null, status: 'loading', rows: [] })
  const [loadRevision, setLoadRevision] = useState(0)
  const [roleDeleting, setRoleDeleting] = useState(false)
  const [permissionSaving, setPermissionSaving] = useState(false)
  const [editorSaving, setEditorSaving] = useState(false)
  const loading = permissionRead.role !== selected || permissionRead.status === 'loading'
  const loadError = permissionRead.role === selected && permissionRead.status === 'error'
  const permissions = !loading && !loadError ? permissionRead.rows : []
  const mutationBusy = roleDeleting || permissionSaving || editorSaving
  const [feedback, setFeedback] = useState(null)
  const feedbackTimer = useRef(null)
  // Открытая строка под выбором роли: добавление или переименование — { mode: 'add' | 'rename', value }.
  const [editor, setEditor] = useState(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewObjects, setPreviewObjects] = useState([])
  const [previewCounterparty, setPreviewCounterparty] = useState('')
  // Учётки выбранной организации (user_roles.user_id): { cp — чьи, status: 'loading' | 'ready' | 'error', rows }.
  const [previewAccounts, setPreviewAccounts] = useState({ cp: '', status: 'ready', rows: [] })
  const [previewAccount, setPreviewAccount] = useState('')
  // «Повторить» после сбоя чтения учёток: счётчик перечитывает их.
  const [accountsRevision, setAccountsRevision] = useState(0)
  const [previewError, setPreviewError] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)

  // «Подрядчик» — системная роль, но и в базе без неё просмотр кабинета должен быть доступен.
  const hasContractor = availableRoles.some(r => r.key === CONTRACTOR)
  const employeeRoles = availableRoles.filter(r => r.key !== CONTRACTOR)
  const role = availableRoles.find(r => r.key === selected)
  const custom = !!role && !role.is_system
  const isContractor = selected === CONTRACTOR
  const label = roleLabels[selected] || selected
  const showPreview = canPreviewRoles && (isContractor || previewOpen)

  useEffect(() => {
    if (selected === ADMIN || selected === CONTRACTOR) return
    let cancelled = false
    const load = async () => {
      try {
        // Читаем только известные разделы выбранной роли одним снимком.
        // UNIQUE(role, section) ограничивает размер; ни потолка в 1000,
        // ни пропуска строк при удалении посторонней роли между страницами.
        const { data, error } = await db.from('role_permissions').select(permissionColumns)
          .eq('role', selected).in('section', sectionKeys)
        if (error) throw error
        if (!Array.isArray(data) || data.some(p => !p?.id || p.role !== selected || !sectionKeys.includes(p.section)
          || typeof p.can_view !== 'boolean' || typeof p.can_edit !== 'boolean')
          || new Set(data.map(p => p.section)).size !== data.length) throw new Error('Некорректный набор прав')
        if (!cancelled) setPermissionRead({ role: selected, status: 'ready', rows: data })
      } catch {
        if (!cancelled) setPermissionRead({ role: selected, status: 'error', rows: [] })
      }
    }
    load()
    return () => { cancelled = true }
  }, [selected, loadRevision])

  const reloadPermissions = () => {
    setPermissionRead({ role: selected, status: 'loading', rows: [] })
    setLoadRevision(n => n + 1)
  }

  // Контрагентов — тысячи: только когда выбрали подрядчика.
  useEffect(() => { if (isContractor) onNeedCounterparties() }, [isContractor, onNeedCounterparties])

  // Учётки выбранной организации: первая — выбрана сразу (просмотр — по учётке); нет учёток — выбора нет, просмотр по организации.
  useEffect(() => {
    setPreviewAccount('')
    if (!isContractor || !previewCounterparty) { setPreviewAccounts({ cp: '', status: 'ready', rows: [] }); return undefined }
    let cancelled = false
    setPreviewAccounts({ cp: previewCounterparty, status: 'loading', rows: [] })
    loadPreviewAccounts(previewCounterparty)
      .then((rows) => {
        if (cancelled) return
        setPreviewAccounts({ cp: previewCounterparty, status: 'ready', rows })
        setPreviewAccount(rows[0]?.id || '')
      })
      .catch(() => { if (!cancelled) setPreviewAccounts({ cp: previewCounterparty, status: 'error', rows: [] }) })
    return () => { cancelled = true }
  }, [isContractor, previewCounterparty, accountsRevision])

  useEffect(() => () => clearTimeout(feedbackTimer.current), [])

  const show = (kind, text) => {
    clearTimeout(feedbackTimer.current)
    setFeedback({ kind, text })
    feedbackTimer.current = setTimeout(() => setFeedback(null), kind === 'ok' ? 1800 : 5000)
  }

  const selectRole = (key) => {
    if (key !== selected) setPermissionRead({ role: key, status: 'loading', rows: [] })
    setSelected(key)
    clearTimeout(feedbackTimer.current)
    setFeedback(null)
    setEditor(null)
    setPreviewOpen(false)
    setPreviewError('')
  }

  // ── Роли ────────────────────────────────────────────────────────────────
  const submitEditor = async (e) => {
    e.preventDefault()
    if (mutationBusy) return
    const value = editor.value.trim()
    if (!value) { show('err', 'Укажите название роли'); return }
    const others = availableRoles.filter(r => editor.mode === 'add' || r.key !== selected)
    if (others.some(r => sameRoleLabel(r.label, value))) { show('err', 'Роль с таким названием уже есть'); return }
    setEditorSaving(true)
    try {
      if (editor.mode === 'add') {
        const key = roleKeyFromLabel(value, availableRoles.map(r => r.key))
        const { error } = await db.from('roles').insert([{ key, label: value, is_system: false }])
        if (error) throw error
        await refreshAvailableRoles()
        selectRole(key)
        show('ok', 'Роль добавлена — отметьте её права')
      } else {
        const { error } = await db.from('roles').update({ label: value }).eq('key', selected)
        if (error) throw error
        await refreshAvailableRoles()
        show('ok', 'Сохранено')
      }
      setEditor(null)
    } catch (err) {
      if (err.code === '23505') show('err', 'Такая роль уже есть')
      else if (/relation .* does not exist/i.test(err.message)) show('err', 'Таблица roles не создана. Примените миграцию 20260507_roles_table.sql.')
      else show('err', 'Ошибка: ' + err.message)
    } finally {
      setEditorSaving(false)
    }
  }

  const deleteRole = async () => {
    if (loading || loadError || mutationBusy) return
    if (!window.confirm(`Удалить роль «${label}»? Её права удалятся, пользователи с этой ролью станут «Инженером ОСП».`)) return
    setRoleDeleting(true)
    try {
      const permissionsResult = await db.from('role_permissions').delete().eq('role', selected)
      if (permissionsResult.error) throw permissionsResult.error
      const usersResult = await db.from('user_roles').update({ role: 'engineer' }).eq('role', selected)
      if (usersResult.error) throw usersResult.error
      const { error } = await db.from('roles').delete().eq('key', selected).eq('is_system', false)
      if (error) throw error
      await refreshAvailableRoles()
      selectRole('engineer')
      show('ok', 'Роль удалена')
    } catch (err) {
      // Операции могли завершиться частично. Останавливаемся на первой
      // ошибке и перечитываем сервер, не изображая прежний набор прав.
      reloadPermissions()
      try { await refreshAvailableRoles() } catch { /* остаётся ошибка операции */ }
      show('err', 'Не удалось удалить роль: ' + err.message)
    } finally {
      setRoleDeleting(false)
    }
  }

  // ── Права ───────────────────────────────────────────────────────────────
  const togglePermission = async (section, field) => {
    if (selected === ADMIN || isContractor || loading || loadError || mutationBusy) return
    const viewOnly = VIEW_ONLY_SECTIONS.has(section) || NO_EDIT_SECTIONS.has(section)
    if (viewOnly && field !== 'can_view') return
    const existing = permissions.find(p => p.role === selected && p.section === section)
    const currentView = existing?.can_view ?? false
    const currentEdit = existing?.can_edit ?? false
    const next = { can_view: currentView, can_edit: !viewOnly && currentEdit }
    if (field === 'can_view') { next.can_view = !currentView; if (!next.can_view) next.can_edit = false }
    else { next.can_edit = !currentEdit; if (next.can_edit) next.can_view = true }
    setPermissionSaving(true)
    try {
      // Подтверждаем ровно одну реально изменённую строку. Старый id выдачи
      // после удаления и создания роли уже не должен давать ложное «Сохранено».
      // Проверяем также старые галочки: чужое изменение не перезаписываем вслепую.
      const query = existing
        ? db.from('role_permissions').update(next).eq('id', existing.id).eq('role', selected)
          .eq('section', section).eq('can_view', currentView).eq('can_edit', currentEdit)
        : db.from('role_permissions').insert([{ role: selected, section, ...next }])
      const { data, error } = await query.select(permissionColumns).single()
      if (error) throw error
      if (!data?.id || data.role !== selected || data.section !== section
        || (existing && data.id !== existing.id)
        || data.can_view !== next.can_view || data.can_edit !== next.can_edit) throw new Error('Нет подтверждения записи')
      setPermissionRead(prev => prev.role === selected && prev.status === 'ready' ? {
        ...prev,
        rows: existing ? prev.rows.map(p => p.id === existing.id ? data : p) : [...prev.rows, data],
      } : prev)
      show('ok', 'Сохранено')
    } catch {
      // Включая сетевой сбой после записи: не утверждаем, что изменение
      // произошло либо не произошло, пока не перечитаем актуальные права.
      reloadPermissions()
      show('err', 'Не удалось подтвердить изменение прав. Проверьте загруженные заново права и при необходимости повторите.')
    } finally {
      setPermissionSaving(false)
    }
  }

  // ── Просмотр от имени роли ──────────────────────────────────────────────
  // Учётки организации ещё читаются — просмотр не начинаем: без учётки он пошёл бы по организации, а не по выбранной.
  const accountsLoading = isContractor && !!previewCounterparty && (previewAccounts.cp !== previewCounterparty || previewAccounts.status === 'loading')
  const accountsShown = isContractor && previewAccounts.cp === previewCounterparty && previewAccounts.rows.length > 0
  // Учётки не прочитались — просмотр не начинаем: без них он пошёл бы по организации, а не по учётке, которую администратор не смог выбрать.
  const accountsFailed = isContractor && !!previewCounterparty && previewAccounts.cp === previewCounterparty && previewAccounts.status === 'error'
  const startPreview = async () => {
    setPreviewError('')
    // Кабинет подрядчика фильтруется по организации — без неё показывать нечего.
    if (isContractor && !previewCounterparty) {
      setPreviewError('Выберите организацию: кабинет подрядчика показывает её тендеры и договоры.')
      return
    }
    if (accountsLoading || accountsFailed) return
    setPreviewBusy(true)
    try {
      const cp = counterparties.find(c => c.id === previewCounterparty)
      const account = previewAccounts.rows.find(a => a.id === previewAccount)
      await startRolePreview(selected, {
        objectIds: isContractor ? [] : previewObjects,
        counterparty: isContractor && cp ? { id: cp.id, name: cp.name } : null,
        ...(isContractor && previewAccount ? { accountId: previewAccount } : {}),
        ...(isContractor && account?.selfRegistered ? { selfRegistered: true } : {}),
      })
      navigate(isContractor ? '/contractor' : '/general')
    } catch (err) {
      setPreviewError(err.message || String(err))
    } finally {
      setPreviewBusy(false)
    }
  }

  return (
    <div className="permissions-pane">
      <div className="perm-bar">
        <label htmlFor="perm-role-select">Роль</label>
        <select id="perm-role-select" value={selected} disabled={mutationBusy} onChange={(e) => selectRole(e.target.value)}>
          <optgroup label="Сотрудники">
            {employeeRoles.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
          </optgroup>
          <optgroup label="Внешние пользователи">
            <option value={CONTRACTOR}>{roleLabels[CONTRACTOR] || 'Подрядчик'}{hasContractor ? '' : ' (нет в справочнике)'}</option>
          </optgroup>
        </select>
        {custom && (
          <>
            <button
              type="button"
              className="adm-iconbtn"
              title="Переименовать роль"
              aria-label={`Переименовать роль «${label}»`}
              disabled={mutationBusy} onClick={() => setEditor({ mode: 'rename', value: role.label })}
            ><IconPencil size={15} /></button>
            <button
              type="button"
              className="adm-iconbtn adm-iconbtn-danger"
              title="Удалить роль"
              aria-label={`Удалить роль «${label}»`}
              onClick={deleteRole} disabled={loading || loadError || mutationBusy}
            ><IconTrash size={15} /></button>
          </>
        )}
        <button type="button" className="btn-soft" disabled={mutationBusy} onClick={() => setEditor({ mode: 'add', value: '' })}>+ Добавить роль</button>
        {feedback && <span className={`perm-feedback ${feedback.kind}`} role="status">{feedback.text}</span>}
        {canPreviewRoles && !isContractor && !previewActive && (
          <button
            type="button"
            className={`btn-soft perm-bar-end${previewOpen ? ' is-active' : ''}`}
            aria-expanded={previewOpen}
            onClick={() => { setPreviewOpen(v => !v); setPreviewError('') }}
          >Посмотреть от имени роли</button>
        )}
      </div>

      {editor && (
        <form className="perm-editor" onSubmit={submitEditor}>
          <label htmlFor="perm-role-name">{editor.mode === 'add' ? 'Название новой роли' : `Новое название роли «${label}»`}</label>
          <input
            id="perm-role-name"
            type="text"
            autoFocus
            maxLength={80}
            disabled={mutationBusy}
            value={editor.value}
            onChange={(e) => setEditor({ ...editor, value: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Escape') setEditor(null) }}
            placeholder="Например: Прораб"
          />
          <button type="submit" className="btn-primary" disabled={mutationBusy}>{editor.mode === 'add' ? 'Добавить' : 'Сохранить'}</button>
          <button type="button" className="btn-soft" disabled={mutationBusy} onClick={() => setEditor(null)}>Отмена</button>
        </form>
      )}

      {previewActive && (
        <div className="perm-preview-active">
          <span>
            Сейчас включён просмотр: <strong>{roleLabels[previewInfo.role] || previewInfo.role}</strong>
            {previewInfo.counterparty?.name && <> · {previewInfo.counterparty.name}</>}
          </span>
          <button type="button" className="btn-primary" onClick={stopRolePreview}>Вернуться к своей роли</button>
        </div>
      )}

      {isContractor && (
        <div className="perm-admin-notice">
          У подрядчика нет разделов с галочками: он работает только в своём кабинете — тендеры, расценка, анкета и договоры
          своей организации.
        </div>
      )}

      {showPreview && !previewActive && (
        <div className="perm-preview">
          <div className="perm-preview-fields">
            {isContractor ? (
              <>
                <div className="perm-preview-field">
                  <span className="perm-preview-label">Организация подрядчика</span>
                  <FilterDropdown
                    label=""
                    searchable
                    searchPlaceholder="Поиск организации…"
                    allLabel="Выберите организацию"
                    icon={<IconUser size={15} />}
                    value={previewCounterparty}
                    onChange={(v) => setPreviewCounterparty(v || '')}
                    options={counterparties.map(c => ({ value: c.id, label: c.name }))}
                  />
                </div>
                {accountsShown && (
                  <div className="perm-preview-field">
                    <span className="perm-preview-label">Учётка организации</span>
                    <FilterDropdown
                      label=""
                      allLabel="Выберите учётку"
                      icon={<IconUser size={15} />}
                      value={previewAccount}
                      onChange={(v) => setPreviewAccount(v || '')}
                      options={previewAccounts.rows.map(a => ({ value: a.id, label: accountLabel(a) }))}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="perm-preview-field">
                <span className="perm-preview-label">Привязка к объектам</span>
                <FilterDropdown
                  label=""
                  multiple
                  searchable
                  searchPlaceholder="Поиск объекта…"
                  allLabel="Все объекты (офисный сотрудник)"
                  icon={<IconObject size={15} />}
                  value={previewObjects}
                  onChange={setPreviewObjects}
                  options={objects.map(o => ({ value: o.id, label: o.name }))}
                />
              </div>
            )}
            <button type="button" className="btn-primary" onClick={startPreview} disabled={previewBusy || accountsLoading || accountsFailed}>
              {previewBusy ? 'Включение…' : isContractor ? 'Посмотреть как подрядчик' : `Посмотреть как «${label}»`}
            </button>
          </div>
          {previewError && <div className="perm-preview-error" role="alert">{previewError}</div>}
          {accountsFailed && (
            <p className="perm-preview-error perm-accounts-error" role="alert">
              Не удалось прочитать учётки организации — просмотр недоступен.
              {' '}<button type="button" className="btn-soft" onClick={() => setAccountsRevision((n) => n + 1)}>Повторить</button>
            </p>
          )}
          {isContractor && previewCounterparty && previewAccounts.cp === previewCounterparty && previewAccounts.status === 'ready' && previewAccounts.rows.length === 0 && (
            <p className="perm-preview-note">У организации нет одобренных учёток — кабинет откроется по организации.</p>
          )}
          <p className="perm-preview-note">
            Показывается интерфейс роли: меню, разделы и кнопки. Запросы идут под вашей учётной записью, поэтому ограничения самой
            базы остаются вашими, а изменения сохранятся от вашего имени.
          </p>
        </div>
      )}

      {selected === ADMIN ? (
        <div className="perm-admin-notice">Права администратора изменять нельзя — у роли «Администратор» полный доступ ко всем разделам.</div>
      ) : !isContractor && (
        loading ? <div className="admin-loading">Загрузка...</div> : loadError ? (
          <div className="perm-admin-notice" role="alert">
            Не удалось загрузить права выбранной роли. Изменение прав недоступно.
            {' '}<button className="btn-soft" type="button" onClick={reloadPermissions}>Повторить</button>
          </div>
        ) : (
          <>
            <table className="admin-table permissions-list-table">
              <thead><tr><th className="section-header">Раздел</th><th className="perm-col">Просмотр</th><th className="perm-col">Редактирование</th></tr></thead>
              <tbody>
                {sectionKeys.map(section => {
                  const perm = permissions.find(p => p.role === selected && p.section === section)
                  const viewOnly = VIEW_ONLY_SECTIONS.has(section) || NO_EDIT_SECTIONS.has(section)
                  const viewOnlyHint = NO_EDIT_SECTIONS.has(section)
                    ? 'У направления только просмотр; править тендеры — «Тендеры: редактирование»'
                    : 'Только просмотр, изменение цен недоступно'
                  return (
                    <tr key={section}>
                      <td className="section-name">{SECTIONS[section]}</td>
                      <td className="perm-cell"><input type="checkbox" aria-label={`${SECTIONS[section]}: просмотр`} checked={perm?.can_view ?? false} disabled={mutationBusy} onChange={() => togglePermission(section, 'can_view')} /></td>
                      <td className="perm-cell"><input type="checkbox" aria-label={`${SECTIONS[section]}: редактирование`} checked={!viewOnly && (perm?.can_edit ?? false)} disabled={viewOnly || mutationBusy} title={viewOnly ? viewOnlyHint : undefined} onChange={() => togglePermission(section, 'can_edit')} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="permissions-legend">
              <span>Просмотр — открывать раздел</span>
              <span>Редактирование — менять данные</span>
              <span>Изменения сохраняются автоматически</span>
            </div>
          </>
        )
      )}
    </div>
  )
}
