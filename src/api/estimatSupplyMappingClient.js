// Только авторитетное сопоставление обычного файла и имени W. Чистый
// транспорт для тестов: не принимает данные живого источника и цены.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid=v=>typeof v==='string'&&v.length===36&&UUID.test(v)
const MESSAGES = {
  mapping_forbidden: 'Нет права просмотра сопоставления ВОР.',
  mapping_conflict: 'Сопоставление файлов неоднозначно — проверьте списки снабжения.',
  mapping_unavailable: 'Не удалось проверить сопоставление файлов и смет ВОР.',
}
function failed(code = 'mapping_unavailable', status, message) {
  return Object.assign(new Error(message || MESSAGES[code] || MESSAGES.mapping_unavailable), { code, status })
}
// Текст отказа 409 — только от своего сервера и только короткой строкой.
const serverText = (body) => typeof body?.error === 'string' && body.error.trim() && body.error.length <= 300
  ? body.error.trim() : null

export function createEstimatSupplyMappingClient({fetchImpl,getToken,enabled}) {
  return async function(tenderId) {
    if(!enabled())return []
    if(!uuid(tenderId))throw failed()
    const signal=AbortSignal.timeout(15000)
    const bounded=work=>new Promise((resolve,reject)=>{
      if(signal.aborted){reject(failed());return}
      const abort=()=>reject(failed())
      signal.addEventListener('abort',abort,{once:true})
      Promise.resolve().then(work).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort))
    })
    let res
    try{
      const token=await bounded(getToken)
      res=await bounded(()=>fetchImpl('/api/estimat/tenders/'+encodeURIComponent(tenderId)+'/supply-mapping',{
        method:'GET',headers:token?{Authorization:'Bearer '+token}:{},signal,
      }))
    }catch{throw failed()}
    let body
    try{body=await bounded(()=>res.json())}catch{throw failed('mapping_unavailable',res.status)}
    // Только сервер, явно подтвердивший отсутствие SQL25, разрешает
    // прежнюю эвристику. Не 403, не 404 другого тендера, не сеть.
    if(res.status===503&&body?.error==='mapping_schema_missing')return []
    if (res.status === 409 && body?.code === 'mapping_conflict') throw failed('mapping_conflict', 409, serverText(body))
    if(!res.ok)throw failed(res.status===403?'mapping_forbidden':'mapping_unavailable',res.status)
    if(!body||Object.keys(body).sort().join(',')!=='mappings'||!Array.isArray(body.mappings))throw failed()
    const seen=new Set()
    return body.mappings.map(m=>{
      if(!m||Object.keys(m).sort().join(',')!=='boundSourceId,documentId,estimateName'||!uuid(m.documentId)
        ||!(m.boundSourceId===null||uuid(m.boundSourceId))
        ||typeof m.estimateName!=='string'||!m.estimateName.trim()||m.estimateName.length>500)throw failed()
      const id=m.documentId.toLowerCase()
      if(seen.has(id))throw failed()
      seen.add(id)
      return {documentId:id,estimateName:m.estimateName,boundSourceId:m.boundSourceId?.toLowerCase()??null}
    })
  }
}

export function applyEstimatSupplyMapping(files,mappings) {
  const byId=new Map(mappings.map(m=>[m.documentId.toLowerCase(),m]))
  return files.map(doc=>{
    const mapping=byId.get(String(doc.id).toLowerCase())
    const clean={...doc}
    delete clean.estimate_name_hint
    delete clean.bound_source_id_hint
    delete clean.binding_conflict
    return mapping===undefined?clean:{...clean,estimate_name_hint:mapping.estimateName,bound_source_id_hint:mapping.boundSourceId}
  })
}
