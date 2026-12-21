import { describe,it,before,after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand,browserLaunchOptions,REPO } from './lib/stand.mjs'

const launch=browserLaunchOptions()
const slot='11111111-1111-4111-8111-000000000001'
const second='11111111-1111-4111-8111-000000000005'
const frozen='11111111-1111-4111-8111-000000000007'
const deep=(id=slot)=>'/tenders/tender-1?tab=package#vor-'+id
const screenshotDir=process.env.ESTIMAT_UI_SCREENSHOT_DIR
const updateVor='Обновить ВОР для сравнения КП'
const markViewed='Отметить просмотренным'

describe('Живые ВОР: настоящий экран сотрудника', {skip:!launch&&'Нет Chromium',timeout:300000},()=>{
  let stand,browser
  before(async()=>{stand=await startStand(REPO);browser=await chromium.launch({...launch,headless:true})})
  after(async()=>{await browser?.close();await stand?.server.close()})
  const open=async({route=deep(),width=1280,height=900,extra='',clock=false}={})=>{
    const context=await browser.newContext({locale:'ru-RU',viewport:{width,height},acceptDownloads:true})
    const page=await context.newPage(),errors=[],dialogs=[]
    page.setDefaultTimeout(15000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error'&&!/Failed to load resource/.test(m.text()))errors.push(m.text())})
    page.on('dialog',async d=>{dialogs.push(d.message());await d.accept()})
    if(clock)await page.clock.install()
    await page.goto(`${stand.url}?liveVor=1&items=18&cps=2&latency=0&route=${encodeURIComponent(route)}${extra}`)
    return {page,context,errors,dialogs,close:()=>context.close()}
  }
  const card=page=>page.getByRole('region',{name:'Живая ВОР EstiMat'})
  const status=(page, name)=>card(page).locator(`.lv-status-${name}`)
  const btn=(page,name)=>card(page).getByRole('button',{name,exact:true})
  const waitCard=async page=>{await card(page).waitFor({timeout:120000});await card(page).getByText('Живая штукатурка',{exact:false}).first().waitFor()}
  const calls=page=>page.evaluate(()=>window.__estimatState.calls)
  const waitAction=async(page,suffix,count=1)=>page.waitForFunction(({suffix,count})=>window.__estimatState.calls.filter(c=>c.path.endsWith(suffix)&&c.method==='POST').length>=count,{suffix,count})
  const screenshot=async(page,name)=>{if(screenshotDir){fs.mkdirSync(screenshotDir,{recursive:true});await page.screenshot({path:path.join(screenshotDir,name),fullPage:true})}}

  it('прямой адрес, единое дерево, РД/дельта/цены и загруженный состав отдельно; F5 и ручной ВОР',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      assert.equal(await page.locator('.doc-tree-node').count(),5)
      assert.equal(await page.locator('.doc-tree-node').filter({has:page.getByRole('tab',{name:/^Корпус 1/})}).count(),1)
      assert.match(await card(page).innerText(),/Связь задаётся в EstiMat|связь задаётся в EstiMat/i)
      assert.match(await card(page).innerText(),/Исключена из отбора/)
      assert.match(await card(page).innerText(),/В текущем составе: 2 работы · 1 материал/)
      assert.equal(await card(page).getByRole('columnheader',{name:'Шифр РД'}).count(),1)
      assert.equal(await card(page).locator('.lv-material:not(.lv-excluded) td:first-child').first().innerText(),'1.1')
      await page.locator('.doc-tree').getByText('Вкладка ВОР v1').waitFor()
      assert.ok(await page.locator('.doc-tree').getByText('Сметные цены изменились').count()>0)
      assert.match(await card(page).innerText(),/Материал исключён/)
      assert.match(await card(page).innerText(),/Объём:.*1\s*250,5.*12,5/s)
      assert.ok(await card(page).getByText('Сметная цена за ед.').isVisible())
      assert.match(await page.locator('.doc-tree').innerText(),/Новая живая ВОР/)
      assert.equal(await page.getByRole('button',{name:/Подключить|Заменить источник/}).count(),0)
      const initial=await calls(page)
      assert.equal(initial.filter(c=>/\/links\/[^/]+\/live$/.test(c.path)).length,1,'только выбранный link')
      await screenshot(page,'product-desktop.png')
      await card(page).getByRole('button',{name:/^Загруженный состав/}).click()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await card(page).getByText('Живая штукатурка').count(),0)
      await page.getByRole('tab',{name:/^Объединённый ВОР/}).click()
      await card(page).waitFor({state:'detached'})
      await page.waitForFunction(()=>window.__location.hash==='')
      await page.getByRole('tab',{name:/^Корпус 1/}).click()
      await waitCard(page)
      assert.equal(await page.evaluate(()=>window.__location.hash),'#vor-'+slot)
      await page.reload();await waitCard(page)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('телефон 390: собственный скролл таблицы без прокрутки страницы по горизонтали, история без цен',async()=>{
    const {page,errors,close}=await open({width:390,height:844})
    try{
      await waitCard(page)
      const sizes=await page.evaluate(()=>({doc:document.documentElement.scrollWidth,view:innerWidth,table:document.querySelector('.lv-table-scroll').scrollWidth,wrap:document.querySelector('.lv-table-scroll').clientWidth}))
      assert.ok(sizes.doc<=sizes.view,`ширина страницы ${JSON.stringify(sizes)}`)
      assert.ok(sizes.table>sizes.wrap)
      await screenshot(page,'product-phone.png')
      await page.getByRole('tab',{name:/Архивная ВОР/}).click()
      await card(page).getByText('Сохранённый базис. Текущий состав недоступен.').waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
      assert.equal(await page.evaluate(()=>window.__location.hash),'#vor-'+frozen)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('принятие, выпуск, публикация/повтор и загрузка — отдельные команды; старая версия и КП сохранены',async()=>{
    const {page,context,errors,dialogs,close}=await open()
    try{
      await waitCard(page)
      await status(page,'source').getByText('Есть изменения',{exact:true}).waitFor()
      await status(page,'publication').getByText('Выпуск №1 опубликован',{exact:true}).waitFor()
      await status(page,'comparison').getByText('Версия 1',{exact:true}).waitFor()
      assert.match(await btn(page,'Сформировать выпуск').getAttribute('class'),/\bbtn-primary\b/)
      assert.match(await btn(page,markViewed).getAttribute('class'),/\bbtn-secondary\b/)
      const oldKp=await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.map(p=>p.id))
      await btn(page,markViewed).click();await waitAction(page,'/acknowledge')
      await page.waitForFunction(()=>window.__estimatState.summary.slots[0].links[0].acknowledgedToken===window.__estimatState.summary.slots[0].links[0].source.contentToken)
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/releases')).length,0)
      await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases')
      await card(page).getByText('Выпуск №2',{exact:true}).waitFor()
      await status(page,'source').getByText('Совпадает с выпуском №2',{exact:true}).waitFor()
      await status(page,'publication').getByText('Выпуск №1 опубликован',{exact:true}).waitFor()
      await status(page,'comparison').getByText('Версия 1',{exact:true}).waitFor()
      assert.match(await btn(page,'Сформировать выпуск').getAttribute('class'),/\bbtn-secondary\b/)
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/publish')).length,0)
      await btn(page,'Опубликовать участникам').click();await waitAction(page,'/publish')
      await card(page).getByText('Выпуск №2 опубликован',{exact:true}).waitFor()
      assert.match(dialogs.at(-1),/Опубликовать выпуск №2.*штатного разбора/)
      await status(page,'comparison').getByText('Версия 1',{exact:true}).waitFor()
      await page.evaluate(()=>{const s=window.__estimatState.summary.slots[0];s.currentPublication={publicationId:'previous',releaseId:'older',s3DocumentId:'old-doc',publishedAt:'2026-12-11T09:00:00Z'}})
      await btn(page,'Проверить сейчас').click()
      await btn(page,'Повторно опубликовать').waitFor()
      await btn(page,'Повторно опубликовать').click();await waitAction(page,'/publish',2)
      await card(page).getByText('Выпуск №2 опубликован',{exact:true}).waitFor()
      await btn(page,updateVor).click()
      const dialog=card(page).getByRole('dialog',{name:updateVor})
      await dialog.waitFor()
      assert.match(await dialog.innerText(),/Выпуск №2.*КП прежних версий сохранятся/)
      await dialog.getByRole('button',{name:'Подтвердить'}).click();await waitAction(page,'/load-estimate')
      const load=(await calls(page)).find(c=>c.path.endsWith('/load-estimate'))
      assert.equal(load.body.expectedEstimateVersion,'11111111-1111-4111-8111-000000000004')
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.some(v=>v.estimate_name==='Корпус 1'&&v.superseded_at!=null))
      await status(page,'comparison').getByText('Версия 2',{exact:true}).waitFor()
      assert.deepEqual(await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.map(p=>p.id)),oldKp)
      await card(page).getByRole('button',{name:/^Загруженный состав/}).click()
      await card(page).getByText('Живая штукатурка').waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      // Скачивание разрешённого выпуска без новой вкладки.
      const downloaded=page.waitForEvent('download')
      await btn(page,'Скачать выпуск').click()
      assert.match((await downloaded).suggestedFilename(),/^ВОР Отделка, корпуса 1–2 — EstiMat №1 — выпуск 2 от \d{2}\.\d{2}\.\d{4}\.xlsx$/)
      assert.equal(context.pages().length,1)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('обновление ВОР для КП до публикации оставляет прежний файл участников',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await btn(page,'Сформировать выпуск').click()
      await status(page,'source').getByText('Совпадает с выпуском №2',{exact:true}).waitFor()
      await btn(page,updateVor).click()
      await card(page).getByRole('dialog',{name:updateVor}).getByRole('button',{name:'Подтвердить'}).click()
      await status(page,'comparison').getByText('Версия 2',{exact:true}).waitFor()
      await status(page,'publication').getByText('Выпуск №1 опубликован',{exact:true}).waitFor()
      assert.equal((await calls(page)).filter(c=>/\/(acknowledge|publish)$/.test(c.path)).length,0)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('локальные действия готового выпуска при недоступном ключе: отдельная готовность, права и отказ охвата',async()=>{
    for(const [extra,publish,load] of [
      ['&publicationMode=key-off&detailStatus=503',true,true],
      ['&publicationMode=schema-off',false,false],
      ['&publicationMode=storage-off',false,true],
      ['&publicationMode=old',false,false],
      ['&publicationMode=readonly',false,false],
      ['&publicationMode=key-off&noEdit=tenders',true,false],
      ['&publicationMode=key-off&detailStatus=401',false,false],
      ['&publicationMode=key-off&detailStatus=403',false,false],
      ['&publicationMode=key-off&detailStatus=404',false,false],
    ]){
      const {page,errors,close}=await open({extra})
      try{
        await card(page).getByText('Выпуск №1',{exact:true}).waitFor()
        if(extra.includes('detailStatus'))await card(page).getByRole('alert').waitFor()
        else await card(page).getByText('Живая штукатурка',{exact:false}).first().waitFor()
        await page.waitForFunction(()=>window.__estimatState.calls.some(c=>c.path.endsWith('/live')&&c.path.includes('/links/')))
        assert.equal(await btn(page,'Повторно опубликовать').isEnabled(),publish,extra)
        assert.equal(await btn(page,updateVor).isEnabled(),load,extra)
        if(extra.includes('key-off')){
          assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
          assert.equal(await btn(page,markViewed).isDisabled(),true)
          assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
        }
        if(publish&&load&&extra.includes('detailStatus=503')){
          await btn(page,'Повторно опубликовать').click()
          await card(page).getByText('Выпуск опубликован.',{exact:true}).waitFor()
          assert.equal((await calls(page)).filter(c=>c.path.endsWith('/publish')).length,1)
          await btn(page,updateVor).click()
          await card(page).getByRole('dialog').getByRole('button',{name:'Подтвердить'}).click()
          await card(page).getByText('ВОР для сравнения КП обновлена.',{exact:true}).waitFor()
          assert.equal((await calls(page)).filter(c=>c.path.endsWith('/load-estimate')).length,1)
        }
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
  })

  it('потерян ответ публикации: повторное чтение указателя и уже раскрытого обычного списка без нового POST',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.getByRole('button',{name:/Файлы ВОР/}).click()
      const files=page.locator('.tvr-panel')
      await files.getByText('ВОР выпуск №1.xlsx',{exact:true}).waitFor()
      await btn(page,'Сформировать выпуск').click()
      await card(page).getByText('Выпуск №2',{exact:true}).waitFor()
      await page.evaluate(()=>{
        const s=window.__estimatState;s.loseNextPublish=true
        // Ошибка счётчика не должна мешать отдельному чтению открытой панели.
        s.afterPublish=()=>{let once=true;window.__fakeHold=q=>{
          if(once&&q.table==='s3_documents'&&q.op==='select'){once=false;return {error:{code:'XX000',message:'Синтетический отказ счётчика'}}}
          return {}
        }}
      })
      await btn(page,'Опубликовать участникам').click()
      await card(page).getByText(/Текущая публикация этого выпуска подтверждена повторным чтением/).waitFor()
      await card(page).getByText(/Не удалось перечитать счётчик/).waitFor()
      await files.getByText('ВОР выпуск №2.xlsx',{exact:true}).waitFor()
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/publish')).length,1)
      assert.equal(await btn(page,'Опубликовать участникам').count(),0)
      assert.equal(await files.getByText('ВОР выпуск №1.xlsx',{exact:true}).count(),0)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('истечение возраста детали раньше summary: цены и принятие исчезают сами, затем пакет; готовый выпуск остаётся',async()=>{
    const {page,errors,close}=await open({clock:true})
    try{
      await waitCard(page)
      await page.evaluate(()=>{
        const s=window.__estimatState,okAt=new Date(Date.now()-600_000+12_000).toISOString()
        for(const slot of s.summary.slots)for(const link of slot.links)if(link.current){link.source.okAt=okAt;link.source.checkedAt=okAt}
        s.summary.slots[0].currentPublication=null
        s.transformDetail=d=>{d.link.source.okAt=new Date(Date.parse(d.link.source.okAt)-6000).toISOString();return d}
      })
      await btn(page,'Проверить сейчас').click()
      await card(page).getByText('Проверка поставлена в очередь.',{exact:true}).waitFor()
      await card(page).getByText('Сметная цена за ед.').waitFor()
      const reads=(await calls(page)).filter(c=>c.method==='GET'&&c.path.includes('/links/')&&c.path.endsWith('/live')).length
      await page.clock.fastForward(6500)
      await card(page).getByText(/Последний успешный снимок от/).waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await btn(page,markViewed).isDisabled(),true)
      assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
      assert.equal(await btn(page,'Повторно опубликовать').isEnabled(),true)
      assert.equal(await btn(page,updateVor).isEnabled(),true)
      await page.clock.fastForward(6500)
      await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Сформировать все'&&b.disabled))
      assert.equal(await page.locator('.doc-tree').getByText('Данные не актуализированы',{exact:true}).count(),2)
      assert.equal((await calls(page)).filter(c=>c.method==='GET'&&c.path.includes('/links/')&&c.path.endsWith('/live')).length,reads,'тик возраста не запрашивает деталь')
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('возвращение из сна: локальный возраст пересчитывается до ответа тихого summary, без лишнего detail GET',async()=>{
    const {page,errors,close}=await open({clock:true})
    try{
      await waitCard(page)
      await card(page).getByText('Сметная цена за ед.').waitFor()
      const before=await calls(page),summaryCount=before.filter(c=>c.method==='GET'&&c.path.endsWith('/tender-1/live')).length,
        detailCount=before.filter(c=>c.method==='GET'&&c.path.includes('/links/')&&c.path.endsWith('/live')).length
      const when=await page.evaluate(()=>{
        Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'})
        document.dispatchEvent(new Event('visibilitychange'))
        return Date.now()
      })
      // Перевод часов без выполнения пропущенных таймеров имитирует сон.
      await page.clock.setSystemTime(new Date(when+601_000))
      await page.evaluate(()=>{
        const s=window.__estimatState
        s.delay=c=>c.method==='GET'&&c.path.endsWith('/tender-1/live')?new Promise(resolve=>{s.wakeSummary=resolve}):null
        Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'})
        document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'))
      })
      await page.waitForFunction(()=>typeof window.__estimatState.wakeSummary==='function')
      await card(page).getByText(/Последний успешный снимок от/).waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
      assert.equal(await btn(page,markViewed).isDisabled(),true)
      assert.equal((await calls(page)).filter(c=>c.method==='GET'&&c.path.endsWith('/tender-1/live')).length,summaryCount+1)
      await page.evaluate(()=>{const s=window.__estimatState;s.delay=null;s.wakeSummary()})
      await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Проверить сейчас'&&!b.disabled))
      assert.equal(await page.getByRole('button',{name:'Сформировать все',exact:true}).isDisabled(),true)
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal((await calls(page)).filter(c=>c.method==='GET'&&c.path.includes('/links/')&&c.path.endsWith('/live')).length,detailCount)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('поздний COMMIT после потери ответа: следующий автоматический summary обновляет открытый файл ровно один раз',async()=>{
    const {page,errors,close}=await open({clock:true})
    try{
      await waitCard(page)
      await page.getByRole('button',{name:/Файлы ВОР/}).click()
      const files=page.locator('.tvr-panel')
      await files.getByText('ВОР выпуск №1.xlsx',{exact:true}).waitFor()
      await btn(page,'Сформировать выпуск').click()
      await card(page).getByText('Выпуск №2',{exact:true}).waitFor()
      await page.evaluate(()=>{window.__estimatState.deferNextPublish=true})
      await btn(page,'Опубликовать участникам').click()
      await card(page).getByText(/Исход публикации не подтверждён/).waitFor()
      await files.getByText('ВОР выпуск №1.xlsx',{exact:true}).waitFor()
      const before=(await calls(page)).filter(c=>c.path.endsWith('/tender-1/live')).length
      await page.evaluate(()=>{
        const s=window.__estimatState;s.commitDeferredPublish();s.fileReads=0
        window.__fakeHold=q=>{if(q.table==='s3_documents'&&q.op==='select'&&q.filters.some(f=>f.col==='doc_category'&&f.op==='in'&&f.val.includes('vor_statement')))s.fileReads++;return {}}
      })
      await page.clock.fastForward(61_000)
      await files.getByText('ВОР выпуск №2.xlsx',{exact:true}).waitFor()
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/publish')).length,1)
      assert.ok((await calls(page)).filter(c=>c.path.endsWith('/tender-1/live')).length>before)
      assert.equal(await page.evaluate(()=>window.__estimatState.fileReads),2,'одно чтение счётчика и одно чтение открытой панели')
      await page.clock.fastForward(61_000)
      await page.waitForFunction(before=>window.__estimatState.calls.filter(c=>c.path.endsWith('/tender-1/live')).length>before+1,before)
      assert.equal(await page.evaluate(()=>window.__estimatState.fileReads),2,'неизменный указатель не перечитывает обычные файлы')
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('отказ детали текущей связи сохраняется при просмотре истории до успешного чтения той же связи',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      const replacement=await page.evaluate(()=>{const s=window.__estimatState;return s.replaceLink(s.linkId)})
      await btn(page,'Проверить сейчас').click()
      await card(page).locator('.lv-meta').getByText(/Новый источник замены/).waitFor()
      await page.evaluate(id=>{const s=window.__estimatState;s.fail=c=>c.path.endsWith('/'+id+'/live')?{status:403,code:'forbidden'}:null},replacement)
      await card(page).getByLabel('Базис сравнения').selectOption('release')
      await card(page).getByRole('alert').filter({hasText:'Недостаточно прав'}).waitFor()
      assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
      await card(page).locator('.lv-select select').selectOption('11111111-1111-4111-8111-000000000002')
      await card(page).getByText('Сохранённый базис. Текущий состав недоступен.').waitFor()
      await page.evaluate(id=>{
        const s=window.__estimatState;s.fail=null
        s.delay=c=>c.path.endsWith('/'+id+'/live')?new Promise(resolve=>{s.releaseDetail=resolve}):null
      },replacement)
      await card(page).locator('.lv-select select').selectOption(replacement)
      await page.waitForFunction(()=>typeof window.__estimatState.releaseDetail==='function')
      assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
      assert.equal(await btn(page,updateVor).isDisabled(),true)
      await page.evaluate(()=>{const s=window.__estimatState;s.delay=null;s.releaseDetail()})
      await card(page).getByText('Живая штукатурка',{exact:false}).first().waitFor()
      assert.equal(await btn(page,'Опубликовать участникам').isEnabled(),true)
      assert.equal(await btn(page,updateVor).isEnabled(),true)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('пустой архив не публикуется, явная загрузка очищает только текущий состав; несовместимый выпуск не публикуется',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.evaluate(()=>{window.__estimatState.nextRelease={empty:true,publicationError:'empty'}})
      await btn(page,'Сформировать выпуск').click();await card(page).getByText('Пустой выпуск: только архив и загрузка состава').waitFor()
      assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
      const before=await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.length)
      await btn(page,'Очистить загруженный состав').click()
      const dialog=card(page).getByRole('dialog');await dialog.waitFor();assert.match(await dialog.innerText(),/очищены/)
      await dialog.getByRole('button',{name:'Подтвердить'}).click();await waitAction(page,'/load-estimate')
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.some(v=>v.estimate_name==='Корпус 1'&&v.superseded_at==null&&v.rows_count===0))
      assert.equal(await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.length),before)
      await btn(page,'Сформировать выпуск').waitFor()
      await page.evaluate(()=>{const s=window.__estimatState;s.nextRelease={empty:false,publicationError:'too_many'};s.setContent(s.linkId,5)})
      await btn(page,'Проверить сейчас').click()
      await btn(page,'Сформировать выпуск').click()
      await card(page).getByText('Слишком много позиций для публикации').waitFor()
      assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('ошибка ответа выпуска: тот же ключ на повтор, 403 детали стирает цены, stale отключает принятие',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.evaluate(()=>{let once=true;window.__estimatState.fail=c=>{if(once&&c.path.endsWith('/releases')){once=false;return {status:503,code:'estimat_unavailable'}}}})
      await btn(page,'Сформировать выпуск').click()
      await card(page).getByRole('alert').filter({hasText:'EstiMat временно недоступен'}).waitFor()
      await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases',2)
      const releases=(await calls(page)).filter(c=>c.path.endsWith('/releases'))
      assert.ok(releases[0].idempotencyKey);assert.equal(releases[0].idempotencyKey,releases[1].idempotencyKey)
      await card(page).getByText('Выпуск №2',{exact:true}).waitFor()
      await page.evaluate(()=>{window.__estimatState.fail=c=>/\/links\/[^/]+\/live$/.test(c.path)?{status:403,code:'forbidden'}:null})
      await card(page).getByLabel('Базис сравнения').selectOption('release')
      await card(page).getByRole('alert').filter({hasText:'Недостаточно прав'}).waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await btn(page,markViewed).isDisabled(),true)
      await card(page).getByRole('button',{name:/^Загруженный состав/}).click()
      assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
      assert.equal(await btn(page,updateVor).isDisabled(),true)
      await card(page).getByRole('button',{name:'Живая ВОР',exact:true}).click()
      await page.evaluate(()=>{window.__estimatState.fail=null;const l=window.__estimatState.summary.slots[0].links[0];l.fresh=false;l.actuality='unknown';l.source.status='error'})
      await btn(page,'Проверить сейчас').click()
      await card(page).getByText('Данные не актуализированы',{exact:true}).waitFor()
      assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('цены только при эффективном праве и охвате; просмотр роли без объектов и подрядчик не запрашивают живой состав',async()=>{
    for(const extra of ['&noView=estimat_prices','&canEdit=0&noView=estimat_prices','&noEdit=tenders&noView=estimat_prices']){
      const {page,errors,close}=await open({extra})
      try{await waitCard(page);assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
        if(extra.includes('canEdit=0')){assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true);assert.equal(await btn(page,'Проверить сейчас').isEnabled(),true)}
        if(extra.includes('noEdit=tenders')){assert.equal(await btn(page,'Сформировать выпуск').isEnabled(),true);assert.equal(await btn(page,updateVor).isDisabled(),true)}
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
    for(const extra of ['&rolePreview=1','&rolePreview=1&scope=obj-1','&scope=obj-2','&asRole=contractor']){
      const {page,errors,close}=await open({extra})
      try{await page.waitForFunction(()=>document.querySelector('.tender-detail-page')||document.querySelector('.tsc')||document.body.innerText.includes('Тендер недоступен')||document.body.innerText.includes('Доступ ограничен')||document.body.innerText.includes('Недостаточно прав')||document.body.innerText.includes('Нет прав для просмотра раздела'))
        assert.equal((await calls(page)).filter(c=>c.path.includes('/tenders/')||c.path.includes('/links/')).length,0)
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
  })

  it('только ВОР/РД: узкая страница по той же ссылке, редактирование живой связи без загрузки W и КП',async()=>{
    const {page,errors,close}=await open({extra:'&noView=tenders,estimat_prices&noEdit=tenders'})
    try{
      await waitCard(page)
      assert.ok(await page.getByRole('heading',{name:'ВОРы и РД тендера'}).isVisible())
      assert.equal(await page.getByRole('tab',{name:/Сводные КП|Участники|Анализ расценок/}).count(),0)
      assert.equal(await card(page).getByRole('button',{name:/Загруженный состав|Обновить ВОР/}).count(),0)
      assert.equal(await status(page,'comparison').count(),0)
      assert.equal(await btn(page,'Сформировать выпуск').isEnabled(),true)
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      const queries=await page.evaluate(()=>window.__supabaseStats.requests.map(r=>r.table))
      assert.ok(!queries.some(t=>['tender_estimate_items','tender_counterparties','tender_counterparty_proposals','tender_proposal_files'].includes(t)), JSON.stringify(queries))
      await page.reload();await waitCard(page)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('смена слота и права во время запроса не возвращают прежние цены или чужую деталь',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.evaluate(()=>{window.__estimatState.delay=c=>c.path.includes(window.__estimatState.link2)&&c.path.endsWith('/live')
        ? new Promise(resolve=>{window.__releaseDelayedDetail=resolve}):null})
      await page.getByRole('tab',{name:/Новая живая ВОР/}).click()
      await page.waitForFunction(()=>!!window.__releaseDelayedDetail)
      await page.getByRole('tab',{name:/^Корпус 1/}).click();await waitCard(page)
      await page.evaluate(()=>{window.__releaseDelayedDetail();window.__estimatState.delay=null})
      assert.equal(await page.evaluate(()=>window.__location.hash),'#vor-'+slot)
      assert.match(await card(page).innerText(),/Корпус 1/)
      await page.evaluate(()=>{
        const old=window.__testRole.canView
        window.__testRole.canView=s=>s!=='estimat_prices'&&old(s)
        window.__navigate('/tenders/tender-1?tab=package&rights=changed#vor-'+window.__estimatState.slotId)
      })
      await page.waitForFunction(()=>!document.querySelector('.lv-with-prices'))
      await waitCard(page)
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('возврат A→B→A: новая команда при том же токене; потерянный ответ повторяет незавершённый ключ',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      const point=()=>page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].lastReleaseId)
      const change=async n=>{await page.evaluate(n=>{const s=window.__estimatState;s.setContent(s.linkId,n)},n);await btn(page,'Проверить сейчас').click();await page.waitForFunction(()=>document.querySelector('.lv-card .lv-status-source')?.textContent.includes('Есть изменения'));await btn(page,'Сформировать выпуск').waitFor()}
      await page.evaluate(()=>{window.__estimatState.loseNextRelease=true})
      await btn(page,'Сформировать выпуск').click();await card(page).getByRole('alert').filter({hasText:'Не удалось связаться с сервером'}).waitFor()
      const first=await point();await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases',2)
      await card(page).getByText('Выпуск сформирован.',{exact:false}).waitFor()
      await change(5);await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases',3)
      await card(page).getByText('Выпуск №3',{exact:true}).waitFor()
      assert.notEqual(await point(),first)
      await change(2);await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases',4)
      await page.waitForFunction(id=>window.__estimatState.summary.slots[0].links[0].lastReleaseId===id,first)
      const keys=(await calls(page)).filter(c=>c.path.endsWith('/releases')).map(c=>c.idempotencyKey)
      assert.equal(keys[0],keys[1]);assert.notEqual(keys[0],keys[3]);assert.equal(await page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].releases.length),3)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('потерян A, новая команда B, затем A: старый replay не возвращается ни одиночно, ни через пакет',async()=>{
    for(const batch of [false,true]){
      const {page,errors,close}=await open()
      try{
        await waitCard(page)
        const point=()=>page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].lastReleaseId)
        const change=async n=>{await page.evaluate(n=>{const s=window.__estimatState;s.setContent(s.linkId,n)},n);await btn(page,'Проверить сейчас').click();await page.waitForFunction(()=>document.querySelector('.lv-card .lv-status-source')?.textContent.includes('Есть изменения'));await btn(page,'Сформировать выпуск').waitFor()}
        await page.evaluate(()=>{window.__estimatState.loseNextRelease=true})
        await btn(page,'Сформировать выпуск').click();await card(page).getByRole('alert').filter({hasText:'Не удалось связаться с сервером'}).waitFor()
        const releaseA=await point(),keyA=(await calls(page)).find(c=>c.path.endsWith('/releases')).idempotencyKey
        await change(5)
        if(batch){await page.getByRole('button',{name:'Сформировать все',exact:true}).click();await page.getByText('Корпус 1: Выпуск сформирован').waitFor()}
        else{await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases',2)}
        await card(page).getByText('Выпуск №3',{exact:true}).waitFor();assert.notEqual(await point(),releaseA)
        await change(2);await btn(page,'Сформировать выпуск').click()
        await page.waitForFunction(id=>window.__estimatState.summary.slots[0].links[0].lastReleaseId===id,releaseA)
        const own=(await calls(page)).filter(c=>c.path.includes('/11111111-1111-4111-8111-000000000002/releases'))
        assert.notEqual(own.at(-1).idempotencyKey,keyA)
        assert.equal(await page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].releases.length),3)
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
  })

  it('F5 после потерянного ответа: внешний указатель отменяет старую попытку; успешный ответ с другим текущим выпуском блокирует публикацию',async()=>{
    const {page,errors,close}=await open({extra:'&persistEstimat=1'})
    try{
      await waitCard(page)
      await page.evaluate(()=>{window.__estimatState.loseNextRelease=true})
      await btn(page,'Сформировать выпуск').click();await card(page).getByRole('alert').filter({hasText:'Не удалось связаться с сервером'}).waitFor()
      const key=(await calls(page)).find(c=>c.path.endsWith('/releases')).idempotencyKey
      const a=await page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].lastReleaseId)
      await page.evaluate(()=>{const s=window.__estimatState;s.externalPointer(s.linkId,s.releaseId);s.persistForReload()})
      await page.reload();await waitCard(page)
      await page.evaluate(()=>{const s=window.__estimatState;s.afterRelease=()=>{s.externalPointer(s.linkId,s.releaseId);s.summary.slots[0].currentPublication=null}})
      await btn(page,'Сформировать выпуск').click()
      await card(page).getByRole('alert').filter({hasText:'Выпуск сохранён, но текущий выпуск уже изменился'}).waitFor()
      const fresh=(await calls(page)).find(c=>c.path.endsWith('/releases')).idempotencyKey
      assert.notEqual(fresh,key)
      assert.equal(await btn(page,'Повторно опубликовать').isDisabled(),true)
      assert.equal(await btn(page,updateVor).isDisabled(),true)
      await page.evaluate(()=>{window.__estimatState.afterRelease=null})
      await btn(page,'Сформировать выпуск').click();await page.waitForFunction(id=>window.__estimatState.summary.slots[0].links[0].lastReleaseId===id,a)
      assert.notEqual((await calls(page)).filter(c=>c.path.endsWith('/releases')).at(-1).idempotencyKey,fresh)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('пустой ВОР после отвязки выбирается вручную, очищается по UUID только он',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.evaluate(()=>{window.__estimatState.nextRelease={empty:true,publicationError:'empty'}})
      await btn(page,'Сформировать выпуск').click();await btn(page,'Очистить загруженный состав').click()
      await card(page).getByRole('dialog').getByRole('button',{name:'Подтвердить'}).click()
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.some(v=>v.estimate_name==='Корпус 1'&&v.superseded_at==null&&v.rows_count===0))
      const before=await page.evaluate(()=>window.__fakeDb.tender_estimate_versions.filter(v=>v.superseded_at==null).map(v=>[v.estimate_name,v.id,v.rows_count]))
      await btn(page,'Отвязать').click();await page.getByRole('tab',{name:/Корпус 1 · история связи/}).waitFor()
      await page.getByRole('tab',{name:/^Корпус 1 0$/}).click();await card(page).waitFor({state:'detached'})
      await page.getByRole('button',{name:'Удалить «Корпус 1»'}).click()
      await page.waitForFunction(()=>window.__estimatState.manualCalls?.length===1)
      const call=await page.evaluate(()=>window.__estimatState.manualCalls[0])
      assert.equal(call.p_expected_version,before.find(v=>v[0]==='Корпус 1')[1]);assert.equal(call.p_estimate_name,'Корпус 1')
      assert.deepEqual(await page.evaluate(()=>window.__fakeDb.tender_estimate_versions.filter(v=>v.superseded_at==null).map(v=>[v.estimate_name,v.id,v.rows_count])),before.filter(v=>v[0]!=='Корпус 1'))
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('тихое перечитывание: неизменный summary не вызывает detail, новая мета — ровно один GET; ACK не фиктивен',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      const count=async()=> (await calls(page)).filter(c=>/\/links\/[^/]+\/live$/.test(c.path)).length
      const before=await count()
      const hold=async()=>{await page.evaluate(()=>{const s=window.__estimatState;s.delay=c=>c.path.endsWith('/tender-1/live')&&c.method==='GET'?new Promise(resolve=>{window.__releaseSummary=resolve}):null;window.__releaseSummary=null});await btn(page,'Проверить сейчас').click();await page.waitForFunction(()=>!!window.__releaseSummary)}
      const resume=async()=>{await page.evaluate(()=>{window.__estimatState.delay=null;window.__releaseSummary()});await page.waitForFunction(()=>!document.querySelector('.lv-card button')?.disabled)}
      await hold();assert.equal(await count(),before);assert.equal(await card(page).getByText(/Интеграция недоступна/).count(),0)
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      await resume();assert.equal(await count(),before)
      await page.evaluate(()=>{const l=window.__estimatState.summary.slots[0].links[0];l.source.checkedAt='2026-12-11T10:02:00Z';l.acknowledgedToken=l.source.contentToken;l.acknowledgedAt=null})
      await hold();assert.equal(await count(),before);await resume();await page.waitForFunction(n=>window.__estimatState.calls.filter(c=>/\/links\/[^/]+\/live$/.test(c.path)).length===n,before+1)
      await waitCard(page);assert.equal(await count(),before+1)
      assert.equal(await card(page).getByText(/Просмотр отмечен\. Состав отличается/).count(),0)
      await btn(page,markViewed).click();await card(page).getByText(/Просмотр отмечен\. Состав отличается/).waitFor()
      await page.evaluate(()=>{const s=window.__estimatState;s.transformDetail=d=>({...d,diff:{...d.diff,headerChanges:[{field:'sourceName',before:'А',after:'Б'}]}});s.summary.slots[0].links[0].source.checkedAt='2026-12-11T10:03:00Z'})
      await btn(page,'Проверить сейчас').click();await card(page).getByText('Имя источника:',{exact:false}).waitFor()
      assert.equal(await card(page).getByText(/Просмотр отмечен\. Состав отличается/).count(),0)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('пустая редакция: ручной импорт использует её UUID; очистка всех не теряет прежние КП',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.evaluate(()=>{window.__estimatState.nextRelease={empty:true,publicationError:'empty'}})
      await btn(page,'Сформировать выпуск').click();await btn(page,'Очистить загруженный состав').waitFor()
      await btn(page,'Очистить загруженный состав').click();await card(page).getByRole('dialog').getByRole('button',{name:'Подтвердить'}).click()
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.some(v=>v.estimate_name==='Корпус 1'&&v.superseded_at==null&&v.rows_count===0))
      const marker=await page.evaluate(()=>window.__fakeDb.tender_estimate_versions.find(v=>v.estimate_name==='Корпус 1'&&v.superseded_at==null).id)
      const old=await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.map(p=>p.id))
      await page.getByRole('tab',{name:/^Объединённый ВОР/}).click();await card(page).waitFor({state:'detached'})
      const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['№','Код','Наименование','Ед. изм.','Объём работ','Объём материалов'],[1,'Р','Ручная новая работа','м2',7]]),'ВОР')
      await page.locator('label',{hasText:'+ Добавить ВОР'}).locator('input[type=file]').setInputFiles({name:'Корпус 1.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(wb,{type:'buffer',bookType:'xlsx'})})
      await page.getByRole('button',{name:'Распознать'}).click();await page.getByRole('button',{name:'Сохранить ВОР в тендер'}).click()
      await page.waitForFunction(()=>window.__estimatState.manualCalls?.length===1)
      assert.equal(await page.evaluate(()=>window.__estimatState.manualCalls[0].p_expected_version),marker)
      // Ещё раз загрузим пустой выпуск: общая очистка обязана учесть и нулевой маркер.
      await page.getByRole('tab',{name:/^Корпус 1/}).click();await waitCard(page)
      await btn(page,'Очистить загруженный состав').click();await card(page).getByRole('dialog').getByRole('button',{name:'Подтвердить'}).click()
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.some(v=>v.estimate_name==='Корпус 1'&&v.superseded_at==null&&v.rows_count===0))
      const newMarker=await page.evaluate(()=>window.__fakeDb.tender_estimate_versions.find(v=>v.estimate_name==='Корпус 1'&&v.superseded_at==null).id)
      assert.notEqual(newMarker,marker)
      await page.getByRole('tab',{name:/^Объединённый ВОР/}).click()
      await page.getByRole('button',{name:'Удалить все ВОРы'}).click()
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.every(v=>v.superseded_at!=null))
      assert.ok(await page.evaluate(id=>window.__estimatState.manualCalls.some(c=>c.p_expected_version===id&&c.p_rows.length===0),newMarker))
      assert.deepEqual(await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.map(p=>p.id)),old)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('после подтверждённой загрузки отказ чтения скрывает старый состав, экспорт и сравнение до Retry',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      // Загружаем неизменяемый состав только что сформированного выпуска,
      // а не свежий DTO, который мог отличаться от выпуска №1.
      await btn(page,'Сформировать выпуск').click()
      await card(page).getByText('Выпуск №2',{exact:true}).waitFor()
      await btn(page,updateVor).click()
      const dialog=card(page).getByRole('dialog');await dialog.waitFor()
      await page.evaluate(()=>{window.__fakeErrors={...window.__fakeErrors,tender_estimate_items:{code:'503',message:'Отказ чтения'}}})
      await dialog.getByRole('button',{name:'Подтвердить'}).click()
      await page.getByRole('alert').filter({hasText:'Текущий состав ВОР не подтверждён'}).waitFor()
      await page.getByRole('tab',{name:/^Объединённый ВОР/}).click();await card(page).waitFor({state:'detached'})
      assert.equal(await page.getByRole('button',{name:/Скачать ВОР/}).count(),0)
      assert.equal(await page.locator('.estimate-table').count(),0)
      await page.getByRole('tab',{name:/^Сводные КП/}).click()
      await page.getByText('Состав ВОР не подтверждён. Сравнение КП недоступно до повторного чтения.').waitFor()
      await page.evaluate(()=>{delete window.__fakeErrors.tender_estimate_items})
      await page.getByRole('button',{name:'Повторить чтение'}).click()
      await page.getByRole('alert').filter({hasText:'Текущий состав ВОР не подтверждён'}).waitFor({state:'detached'})
      await page.getByRole('tab',{name:/^Тендерный пакет/}).click()
      await page.locator('.estimate-table').getByText('Живая штукатурка').waitFor()
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('отвязка возвращает ручной ВОР; история отдельно, ошибка скачивания видна',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page);await btn(page,'Отвязать').click();await waitAction(page,'/unlink')
      await page.getByRole('tab',{name:/Корпус 1 · история связи/}).waitFor()
      await page.getByRole('tab',{name:/^Корпус 1 \d+$/}).click();await card(page).waitFor({state:'detached'})
      await page.getByRole('button',{name:'Удалить «Корпус 1»'}).waitFor()
      await page.getByRole('tab',{name:/Корпус 1 · история связи/}).click()
      await card(page).getByRole('button',{name:/История выпусков/}).click()
      await page.evaluate(()=>{window.__estimatState.fail=c=>c.path.endsWith('/download')?{status:404,code:'not_found'}:null})
      await card(page).getByRole('button',{name:'Скачать',exact:true}).click();await card(page).getByRole('alert').filter({hasText:'Не удалось скачать выпуск'}).waitFor()
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('устаревший/выключенный снимок и несовпадение токена не показывают цены; ACK только по принятому базису',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await card(page).getByLabel('Базис сравнения').selectOption('release');await card(page).getByText('Живая штукатурка',{exact:false}).first().waitFor()
      assert.equal(await btn(page,markViewed).isDisabled(),true)
      await card(page).getByLabel('Базис сравнения').selectOption('ack');await btn(page,markViewed).click()
      await card(page).getByText(/Просмотр отмечен\. Состав отличается/).waitFor();assert.equal(await btn(page,markViewed).isDisabled(),true)
      await page.evaluate(()=>{const s=window.__estimatState;s.transformDetail=d=>({...d,content:{...d.content,contentToken:'несовпадение'}});s.summary.slots[0].links[0].source.checkedAt='2026-12-11T10:01:00Z';s.refreshCount=0})
      await btn(page,'Проверить сейчас').click();await card(page).getByText(/Проверка уже выполнена или не поставлена/).waitFor()
      await card(page).getByText(/Последний успешный снимок от/).waitFor();assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await card(page).getByText(/В текущем составе:/).count(),0)
      await page.evaluate(()=>{const s=window.__estimatState;s.transformDetail=null;s.summary.enabled=false})
      await btn(page,'Проверить сейчас').click();await card(page).getByText(/Чтение EstiMat недоступно/).waitFor();assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('успешная команда отдельно от ошибки перечитывания summary/detail',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      await page.evaluate(()=>{const s=window.__estimatState;s.fail=c=>c.path.endsWith('/live')&&c.method==='GET'&&s.calls.some(x=>x.path.endsWith('/releases'))?{status:503,code:'estimat_unavailable'}:null})
      await btn(page,'Сформировать выпуск').click();await page.getByRole('alert').filter({hasText:'Выпуск сформирован. Не удалось перечитать состояние'}).waitFor()
      assert.equal(await page.getByText('Данные обновлены',{exact:true}).count(),0)
      assert.equal(await card(page).count(),0)
      await page.evaluate(()=>{window.__estimatState.fail=null})
      await page.getByRole('button',{name:'Повторить',exact:true}).click();await waitCard(page)
      await page.evaluate(()=>{const s=window.__estimatState;s.fail=c=>/\/links\/[^/]+\/live$/.test(c.path)?{status:503,code:'estimat_unavailable'}:null;s.summary.slots[0].links[0].source.checkedAt='2026-12-11T10:01:00Z'})
      await btn(page,'Проверить сейчас').click();await card(page).getByRole('alert').filter({hasText:'EstiMat временно недоступен'}).waitFor()
      assert.equal(await card(page).getByText('Данные обновлены',{exact:true}).count(),0)
      assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('пакетный выпуск: последовательные текущие слоты с общим batch, частичный отказ без публикации',async()=>{
    const {page,errors,close}=await open({route:'/tenders/tender-1?tab=pkg&sub=vor'})
    try{
      await page.getByRole('button',{name:'Сформировать все',exact:true}).waitFor({timeout:120000})
      await page.evaluate(()=>{window.__estimatState.fail=c=>c.path.includes(window.__estimatState.link2)&&c.path.endsWith('/releases')?{status:409,code:'conflict'}:null})
      await page.getByRole('button',{name:'Сформировать все',exact:true}).click();await waitAction(page,'/releases',2)
      await page.getByText('Корпус 1: Выпуск сформирован').waitFor()
      await page.getByText(/Новая живая ВОР: Состояние изменилось/).waitFor()
      const rows=(await calls(page)).filter(c=>c.path.endsWith('/releases'))
      assert.equal(rows.length,2);assert.equal(rows[0].body.batchId,rows[1].body.batchId);assert.notEqual(rows[0].idempotencyKey,rows[1].idempotencyKey)
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/publish')).length,0)
      const batchButton=page.getByRole('button',{name:'Сформировать все',exact:true})
      await page.evaluate(()=>{window.__estimatState.fail=null})
      await batchButton.click();await waitAction(page,'/releases',3)
      await page.getByText('Новая живая ВОР: Выпуск сформирован').waitFor()
      const retry=(await calls(page)).filter(c=>c.path.endsWith('/releases'))[2]
      assert.equal(retry.idempotencyKey,rows[1].idempotencyKey);assert.equal(retry.body.batchId,rows[1].body.batchId)
      const first=await page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].lastReleaseId)
      await page.getByRole('tab',{name:/^Корпус 1/}).click();await waitCard(page)
      for (const [n,count] of [[5,5],[2,7]]) {
        await page.evaluate(n=>{const s=window.__estimatState;s.setContent(s.linkId,n)},n)
        await btn(page,'Проверить сейчас').click()
        await page.waitForFunction(()=>document.querySelector('.lv-card .lv-status-source')?.textContent.includes('Есть изменения'))
        await batchButton.click();await waitAction(page,'/releases',count)
        await page.getByText('Корпус 1: Выпуск сформирован').waitFor()
      }
      await page.waitForFunction(id=>window.__estimatState.summary.slots[0].links[0].lastReleaseId===id,first)
      const final=(await calls(page)).filter(c=>c.path.endsWith('/releases'))
      assert.notEqual(final[5].body.batchId,rows[0].body.batchId);assert.notEqual(final[5].idempotencyKey,rows[0].idempotencyKey)
      await page.getByRole('tab',{name:/Новая живая ВОР/}).click()
      await page.waitForFunction(id=>window.__location.hash==='#vor-'+id,second)
      await card(page).waitFor();assert.equal(await page.evaluate(()=>window.__location.hash),'#vor-'+second)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('частичный пакет не пропускает выполненный слот при изменившемся указателе',async()=>{
    const {page,errors,close}=await open()
    try{
      await waitCard(page)
      const button=page.getByRole('button',{name:'Сформировать все',exact:true})
      await page.evaluate(()=>{const s=window.__estimatState;s.fail=c=>c.path.includes(s.link2)&&c.path.endsWith('/releases')?{status:409,code:'conflict'}:null})
      await button.click();await waitAction(page,'/releases',2);await page.getByText(/Новая живая ВОР: Состояние изменилось/).waitFor()
      const first=(await calls(page)).filter(c=>c.path.endsWith('/releases'))
      const a=await page.evaluate(()=>window.__estimatState.summary.slots[0].links[0].lastReleaseId)
      await page.evaluate(()=>{const s=window.__estimatState;s.fail=null;s.externalPointer(s.linkId,s.releaseId)})
      await btn(page,'Проверить сейчас').click();await card(page).getByText('Выпуск №1',{exact:true}).waitFor()
      await button.click();await waitAction(page,'/releases',4)
      await page.waitForFunction(id=>window.__estimatState.summary.slots[0].links[0].lastReleaseId===id,a)
      const retry=(await calls(page)).filter(c=>c.path.endsWith('/releases')).slice(2)
      assert.equal(retry[0].body.batchId,first[0].body.batchId);assert.notEqual(retry[0].idempotencyKey,first[0].idempotencyKey)
      assert.equal(retry[1].idempotencyKey,first[1].idempotencyKey)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('EstiMat заменил связь между выпуском и summary: сохранённая история не является текущим выпуском',async()=>{
    for(const batch of [false,true]){
      const {page,errors,close}=await open()
      try{
        await waitCard(page)
        await page.evaluate(()=>{const s=window.__estimatState;s.afterRelease=({link})=>{if(link.linkId===s.linkId){s.afterRelease=null;s.replacementLink=s.replaceLink(s.linkId)}}})
        if(batch)await page.getByRole('button',{name:'Сформировать все',exact:true}).click()
        else await btn(page,'Сформировать выпуск').click()
        await page.getByText(/Выпуск сохранён для исходной связи, которая уже не текущая/).waitFor()
        const found=await page.evaluate(()=>{const s=window.__estimatState,l=s.summary.slots[0].links;return {ended:l.find(x=>x.linkId===s.linkId),current:l.find(x=>x.current)}})
        assert.equal(found.ended.state,'ended');assert.ok(found.ended.lastReleaseId);assert.notEqual(found.ended.lastReleaseId,found.current.lastReleaseId)
        await card(page).locator('.lv-meta').getByText(/Новый источник замены/).waitFor()
        assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
        assert.equal(await btn(page,updateVor).isDisabled(),true)
        await btn(page,'Сформировать выпуск').click();await card(page).getByText('Выпуск сформирован.',{exact:true}).waitFor()
        await page.waitForFunction(()=>[...document.querySelectorAll('.lv-card button')].some(b=>b.textContent==='Опубликовать участникам'&&!b.disabled))
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
  })

  it('отказ прав summary скрывает и забывает имена результатов пакета, временный сбой не теряет результат',async()=>{
    for(const status of [401,403,404,503]){
      const {page,errors,close}=await open()
      try{
        await waitCard(page)
        await page.getByRole('button',{name:'Сформировать все',exact:true}).click()
        const result=page.getByText('Новая живая ВОР: Выпуск сформирован',{exact:true})
        await result.waitFor()
        await page.evaluate(status=>{const s=window.__estimatState;s.fail=c=>c.path.endsWith('/tender-1/live')&&c.method==='GET'?{status,code:status===404?'not_found':status===503?'estimat_unavailable':'forbidden'}:null},status)
        await btn(page,'Проверить сейчас').click();await card(page).waitFor({state:'detached'})
        if(status===503)await result.waitFor();else assert.equal(await result.count(),0)
        await page.evaluate(()=>{window.__estimatState.fail=null})
        await page.getByRole('button',{name:'Повторить',exact:true}).click();await waitCard(page)
        if(status!==503)assert.equal(await result.count(),0,'после восстановления охвата старых результатов нет')
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
  })

  it('администрирование: только привязка объекта, занятый проект недоступен, пилот отдельно',async()=>{
    const {page,errors,close}=await open({route:'/admin'})
    try{
      await page.getByRole('button',{name:'EstiMat',exact:true}).click()
      const admin=page.getByRole('region',{name:'Настройка EstiMat'});await admin.waitFor()
      await admin.getByLabel('Объект ОСП').selectOption('obj-1')
      await admin.getByRole('button',{name:'Найти проекты'}).click()
      const occupied=admin.locator('.lv-history-row').filter({hasText:'Занятой проект'})
      await occupied.waitFor();assert.equal(await occupied.getByRole('button').isDisabled(),true)
      await admin.locator('.lv-history-row').filter({hasText:'Свободный проект'}).getByRole('button',{name:'Заменить'}).click()
      await admin.getByText('Привязка: пилот выключен').waitFor()
      await admin.getByRole('button',{name:'Включить пилот'}).click()
      await admin.getByText('Привязка: пилот включён').waitFor()
      await screenshot(page,'product-admin.png')
      assert.equal((await calls(page)).filter(c=>/\/links\/|\/tenders\/.+\/live/.test(c.path)).length,0)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('уведомление с одним API-запросом ведёт на нужный #vor',async()=>{
    const {page,errors,close}=await open({route:'/notifications'})
    try{
      await page.getByRole('tab',{name:/Живые ВОР/}).waitFor({timeout:120000})
      await page.getByRole('tab',{name:/Живые ВОР/}).click()
      await page.locator('.notif-item').filter({hasText:'Корпус 1'}).click()
      await waitCard(page)
      assert.equal(await page.evaluate(()=>window.__location.hash),'#vor-'+slot)
      assert.equal((await calls(page)).filter(c=>c.path==='/api/estimat/notifications').length,1)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })
})
