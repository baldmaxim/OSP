import { useEffect, useRef, useState } from 'react'
import { estimat } from '../../api/estimat'
import { ESTIMAT_ERROR_TEXT } from '../../api/estimatClient'
import '../tender-screen/staff/LiveVor.css'

// Только сопоставление объекта и пилот. Источник конкретной ВОР связывается
// самим EstiMat; ключи интеграции здесь не выдаются и не отображаются.
export default function EstimatAdminTab() {
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [objectId, setObjectId] = useState('')
  const [search, setSearch] = useState('')
  const [projects, setProjects] = useState(null)
  const [busy, setBusy] = useState(false)
  const active = useRef(true), ctl = useRef(null), work = useRef(false), request = useRef(0)
  const load = async signal => {
    const data = await estimat.status({ signal })
    if (!signal?.aborted && active.current) { setStatus(data); setError(null) }
    return data
  }
  const reload = async () => {
    const id = ++request.current
    ctl.current?.abort()
    const ac = new AbortController(); ctl.current = ac
    setLoading(true); setError(null)
    try { await load(ac.signal) }
    catch (err) { if (active.current && !ac.signal.aborted) { setStatus(null); setError(err.message) } }
    finally { if (active.current && id === request.current) setLoading(false) }
  }
  useEffect(() => {
    active.current=true
    reload()
    return () => { active.current=false; request.current+=1; ctl.current?.abort() }
    // Перечитываем состояние только при открытии вкладки/явной команде.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const binding = status?.bindings?.find(b => b.objectId === objectId)
  const canChange = status?.schemaReady === true && status.disabledReason !== 'read_only' && !loading && !error && !busy
  const run = async (fn, refresh = true) => {
    if (work.current) return
    work.current=true;setBusy(true);setError(null)
    const ac=new AbortController();ctl.current?.abort();ctl.current=ac
    try {
      const result=await fn(ac.signal)
      if (ac.signal.aborted || !active.current) return
      if (refresh) { await load(ac.signal); setProjects(null) }
      else setProjects(result.projects || [])
    } catch (err) {
      if (!ac.signal.aborted && active.current) {
        setError(err.message)
        if (refresh) { try { await load(ac.signal) } catch { setStatus(null) } setError(err.message) }
      }
    } finally { work.current=false;if(active.current)setBusy(false) }
  }
  const object = status?.objects?.find(o=>o.objectId===objectId)
  const readonly = status?.disabledReason === 'read_only'
  return <section className="lv-card estimat-admin" aria-label="Настройка EstiMat">
    <div className="lv-title-row"><div><h3>EstiMat · объекты и пилот</h3><span className="lv-subtitle">Связи отдельных ВОР задаются в EstiMat, а не в ОСП.</span></div>
      <button className="btn-secondary btn-sm" disabled={loading||busy} onClick={reload}>Обновить состояние</button></div>
    {loading && <div className="lv-note">Загрузка состояния…</div>}
    {error && <div className="lv-alert" role="alert">{error}</div>}
    {status && <>
      <div className="lv-meta">
        <div><b>Готовность:</b> <span className={`lv-badge ${status.enabled?'lv-ok':'lv-warn'}`}>{status.enabled?'Готово':status.disabledMessage || ESTIMAT_ERROR_TEXT[status.disabledReason] || 'Интеграция недоступна'}</span></div>
        <div><b>Схема:</b> {status.schemaReady?'готова':'не готова'}</div>
        <div><b>Живые ВОР:</b> {status.liveEnabled?'включены':'выключены'}</div>
        <div><b>API EstiMat:</b> {status.connection?.apiVersion || status.connection?.key?.apiVersion || '—'}</div>
        <div><b>Контракт:</b> {status.connection?.contractSha256 || status.connection?.key?.contractSha256 || '—'}</div>
      </div>
      <label className="lv-select">Объект ОСП <select value={objectId} disabled={busy||loading} onChange={e=>{setObjectId(e.target.value);setProjects(null);setSearch('');setError(null)}}>
        <option value="">Выберите объект</option>
        {(status.objects||[]).map(o=><option key={o.objectId} value={o.objectId}>{o.objectName}</option>)}
      </select></label>
      {object && <div className="lv-release">
        <div><b>Проект EstiMat:</b> {binding ? [binding.projectCode,binding.projectName||binding.projectId].filter(Boolean).join(' · ') : 'Не привязан'}</div>
        {binding && <>
          <div className="lv-note">Привязка: {binding.liveEnabled?'пилот включён':'пилот выключен'}</div>
          <div className="lv-actions"><button className="btn-secondary btn-sm" disabled={!canChange} onClick={()=>window.confirm(binding.liveEnabled?'Выключить пилот объекта? Живые связи будут заморожены.':'Включить пилот объекта?')&&run(signal=>estimat.setLive(objectId,!binding.liveEnabled,{signal}))}>{binding.liveEnabled?'Выключить пилот':'Включить пилот'}</button>
            <button className="btn-secondary btn-sm" disabled={!canChange} onClick={()=>window.confirm('Удалить привязку объекта? История ВОР сохранится, живые связи будут заморожены.')&&run(signal=>estimat.deleteBinding(objectId,{signal}))}>Удалить привязку</button></div>
        </>}
        <div className="lv-compare"><label>Поиск проектов <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Код или наименование" maxLength={200}/></label>
          <button className="btn-secondary btn-sm" disabled={busy||loading||!status.schemaReady} onClick={()=>run(signal=>estimat.projects({objectId,q:search,signal}),false)}>Найти проекты</button></div>
        {projects && <div className="lv-projects">{projects.length===0?<div className="lv-note">Проекты не найдены</div>:projects.map(p=>{
          const other=p.boundObjectId&&p.boundObjectId!==objectId
          const same=binding?.projectId===p.id
          return <div className="lv-history-row" key={p.id}><div><b>{p.code} · {p.name}</b><div className="lv-note">{p.address||''}{other&&` · привязан к ${p.boundObjectName||'другому объекту'}`}{same&&' · текущий проект'}</div></div>
            <button className="btn-secondary btn-sm" disabled={!canChange||!!other||same||readonly} onClick={()=>window.confirm(binding?'Заменить привязку объекта? Прежние живые связи будут заморожены.':'Привязать выбранный проект к объекту? Пилот включается отдельно.')&&run(signal=>estimat.setBinding(objectId,p.id,{signal}))}>{binding?'Заменить':'Привязать'}</button></div>
        })}</div>}
      </div>}
      {busy&&<div role="status" className="lv-note">Выполняется запрос…</div>}
    </>}
  </section>
}
