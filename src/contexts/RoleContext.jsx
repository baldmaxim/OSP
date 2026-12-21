import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { db, auth } from '../api'
import { ROLES, ROLE_LABELS, SECTIONS, hasSectionPermission } from './roleConstants'
import { useAvailableRoles } from './useAvailableRoles'
import { setCabinetPreview } from '../services/cabinetPreview'

// Справочник ролей для useAvailableRoles: системные первыми, затем по названию.
const loadRoles = () => db.from('roles').select('key, label, is_system')
  .order('is_system', { ascending: false })
  .order('label', { ascending: true })

// security fix: понятное сообщение при невозможности загрузить права (fail-closed).
const ROLE_LOAD_ERROR = 'Не удалось загрузить права доступа. Обновите страницу или обратитесь к администратору.'
// Роль не прочиталась из-за связи, а не из-за прав: так и говорим, чтобы
// администратор не думал, что у него отобрали доступ.
const NETWORK_ROLE_ERROR = 'Не удалось связаться с сервером, поэтому права доступа не загрузились. Проверьте подключение и нажмите «Повторить».'

// Временный сбой: обрыв связи, таймаут, истёкший токен после сна ноутбука.
// Раньше одна такая ошибка при открытии страницы выдавала администратору экран
// «Нет доступа» до перезагрузки.
function isTransientError(err) {
  const text = `${err?.code || ''} ${err?.name || ''} ${err?.message || ''}`
  return /Failed to fetch|NetworkError|Load failed|timed? ?out|AbortError|PGRST301|JWT expired|upstream|503|502|504/i.test(text)
}

// Запрос к базе с повторами на временных сбоях. build() должен вернуть новый
// запрос (результат { data, error }); при истёкшем токене сначала обновляем сессию.
async function queryWithRetry(build) {
  const delays = [0, 700, 1500, 3000]
  let result = null
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    result = await build()
    if (!result.error || !isTransientError(result.error)) return result
    if (/PGRST301|JWT expired/i.test(`${result.error.code} ${result.error.message}`)) {
      try { await auth.refreshSession() } catch { /* следующая попытка покажет */ }
    }
  }
  return result
}

const RoleContext = createContext()

// Роли и разделы — в roleConstants.js (их берут и тестовые стенды); отсюда
// реэкспортируются, чтобы прежние импорты из RoleContext не менялись.
export { ROLES, ROLE_LABELS, SECTIONS }

// Суперадминистратор — только по таблице superadmins в базе: признак отдаёт сервер (/api/auth/me → isSuperadmin).
// Почты в коде нет; строку ролей суперадминистратора страница не меняет — права в базе ему даёт is_admin().

