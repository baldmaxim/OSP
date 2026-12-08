import { useCallback, useEffect, useMemo, useState } from 'react'
import { db } from '../../api'
import { fetchAllRows } from '../../utils/fetchAllRows'
import FilterDropdown from '../FilterDropdown'
import RoleBadge from './RoleBadge'
import { fetchResponsibleSettings, saveResponsibleSetting } from '../../services/responsibleCandidates'
import {
  RESPONSIBLE_PICKERS, effectiveCandidates, isAssignableUser, personLabel, pickerSetting,
} from '../../utils/responsiblePickers'
import { matchPersonOption } from '../../utils/dcRequestOptions'
import './ResponsibleTab.css'

// «Администрирование» → «Ответственные» (миграция 20270313, решение владельца 08.12.2026): одна таблица, строка — выбор
// ответственного на сайте. Кого можно выбрать: роли целиком и отдельные люди (добавить лично / исключить — исключение сильнее
// роли). Правка — в окне строки. Роли — ссылкой на существующие («Права доступа» их заводят), людей — из пользователей портала.

const Icon = ({ children, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
const IconEdit = () => <Icon><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Icon>

const shortName = (u) => {
  const parts = personLabel(u).split(' ')
  if (parts.length < 2 || !u?.full_name) return personLabel(u)
  return `${parts[0]} ${parts.slice(1).map(p => `${p[0]}.`).join(' ')}`
}

function PeopleList({ ids, usersById, empty = '—' }) {
  if (!ids.length) return <span className="rsp-empty">{empty}</span>
  return (
    <span className="rsp-people">
      {ids.map((id) => {
        const u = usersById.get(id)
        return <span key={id} className="rsp-person" title={u ? personLabel(u) : 'Пользователь удалён'}>{u ? shortName(u) : 'Пользователь удалён'}</span>
      })}
    </span>
  )
}

// Окно строки: роли (галочки) и люди — кто сейчас в списке (по роли или лично), исключённые, поиск «добавить человека».
function PickerDrawer({ picker, setting, users, roles, roleLabels, onClose, onSaved, save }) {
  const [draft, setDraft] = useState(() => ({ roles: [...setting.roles], added: [...setting.added], excluded: [...setting.excluded] }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const usersById = useMemo(() => new Map(users.map(u => [u.user_id, u])), [users])
  const assignable = useMemo(() => users.filter(isAssignableUser), [users])
  const inList = useMemo(() => effectiveCandidates(draft, users), [draft, users])
  const inListIds = useMemo(() => new Set(inList.map(u => u.user_id)), [inList])
  const roleSet = new Set(draft.roles)
  const addedSet = new Set(draft.added)
  const countByRole = useMemo(() => {
    const m = new Map()
    for (const u of assignable) m.set(u.role, (m.get(u.role) || 0) + 1)
    return m
  }, [assignable])
  const dirty = JSON.stringify([...draft.roles].sort()) !== JSON.stringify([...setting.roles].sort())
    || JSON.stringify([...draft.added].sort()) !== JSON.stringify([...setting.added].sort())
    || JSON.stringify([...draft.excluded].sort()) !== JSON.stringify([...setting.excluded].sort())

  const toggleRole = (key) => setDraft(d => ({ ...d, roles: d.roles.includes(key) ? d.roles.filter(r => r !== key) : [...d.roles, key] }))
  const addPerson = (userId) => {
    if (!userId) return
    const u = usersById.get(userId)
    setDraft(d => ({
      ...d,
      excluded: d.excluded.filter(id => id !== userId),
      // По роли он и так в списке — достаточно снять исключение.
      added: d.roles.includes(u?.role) || d.added.includes(userId) ? d.added : [...d.added, userId],
    }))
  }
  const removeAdded = (userId) => setDraft(d => ({ ...d, added: d.added.filter(id => id !== userId) }))
  const exclude = (userId) => setDraft(d => ({ ...d, added: d.added.filter(id => id !== userId), excluded: [...d.excluded, userId] }))
  const unexclude = (userId) => setDraft(d => ({ ...d, excluded: d.excluded.filter(id => id !== userId) }))

  const addOptions = assignable
    .filter(u => !inListIds.has(u.user_id))
    .sort((a, b) => personLabel(a).localeCompare(personLabel(b), 'ru'))
    .map(u => ({ value: u.user_id, label: personLabel(u), role: u.role }))

  const submit = async (e) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      await save(picker.key, draft)
      onSaved()
    } catch (err) {
      setError(err?.code === '42501' || /row-level security|permission/i.test(String(err?.message || ''))
        ? 'Нет права: настройку меняет только администратор.'
        : `Не удалось сохранить: ${err?.message || err}`)
      setSaving(false)
    }
  }

  return (
    <div className="adm-drawer-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <aside className="adm-drawer rsp-drawer" role="dialog" aria-modal="true" aria-label={`Кого можно выбрать: ${picker.label}`}>
        <header className="adm-drawer-header">
          <div>
            <h3>{picker.label}</h3>
            <p className="adm-drawer-sub">{picker.section} · {picker.page}</p>
          </div>
          <button type="button" className="adm-drawer-close" onClick={onClose} aria-label="Закрыть" disabled={saving}>×</button>
        </header>
        <form className="adm-drawer-body" onSubmit={submit} noValidate>
          {error && <div className="adm-drawer-error" role="alert">{error}</div>}

          <fieldset className="rsp-fieldset">
            <legend>Роли — все сотрудники роли</legend>
            <div className="rsp-roles">
              {roles.map((r) => (
                <label key={r.key} className={`rsp-role${roleSet.has(r.key) ? ' is-on' : ''}`}>
                  <input type="checkbox" checked={roleSet.has(r.key)} onChange={() => toggleRole(r.key)} />
                  <span className="rsp-role-label">{r.label}</span>
                  <span className="rsp-role-count">{countByRole.get(r.key) || 0}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="rsp-fieldset">
            <div className="rsp-legend">Добавить человека</div>
            <FilterDropdown
              className="rsp-add-fdrop"
              label=""
              searchable
              searchPlaceholder="Поиск по ФИО…"
              allLabel="Выберите сотрудника"
              value=""
              onChange={addPerson}
              options={addOptions}
              matchOption={matchPersonOption}
              disabled={addOptions.length === 0}
              renderOption={(o) => (
                <span className="rsp-opt"><span>{o.label}</span><small>{roleLabels[o.role] || o.role}</small></span>
              )}
            />
          </div>

          <div className="rsp-fieldset">
            <div className="rsp-legend">В списке выбора — {inList.length}</div>
            {inList.length === 0
              ? <p className="adm-drawer-note">Никого: выбрать ответственного будет не из кого.</p>
              : (
                <ul className="rsp-list">
                  {inList.map((u) => {
                    const byRole = roleSet.has(u.role)
                    return (
                      <li key={u.user_id} className="rsp-item">
                        <span className="rsp-item-name">{personLabel(u)}</span>
                        <RoleBadge roleKey={u.role} label={roleLabels[u.role]} />
                        <span className="rsp-item-src">{addedSet.has(u.user_id) && !byRole ? 'лично' : 'по роли'}</span>
                        {addedSet.has(u.user_id) && !byRole
                          ? <button type="button" className="rsp-link" onClick={() => removeAdded(u.user_id)}>Убрать</button>
                          : <button type="button" className="rsp-link" onClick={() => exclude(u.user_id)}>Исключить</button>}
                      </li>
                    )
                  })}
                </ul>
              )}
          </div>

          {draft.excluded.length > 0 && (
            <div className="rsp-fieldset">
              <div className="rsp-legend">Исключены — {draft.excluded.length}</div>
              <ul className="rsp-list">
                {draft.excluded.map((id) => {
                  const u = usersById.get(id)
                  return (
                    <li key={id} className="rsp-item is-excluded">
                      <span className="rsp-item-name">{u ? personLabel(u) : 'Пользователь удалён'}</span>
                      {u && <RoleBadge roleKey={u.role} label={roleLabels[u.role]} />}
                      <span className="rsp-item-src">не выбирается</span>
                      <button type="button" className="rsp-link" onClick={() => unexclude(id)}>Вернуть</button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          <p className="adm-drawer-note">
            Уже назначенные на странице остаются ответственными и после исключения — их видно с пометкой «не в списке», пока не
            переназначат.
          </p>

          <footer className="adm-drawer-footer">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Отмена</button>
            <button type="submit" className="btn-primary" disabled={saving || !dirty}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
          </footer>
        </form>
      </aside>
    </div>
  )
}

export default function ResponsibleTab({ availableRoles = [], roleLabels = {}, notify }) {
  const [settings, setSettings] = useState(null) // { pickers, rows, missing }
  const [users, setUsers] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(null) // ключ выбора

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [s, u] = await Promise.all([
        fetchResponsibleSettings(),
        fetchAllRows((from, to) => db.from('user_roles')
          .select('user_id, role, is_approved, counterparty_id, full_name, email')
          .order('user_id', { ascending: true })
          .range(from, to)),
      ])
      setSettings(s)
      setUsers(u || [])
    } catch (err) {
      setError(`Не удалось загрузить настройку: ${err?.message || err}`)
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const usersById = useMemo(() => new Map(users.map(u => [u.user_id, u])), [users])
  const roles = useMemo(() => availableRoles.filter(r => r.key !== 'contractor'), [availableRoles])
  // Строки таблицы — каталог кода; выбора нет в базе — он ещё не настраивается (нужна миграция этапа).
  const rows = useMemo(() => {
    const inDb = new Set((settings?.pickers || []).map(p => p.key))
    return RESPONSIBLE_PICKERS.map(p => ({
      ...p,
      inDb: inDb.has(p.key),
      setting: pickerSetting(settings?.rows, p.key),
    }))
  }, [settings])

  if (loading && !settings) return <div className="admin-loading">Загрузка настройки…</div>
  if (error) {
    return (
      <div className="rsp-state" role="alert">
        <p>{error}</p>
        <button type="button" className="btn-soft" onClick={load}>Повторить</button>
      </div>
    )
  }
  if (settings?.missing) {
    return (
      <div className="rsp-state" role="status">
        <p className="rsp-state-title">Настройка ответственных недоступна</p>
        <p>В базе не применена миграция 20270313_responsible_eligibility. Пока её нет, выборы на страницах работают по прежним
          правилам.</p>
      </div>
    )
  }

  const editingRow = rows.find(r => r.key === editing)
  return (
    <div className="rsp-pane">
      <div className="rsp-table-wrap">
        <table className="rsp-table">
          <colgroup>
            <col className="rsp-col-picker" /><col className="rsp-col-roles" /><col className="rsp-col-added" />
            <col className="rsp-col-excluded" /><col className="rsp-col-count" /><col className="rsp-col-act" />
          </colgroup>
          <thead>
            <tr>
              <th>Выбор на сайте</th>
              <th>Роли</th>
              <th>Добавлены лично</th>
              <th>Исключены</th>
              <th className="rsp-num">В списке</th>
              <th><span className="rsp-sr-only">Действия</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const count = r.inDb ? effectiveCandidates(r.setting, users).length : null
              return (
                <tr key={r.key} className={r.inDb ? '' : 'is-off'}>
                  <td data-label="Выбор на сайте">
                    <div className="rsp-picker">{r.label}</div>
                    <div className="rsp-sub">{r.section} · {r.page}</div>
                  </td>
                  <td data-label="Роли">
                    {r.setting.roles.length
                      ? <span className="rsp-chips">{r.setting.roles.map(k => <RoleBadge key={k} roleKey={k} label={roleLabels[k]} />)}</span>
                      : <span className="rsp-empty">—</span>}
                  </td>
                  <td data-label="Добавлены лично"><PeopleList ids={r.setting.added} usersById={usersById} /></td>
                  <td data-label="Исключены"><PeopleList ids={r.setting.excluded} usersById={usersById} /></td>
                  <td data-label="В списке" className="rsp-num">
                    {count === null ? <span className="rsp-empty" title="Нужна миграция этапа">нет в базе</span>
                      : <span className={count === 0 ? 'rsp-zero' : ''}>{count}</span>}
                  </td>
                  <td className="rsp-act">
                    {r.inDb && (
                      <button type="button" className="rsp-icon-btn" onClick={() => setEditing(r.key)}
                        aria-label={`Изменить: ${r.label} (${r.section})`} title="Изменить">
                        <IconEdit />
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {editingRow && (
        <PickerDrawer
          picker={editingRow}
          setting={editingRow.setting}
          users={users}
          roles={roles}
          roleLabels={roleLabels}
          save={(key, draft) => saveResponsibleSetting(key, settings.rows, draft)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            notify?.('ok', 'Настройка сохранена')
            load()
          }}
        />
      )}
    </div>
  )
}
