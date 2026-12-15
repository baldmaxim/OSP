// Общий предел памяти контейнера: дочерний разборщик снабжения/КП и
// формирование большого выпуска выполняются строго по одному. FIFO;
// отмена ожидающего удаляет его, но не освобождает занятую память раньше
// окончания владельца. Старые разборщики могут ждать без нового тайм-аута.
export class WorkbookResourceError extends Error {
  constructor(code) {
    super(code==='busy'?'Очередь обработки книг занята':'Обработка книги отменена')
    this.code=code
  }
}
const queue=[]
let held=false
function advance() {
  if(held||!queue.length)return
  const e=queue.shift()
  e.detach()
  if(e.signal?.aborted) {e.reject(new WorkbookResourceError('aborted'));advance();return}
  if(e.expires!==null&&performance.now()>=e.expires) {e.reject(new WorkbookResourceError('busy'));advance();return}
  held=true
  e.resolve(()=>{held=false;advance()})
}
function acquire({signal,waitMs}={}) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new WorkbookResourceError('aborted'));return}
    if(waitMs!==undefined&&(!Number.isSafeInteger(waitMs)||waitMs<=0)){reject(new WorkbookResourceError('busy'));return}
    let timer
    const expires=waitMs===undefined?null:performance.now()+waitMs
    const remove=code=>{
      const i=queue.indexOf(e)
      if(i<0)return
      queue.splice(i,1);e.detach();reject(new WorkbookResourceError(code))
    }
    const abort=()=>remove('aborted')
    const e={resolve,reject,signal,expires,detach(){clearTimeout(timer);signal?.removeEventListener('abort',abort)}}
    queue.push(e)
    signal?.addEventListener('abort',abort,{once:true})
    if(waitMs!==undefined)timer=setTimeout(()=>remove('busy'),waitMs)
    advance()
  })
}
export async function withWorkbookResource(fn,opts={}) {
  const release=await acquire(opts),holds=new Set()
  // Ограниченный DB callback может ещё освобождать gzip/XLSX после отказа
  // HTTP. Разрешение памяти нельзя отдавать дочернему парсеру до завершения.
  const holdUntil=promise=>{
    const settled=Promise.resolve(promise).then(()=>{},()=>{})
    holds.add(settled);void settled.then(()=>holds.delete(settled))
  }
  try {
    if(opts.signal?.aborted)throw new WorkbookResourceError('aborted')
    return await fn(holdUntil)
  }finally{
    if(holds.size)void (async()=>{while(holds.size)await Promise.all([...holds]);release()})()
    else release()
  }
}