export function RoleProvider({ children }) {
  // security fix (fail-closed): роль НЕ берём из localStorage как источник истины —
  // только из Supabase после успешной проверки. Init = null, доступ закрыт, пока роль
  // не подтверждена БД. localStorage используется лишь как подсказка для восстановления
  // вида подрядчика (захватываем её в ref ДО того, как persist-эффект перезапишет ключ).
  const initialSavedRole = useRef(localStorage.getItem('userRole'))
  const [role, setRole] = useState(null)
  const [contractorInfo, setContractorInfo] = useState(() => {
    const saved = localStorage.getItem('contractorInfo')
    return saved ? JSON.parse(saved) : null
  })
  const [user, setUser] = useState(null)
  // Кто вошёл — для событий входа из других вкладок (подписка живёт дольше одного отрисовывания).
  const userIdRef = useRef(null)
  useEffect(() => { userIdRef.current = user?.id ?? null }, [user])
  const [authLoading, setAuthLoading] = useState(true)
  // Свой вход (tender.su10.ru): временный пароль надо сменить до работы; закончившаяся сессия — окно повторного
  // входа поверх страницы, без потери набранного.
  const [mustChangePassword, setMustChangePassword] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  // security fix: ошибка загрузки роли/прав → fail-closed (экран ошибки, НЕ admin).
  const [roleError, setRoleError] = useState(null)
  const [permissions, setPermissions] = useState({}) // { section: { can_view, can_edit } }
  const [userProfile, setUserProfile] = useState({ full_name: '' })
  // Динамический справочник ролей из БД (таблица roles): читается при входе и при смене пользователя
  const [availableRoles, fetchAvailableRoles] = useAvailableRoles(user?.id ?? null, loadRoles)

  // ── Режим «посмотреть глазами роли» (только для администратора) ──────────
  // Администратору нужно проверять, что видит инженер, юрист или подрядчик, не
  // заводя себе отдельные учётки. Храним в sessionStorage: режим переживает
  // перезагрузку страницы (иначе не посмотреть, что при входе видит роль), но
  // не тянется в другие вкладки и не остаётся навсегда.
  //
  // ВАЖНО: это предпросмотр ИНТЕРФЕЙСА. Запросы по-прежнему идут под реальным
  // пользователем, поэтому ограничения самой базы (RLS) остаются администраторскими:
  // режим показывает меню, разделы и кнопки роли, а не её доступ к строкам БД.
  const [preview, setPreview] = useState(() => {
    try {
      const saved = sessionStorage.getItem('rolePreview')
      return saved ? JSON.parse(saved) : null
    } catch {
      return null
    }
  })

  // Сводный лейбл-маппинг: динамический из БД + статический фоллбэк
  const dynamicRoleLabels = availableRoles.reduce((acc, r) => {
    acc[r.key] = r.label
    return acc
  }, { ...ROLE_LABELS })

  // Загрузить права для роли. Возвращает true при успехе, false при ошибке —
  // вызывающий сам решает, что делать (fail-closed для не-админа).
  const fetchPermissions = useCallback(async (userRole) => {
    if (!userRole || userRole === ROLES.CONTRACTOR) {
      setPermissions({})
      return true
    }
    try {
      const { data, error } = await queryWithRetry(() => db
        .from('role_permissions')
        .select('section, can_view, can_edit')
        .eq('role', userRole))

      if (error) throw error

      const perms = {}
      ;(data || []).forEach(p => {
        perms[p.section] = { can_view: p.can_view, can_edit: p.can_edit }
      })
      setPermissions(perms)
      return true
    } catch (err) {
      console.error('Ошибка загрузки прав:', err.message)
      setPermissions({})
      return false
    }
  }, [])

  // Сбросить доступ в безопасное состояние (fail-closed). Никогда не выдаёт admin.
  const denyAccess = useCallback((message) => {
    setRole(null)
    setPermissions({})
    setUserProfile({ full_name: '' })
    if (message) setRoleError(message)
  }, [])

  // Загрузить роль пользователя из БД.
  // security fix: НИКОГДА не выдаём admin при ошибке/пустом ответе/недоступности БД.
  // admin назначается только если роль admin реально подтверждена данными из Supabase.
  // Привязанные объекты сотрудника: массив object_ids, с откатом на одиночный
  // object_id (если миграция ещё не применена). Пустой массив = офис (видит всё).
  const resolveObjectIds = (row) => {
    if (Array.isArray(row?.object_ids) && row.object_ids.length) return row.object_ids
    if (row?.object_id) return [row.object_id]
    return []
  }

  const fetchUserRole = useCallback(async (userId, userEmail, { isSuperadmin = false } = {}) => {
    const isSuperAdmin = isSuperadmin === true
    setRoleError(null)

    try {
      // select('*') — устойчиво к порядку миграций: колонка object_ids появляется
      // только после миграции 20260730; если её ещё нет, просто отсутствует в data,
      // а resolveObjectIds() откатывается на одиночный object_id. Так вход не ломается.
      const { data, error } = await queryWithRetry(() => db
        .from('user_roles')
        .select('*')
        .eq('user_id', userId)
        .single())

      if (error && error.code !== 'PGRST116') throw error // PGRST116 = not found

      if (data) {
        if (isSuperAdmin) {
          // Суперадмин всегда admin в интерфейсе; права в базе ему даёт is_admin() (таблица superadmins), строку ролей не трогаем.
          await fetchPermissions(ROLES.ADMIN)
          setUserProfile({ full_name: data.full_name || '', work_phone: data.work_phone || '', work_email: data.work_email || '', created_at: data.created_at || '', object_ids: resolveObjectIds(data) })
          setRole(ROLES.ADMIN)
          return
        }
        if (data.is_blocked) {
          await auth.signOut()
          throw new Error('ACCOUNT_BLOCKED')
        }
        if (!data.is_approved) {
          await auth.signOut()
          throw new Error('PENDING_APPROVAL')
        }
        // Роль подтверждена БД. Грузим права; для НЕ-админа провал прав = fail-closed.
        const permsOk = await fetchPermissions(data.role)
        if (data.role !== ROLES.ADMIN && !permsOk) {
          denyAccess(ROLE_LOAD_ERROR)
          return
        }
        setUserProfile({ full_name: data.full_name || '', work_phone: data.work_phone || '', work_email: data.work_email || '', created_at: data.created_at || '', object_ids: resolveObjectIds(data) })
        setRole(data.role)
      } else {
        if (isSuperAdmin) {
          // Суперадмин без строки ролей — admin в интерфейсе; строку не заводим (права в базе — по таблице superadmins).
          await fetchPermissions(ROLES.ADMIN)
          setRole(ROLES.ADMIN)
          return
        }
        // Обычный пользователь — заявка (pending), доступ закрыт до подтверждения админом. При своём входе
        // заявку создаёт сервер при входе — здесь её не вставляем.
        if (!auth.isOwn) {
          await db
            .from('user_roles')
            .insert([{ user_id: userId, email: userEmail, role: 'engineer', is_approved: false }])
        }

        await auth.signOut()
        throw new Error('PENDING_APPROVAL')
      }
    } catch (err) {
      if (err.message === 'PENDING_APPROVAL' || err.message === 'ACCOUNT_BLOCKED') throw err
      // security fix (fail-closed): ошибка/недоступность БД/RLS → НЕ admin, а отказ.
      console.error('Ошибка загрузки роли:', err.message)
      denyAccess(isTransientError(err) ? NETWORK_ROLE_ERROR : ROLE_LOAD_ERROR)
    }
  }, [fetchPermissions, denyAccess])

  // Организация подрядчика берётся ТОЛЬКО из базы: user_roles.counterparty_id —
  // это та же привязка, по которой работает RLS согласования договоров
  // (миграция 20260815). Раньше кабинет доверял выбору из списка на странице
  // входа и подсказке localStorage, то есть любой подрядчик мог открыть чужие
  // тендеры, выбрав другую организацию.
  const resolveContractorCounterparty = useCallback(async (userId) => {
    const { data, error } = await db
      .from('user_roles')
      // '*' а не список: is_blocked есть только после миграции 20260920.
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
    if (error) throw error
    if (!data) return { row: null, counterparty: null }
    if (!data.counterparty_id) return { row: data, counterparty: null }
    // Название — функцией (миграция 20261201); функции ещё нет — чтением карточки, как раньше.
    const { data: orgName } = await db.rpc('contractor_org_name')
    let name = orgName
    if (!name) {
      const { data: cp } = await db
        .from('counterparties')
        .select('name')
        .eq('id', data.counterparty_id)
        .maybeSingle()
      name = cp?.name
    }
    return {
      row: data,
      // selfRegistered — учётка заведена регистрацией на сайте: кабинет без файлов и договоров. Подсказка интерфейсу, решает сервер.
      counterparty: { id: data.counterparty_id, name: name || 'Организация', selfRegistered: data.self_registered === true },
    }
  }, [])

  // Свой вход: кто это — сотрудник или подрядчик — решает строка user_roles, а не подсказка браузера. Подрядчик
  // без организации кабинета не получает (кабинет показывать не от чьего имени).
  const applyOwnRole = useCallback(async (u) => {
    const { row, counterparty } = await resolveContractorCounterparty(u.id)
    if (row && (row.counterparty_id || row.role === ROLES.CONTRACTOR)) {
      if (row.is_blocked) throw new Error('ACCOUNT_BLOCKED')
      if (!row.is_approved) throw new Error('PENDING_APPROVAL')
      if (!counterparty) throw new Error('NO_COUNTERPARTY')
      setRole(ROLES.CONTRACTOR)
      setContractorInfo(counterparty)
      setPermissions({})
      return ROLES.CONTRACTOR
    }
    setContractorInfo(null)
    await fetchUserRole(u.id, u.email, { isSuperadmin: u.isSuperadmin === true })
    return null
  }, [resolveContractorCounterparty, fetchUserRole])

  // Инициализация входа (Supabase Auth или свой вход — src/api/auth.js)
  useEffect(() => {
    auth.getSession().then(async ({ data: { session } }) => {
      const u = session?.user ?? null
      setUser(u)
      if (u && session?.mustChange) {
        // Временный пароль: сначала смена (форма — на странице входа), права — после неё.
        setMustChangePassword(true)
        denyAccess(null)
      } else if (u && auth.isOwn) {
        try {
          await applyOwnRole(u)
        } catch (err) {
          if (['PENDING_APPROVAL', 'ACCOUNT_BLOCKED', 'NO_COUNTERPARTY'].includes(err.message)) {
            await auth.signOut()
            setUser(null)
            denyAccess(null)
          } else {
            console.error('Не удалось загрузить роль:', err.message)
            denyAccess(isTransientError(err) ? NETWORK_ROLE_ERROR : ROLE_LOAD_ERROR)
          }
        }
      } else if (u) {
        // Восстановление вида подрядчика — по подсказке из localStorage (захвачена в ref
        // до того, как persist-эффект мог её перезаписать). Подрядчик — минимальные права.
        if (initialSavedRole.current === ROLES.CONTRACTOR) {
          // Подсказка localStorage говорит только «это был кабинет подрядчика».
          // Кто именно — спрашиваем у базы: значение в localStorage правится руками.
          try {
            const { row, counterparty } = await resolveContractorCounterparty(u.id)
            if (row && row.is_approved && counterparty) {
              setRole(ROLES.CONTRACTOR)
              setContractorInfo(counterparty)
            } else if (row && !row.counterparty_id) {
              // Логин оказался сотрудником — восстанавливаем как сотрудника.
              await fetchUserRole(u.id, u.email)
            } else {
              denyAccess(null)
              setContractorInfo(null)
            }
          } catch (err) {
            console.error('Не удалось восстановить кабинет подрядчика:', err.message)
            denyAccess(ROLE_LOAD_ERROR)
            setContractorInfo(null)
          }
        } else {
          try {
            await fetchUserRole(u.id, u.email)
          } catch (err) {
            if (err.message === 'PENDING_APPROVAL' || err.message === 'ACCOUNT_BLOCKED') {
              setUser(null)
              denyAccess(null)
            }
          }
        }
      } else {
        denyAccess(null)
        setContractorInfo(null)
      }
      setAuthLoading(false)
    })

    // Реагируем только на ВЫХОД. Вход/обновление токена обрабатывают getSession (старт)
    // и функции входа — чтобы не сбросить authLoading в false до проверки роли (иначе
    // во время проверки могли бы отрендериться внутренние страницы с непроверенной ролью).
    // Свой вход: сессия закончилась — окно повторного входа (страница и формы остаются); временный
    // пароль — форма смены; вошли в другой вкладке — сверяемся.
    const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
      if (event === 'SESSION_EXPIRED') { setSessionExpired(true); return }
      if (event === 'PASSWORD_CHANGE_REQUIRED') { setMustChangePassword(true); return }
      if (event === 'SIGNED_IN_ELSEWHERE') {
        // Вошли в другой вкладке или в окне повторного входа через СУ-10. Другой человек — перезагрузка: чужие данные на
        // экране не остаются.
        auth.getSession().then(({ data }) => {
          if (!data.session) return
          if (userIdRef.current && data.session.user?.id !== userIdRef.current) { window.location.reload(); return }
          setSessionExpired(false)
        })
        return
      }
      // Вышли в другой вкладке: при входе через СУ-10 — страница входа без автоперехода (вход СУ-10 мог ещё не закрыться).
      if (event === 'SIGNED_OUT_ELSEWHERE' && auth.isSso) {
        auth.markLeaving()
        window.location.assign('/login?sso=logout')
      }
      const u = session?.user ?? null
      if (!u) {
        setUser(null)
        denyAccess(null)
        setContractorInfo(null)
        setAuthLoading(false)
      }
    })

    return () => subscription.unsubscribe()
  }, [fetchUserRole, denyAccess, resolveContractorCounterparty, applyOwnRole])

  // Persist
  useEffect(() => {
    if (role) localStorage.setItem('userRole', role)
    else localStorage.removeItem('userRole')
  }, [role])

  useEffect(() => {
    if (contractorInfo) localStorage.setItem('contractorInfo', JSON.stringify(contractorInfo))
    else localStorage.removeItem('contractorInfo')
  }, [contractorInfo])

  // Вход сотрудника
  const loginWithPassword = async (email, password) => {
    const { data, error } = await auth.signInWithPassword({ email, password })
    if (error) throw error
    setUser(data.user)
    if (auth.isOwn) {
      // Свой вход: время входа отмечает сервер; временный пароль — сначала смена.
      setSessionExpired(false)
      if (data.mustChange) { setMustChangePassword(true); return data }
      try {
        await applyOwnRole(data.user)
      } catch (err) {
        await auth.signOut()
        setUser(null)
        throw err
      }
      return data
    }
    await fetchUserRole(data.user.id, email)
    setContractorInfo(null)
    // Фиксируем момент входа через SECURITY DEFINER RPC — чтобы не выдавать
    // обычным пользователям прямой UPDATE на user_roles (RLS, security task).
    try {
      const { error: loginErr } = await db.rpc('touch_last_login')
      if (loginErr) console.error('Не удалось обновить last_login_at:', loginErr.message)
    } catch (err) {
      console.error('Не удалось обновить last_login_at:', err?.message || err)
    }
    return data
  }

  // Вход подрядчика. Организацию НЕ принимаем от клиента — берём привязку логина
  // из user_roles.counterparty_id: иначе достаточно было выбрать в списке чужую
  // компанию, чтобы увидеть её тендеры и сметы.
  const loginAsContractor = async (email, password) => {
    const { data, error } = await auth.signInWithPassword({ email, password })
    if (error) throw error
    if (auth.isOwn) {
      setUser(data.user)
      setSessionExpired(false)
      if (data.mustChange) { setMustChangePassword(true); return data }
      let kind
      try {
        kind = await applyOwnRole(data.user)
      } catch (err) {
        await auth.signOut()
        setUser(null)
        throw err
      }
      if (kind !== ROLES.CONTRACTOR) {
        // Вход сотрудника через страницу подрядчика — как раньше: кабинет подрядчика не от чьего имени.
        await auth.signOut()
        setUser(null)
        denyAccess(null)
        throw new Error('NO_COUNTERPARTY')
      }
      return data
    }

    const { row, counterparty } = await resolveContractorCounterparty(data.user.id)

    if (!row) {
      // Первый вход после регистрации: превращаем данные аккаунта в заявку.
      // Роль строго 'contractor' — политика БД другие роли при саморегистрации
      // не принимает, а привязку к организации ставит администратор.
      const meta = data.user.user_metadata || {}
      await db
        .from('user_roles')
        .insert([{
          user_id: data.user.id,
          email,
          role: 'contractor',
          is_approved: false,
          full_name: meta.full_name || null,
          work_phone: meta.phone || null,
          requested_company: meta.company || null,
        }])
      await auth.signOut()
      throw new Error('PENDING_APPROVAL')
    }
    if (row.is_blocked) {
      await auth.signOut()
      throw new Error('ACCOUNT_BLOCKED')
    }
    if (!row.is_approved) {
      await auth.signOut()
      throw new Error('PENDING_APPROVAL')
    }
    if (!counterparty) {
      // Логин подтверждён, но не привязан к организации — кабинет показывать не от
      // чьего имени. Привязку ставит администратор в карточке пользователя.
      await auth.signOut()
      throw new Error('NO_COUNTERPARTY')
    }

    setUser(data.user)
    setRole(ROLES.CONTRACTOR)
    setContractorInfo(counterparty)
    setPermissions({})
    try {
      const { error: loginErr } = await db.rpc('touch_last_login')
      if (loginErr) console.error('Не удалось обновить last_login_at:', loginErr.message)
    } catch (err) {
      console.error('Не удалось обновить last_login_at:', err?.message || err)
    }
    return data
  }

  // Регистрация. `meta` уходит в user_metadata аккаунта: подтверждение почты
  // включено, поэтому на момент регистрации сессии ещё нет и строку заявки в
  // user_roles создать нельзя — данные подрядчика (компания, ФИО, телефон)
  // доезжают вместе с аккаунтом и превращаются в заявку при первом входе.
  // Куда вернёт ссылка из письма: на страницу входа того же сайта, где
  // регистрировались, — там показывается, подтвердилась ли почта. Адрес должен
  // быть в Supabase → Auth → URL Configuration → Redirect URLs, иначе Supabase
  // вернёт на Site URL (подтверждение от этого не ломается).
  const confirmRedirectUrl = (contractor) =>
    `${window.location.origin}${contractor ? '/partner' : '/login'}`

  const signUp = async (email, password, meta = null) => {
    const options = { emailRedirectTo: confirmRedirectUrl(meta?.kind === 'contractor') }
    if (meta) options.data = meta
    const { data, error } = await auth.signUp({ email, password, options })
    if (error) throw error
    // Если в Supabase выключено подтверждение почты, signUp сразу отдаёт сессию.
    // Входить так нельзя — доступ открывает администратор (is_approved), а заявка
    // в user_roles создаётся при первом входе. Поэтому сессию закрываем, а экран
    // регистрации по флагу показывает, отправлялось ли письмо.
    const needsEmailConfirmation = !data?.session
    if (data?.session) await auth.signOut()
    return { ...data, needsEmailConfirmation }
  }

  // Повторное письмо подтверждения: ссылка из прежнего письма устарела (срок
  // жизни ограничен) или отменена следующей попыткой регистрации.
  const resendConfirmation = async (email, { contractor = false } = {}) => {
    const { error } = await auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: confirmRedirectUrl(contractor) },
    })
    if (error) throw error
  }

  // Обновить профиль
  const updateProfile = async (profileData) => {
    if (!user) throw new Error('Не авторизован')
    const updates = {}
    if (profileData.full_name !== undefined) updates.full_name = profileData.full_name
    if (profileData.work_phone !== undefined) updates.work_phone = profileData.work_phone
    if (profileData.work_email !== undefined) updates.work_email = profileData.work_email

    // Своя строка — функцией базы (20270120): ФИО, телефон и почта, больше ничего; прямая правка user_roles — администратору.
    // Нет функции (база раньше миграции) — прежний запрос. Пустое поле — очистить ('' — функция понимает так).
    const { error: rpcError } = await db.rpc('profile_update_own', {
      p_full_name: updates.full_name ?? null,
      p_work_phone: updates.work_phone ?? null,
      p_work_email: updates.work_email ?? null,
    })
    if (rpcError && rpcError.code !== 'PGRST202') throw rpcError
    if (rpcError) {
      const { error } = await db
        .from('user_roles')
        .update(updates)
        .eq('user_id', user.id)
      if (error) throw error
    }
    setUserProfile(prev => ({ ...prev, ...updates }))
  }

  // Свой вход: смена пароля (в том числе временного). Новая сессия выдаётся сервером; права — заново.
  const changePassword = async (currentPassword, newPassword) => {
    await auth.changePassword({ currentPassword, newPassword })
    setMustChangePassword(false)
    const { data } = await auth.getSession()
    const u = data.session?.user ?? null
    setUser(u)
    if (u) await applyOwnRole(u)
  }

  // Свой вход: повторный вход в окне поверх страницы. Вошёл другой человек — страница перезагружается
  // (чужие данные на экране не остаются).
  const relogin = async (password) => {
    const { data, error } = await auth.signInWithPassword({ email: user?.email, password })
    if (error) throw error
    if (data.user?.id !== user?.id) { window.location.reload(); return }
    setSessionExpired(false)
  }

  // Выход
  const logout = async ({ everywhere = false } = {}) => {
    // Вход через СУ-10: сервер отдаёт адрес выхода из СУ-10 — после сброса состояния страница уходит туда. Флаг «выходим» —
    // до выхода: страница входа, на которую сразу перерисуется приложение, не должна сама начать вход СУ-10 и перебить выход.
    if (auth.isSso) auth.markLeaving()
    const out = everywhere && auth.isOwn ? await auth.logoutAll() : await auth.signOut()
    // Сервер не подтвердил выход — сеанс может быть жив: состояние не сбрасываем, вызывающий показывает причину.
    if (out?.error) {
      if (auth.isSso) auth.unmarkLeaving()
      throw Object.assign(new Error('Не удалось выйти: сеанс на сервере не завершён. Проверьте связь и повторите.'), { cause: out.error })
    }
    const endSessionUrl = out?.endSessionUrl || null
    setMustChangePassword(false)
    setSessionExpired(false)
    // Предпросмотр роли — состояние сессии администратора, при выходе снимаем.
    setPreview(null)
    setRole(null)
    setContractorInfo(null)
    setUser(null)
    setPermissions({})
    setRoleError(null)
    setUserProfile({ full_name: '', work_phone: '', work_email: '', created_at: '' })
    if (endSessionUrl || auth.isSso) {
      // Выход из СУ-10 (или, если адреса нет, страница входа без автоперехода: живой вход СУ-10 вернул бы обратно).
      window.location.assign(endSessionUrl || '/login?sso=logout')
      // Страница уходит: вызывающие (меню, профиль) не должны перебить переход своим «/login» — обещание не завершается.
      await new Promise(() => {})
    }
  }

  // ── Предпросмотр роли ────────────────────────────────────────────────────
  // Реальные права (по ним решаем, можно ли вообще включать режим и кто может
  // из него выйти) — считаются ДО подмены.
  const realIsAdmin = role === ROLES.ADMIN
  const realIsSuperAdmin = user?.isSuperadmin === true
  const canPreviewRoles = realIsAdmin || realIsSuperAdmin
  // Режим считается активным, только если его включил тот, кому это разрешено:
  // подложенный в sessionStorage ключ сам по себе прав не меняет (он их только
  // сужает, но проверка всё равно нужна — иначе режим «залипнет» у обычного
  // сотрудника, открывшего вкладку после админа).
  const previewActive = !!preview && canPreviewRoles

  useEffect(() => {
    try {
      if (previewActive) sessionStorage.setItem('rolePreview', JSON.stringify(preview))
      else sessionStorage.removeItem('rolePreview')
    } catch { /* приватный режим браузера — не критично */ }
  }, [preview, previewActive])

  // Включить предпросмотр: грузим права выбранной роли из той же таблицы, что и
  // при обычном входе, — иначе «как видит роль» расходилось бы с реальностью.
  const startRolePreview = useCallback(async (previewRoleKey, options = {}) => {
    if (!canPreviewRoles) throw new Error('Режим доступен только администратору')
    if (!previewRoleKey) throw new Error('Не выбрана роль')
    let perms = {}
    if (previewRoleKey !== ROLES.CONTRACTOR && previewRoleKey !== ROLES.ADMIN) {
      const { data, error } = await db
        .from('role_permissions')
        .select('section, can_view, can_edit')
        .eq('role', previewRoleKey)
      if (error) throw error
      ;(data || []).forEach(pRow => {
        perms[pRow.section] = { can_view: pRow.can_view, can_edit: pRow.can_edit }
      })
    }
    setPreview({
      role: previewRoleKey,
      permissions: perms,
      // Привязка к объектам: у руководителя строительства от неё зависит половина
      // интерфейса, поэтому её тоже можно смоделировать.
      objectIds: Array.isArray(options.objectIds) ? options.objectIds : [],
      // Для подрядчика нужна организация — под неё фильтруется весь кабинет.
      counterparty: options.counterparty || null,
      // Учётка организации (user_roles.user_id), от имени которой смотрит администратор: список кабинета применяет её правило (с
      // регистрации или обычная), итог завершённого тендера — bid_tender_result(p_tender, p_account). Пусто — просмотр по организации,
      // как раньше (первая учётка организации). Переживает F5 вместе со всем состоянием просмотра (sessionStorage).
      accountId: previewRoleKey === ROLES.CONTRACTOR && options.accountId ? String(options.accountId) : null,
      startedAt: new Date().toISOString(),
    })
  }, [canPreviewRoles])

  const stopRolePreview = useCallback(() => setPreview(null), [])

  // Черновик просмотра кабинета подрядчика (services/cabinetPreview.js) живёт, пока идёт просмотр от имени подрядчика: вышли — записи
  // кабинета снова идут на сервер, а страницы сотрудника не подмешивают чужой черновик.
  useEffect(() => {
    if (!previewActive || preview?.role !== ROLES.CONTRACTOR) setCabinetPreview(null)
  }, [previewActive, preview])

  // Проверки. Всё, что ниже, работает с ЭФФЕКТИВНОЙ ролью: в режиме
  // предпросмотра интерфейс должен вести себя ровно как у выбранной роли.
  const effectiveRole = previewActive ? preview.role : role
  const effectivePermissions = previewActive ? preview.permissions : permissions
  const isAdmin = effectiveRole === ROLES.ADMIN
  // Суперадмин всегда имеет доступ к админ-функциям — но не в режиме
  // предпросмотра: иначе «Администрирование» осталось бы видно у любой роли и
  // проверить меню было бы нельзя.
  const isSuperAdmin = realIsSuperAdmin && !previewActive
  const isEmployee = effectiveRole !== null && effectiveRole !== ROLES.CONTRACTOR
  const isContractor = effectiveRole === ROLES.CONTRACTOR
  const isLoggedIn = effectiveRole !== null && user !== null

  // Scope доступа по объектам:
  // []            → видит все объекты (админ или офисный сотрудник без привязки)
  // [uuid, ...]   → видит только перечисленные объекты
  // Мемоизируем: массив кладётся в зависимости useEffect потребителей, а новая
  // ссылка каждый рендер вызвала бы циклы перезапросов.
  const scopedObjectIds = useMemo(
    () => {
      if (previewActive) return preview.role === ROLES.ADMIN ? [] : (preview.objectIds || [])
      return isAdmin ? [] : (userProfile?.object_ids || [])
    },
    [previewActive, preview, isAdmin, userProfile?.object_ids]
  )

  // Проверка прав по разделу
  // Суперадмину доступ к разделу admin предоставляется всегда, даже если он переключился на другую роль.
  const permissionContext = { role: effectiveRole, permissions: effectivePermissions, isSuperAdmin, previewActive }
  const canView = (section) => hasSectionPermission(permissionContext, section, 'view')
  const canEdit = (section) => hasSectionPermission(permissionContext, section, 'edit')

  // Обновить права (после изменения в админке)
  const refreshPermissions = () => {
    if (role && role !== ROLES.CONTRACTOR) {
      fetchPermissions(role)
    }
  }

  return (
    <RoleContext.Provider value={{
      role: effectiveRole,
      user,
      // В предпросмотре подрядчика кабинет фильтруется по выбранной организации.
      contractorInfo: previewActive && preview.role === ROLES.CONTRACTOR
        ? preview.counterparty
        : contractorInfo,
      // Учётка, от имени которой смотрят кабинет подрядчика (см. startRolePreview); вне такого просмотра — null.
      previewAccountId: previewActive && preview.role === ROLES.CONTRACTOR ? (preview.accountId || null) : null,
      permissions: effectivePermissions,
      isAdmin,
      isSuperAdmin,
      isEmployee,
      isContractor,
      isLoggedIn,
      authLoading,
      roleError,
      loginWithPassword,
      loginAsContractor,
      signUp,
      resendConfirmation,
      logout,
      canView,
      canEdit,
      userProfile,
      updateProfile,
      refreshPermissions,
      ROLES,
      ROLE_LABELS,
      SECTIONS,
      availableRoles,
      roleLabels: dynamicRoleLabels,
      refreshAvailableRoles: fetchAvailableRoles,
      scopedObjectIds,
      // Режим «посмотреть глазами роли»
      realRole: role,
      canPreviewRoles,
      previewActive,
      previewRole: previewActive ? preview.role : null,
      previewInfo: previewActive ? preview : null,
      startRolePreview,
      stopRolePreview,
      // Свой вход (tender.su10.ru): ownAuth — своя сессия (пароль ОСП или СУ-10); passwordAuth — пароль ОСП (форма,
      // смена пароля, временные пароли); ssoAuth — вход через СУ-10 (Keycloak), ssoLinks — его профиль и управление доступом.
      ownAuth: auth.isOwn,
      passwordAuth: auth.isPassword,
      ssoAuth: auth.isSso,
      ssoLinks: auth.ssoLinks,
      mustChangePassword,
      sessionExpired,
      changePassword,
      relogin,
      adminCreateUser: auth.adminCreateUser,
      adminResetPassword: auth.adminResetPassword,
    }}>
      {children}
    </RoleContext.Provider>
  )
}

export function useRole() {
  const context = useContext(RoleContext)
  if (!context) {
    throw new Error('useRole must be used within a RoleProvider')
  }
  return context
}
