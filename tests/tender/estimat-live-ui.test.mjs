import { describe,it,before,after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand,browserLaunchOptions,REPO } from './lib/stand.mjs'

const launch=browserLaunchOptions()
const slot='11111111-1111-4111-8111-000000000001'
const second='11111111-1111-4111-8111-000000000005'
const frozen='11111111-1111-4111-8111-000000000007'
const deep=(id=slot)=>'/tenders/tender-1?tab=package#vor-'+id
const screenshotDir=process.env.ESTIMAT_UI_SCREENSHOT_DIR

describe('Живые ВОР: настоящий экран сотрудника', {skip:!launch&&'Нет Chromium',timeout:300000},()=>{
  let stand,browser
  before(async()=>{stand=await startStand(REPO);browser=await chromium.launch({...launch,headless:true})})
  after(async()=>{await browser?.close();await stand?.server.close()})
  const open=async({route=deep(),width=1280,height=900,extra=''}={})=>{
    const context=await browser.newContext({locale:'ru-RU',viewport:{width,height},acceptDownloads:true})
    const page=await context.newPage(),errors=[],dialogs=[]
    page.setDefaultTimeout(15000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error'&&!/Failed to load resource/.test(m.text()))errors.push(m.text())})
    page.on('dialog',async d=>{dialogs.push(d.message());await d.accept()})
    await page.goto(`${stand.url}?liveVor=1&items=18&cps=2&latency=0&route=${encodeURIComponent(route)}${extra}`)
    return {page,context,errors,dialogs,close:()=>context.close()}
  }
  const card=page=>page.getByRole('region',{name:'Живая ВОР EstiMat'})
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
      const oldKp=await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.map(p=>p.id))
      await btn(page,'Принять изменения').click();await waitAction(page,'/acknowledge')
      await page.waitForFunction(()=>window.__estimatState.summary.slots[0].links[0].acknowledgedToken===window.__estimatState.summary.slots[0].links[0].source.contentToken)
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/releases')).length,0)
      await btn(page,'Сформировать выпуск').click();await waitAction(page,'/releases')
      await card(page).getByText('Выпуск №2',{exact:false}).waitFor()
      assert.equal((await calls(page)).filter(c=>c.path.endsWith('/publish')).length,0)
      await btn(page,'Опубликовать участникам').click();await waitAction(page,'/publish')
      await card(page).getByText('Опубликован',{exact:true}).waitFor()
      assert.match(dialogs.at(-1),/штатного разбора/)
      await page.evaluate(()=>{const s=window.__estimatState.summary.slots[0];s.currentPublication={publicationId:'previous',releaseId:'older',s3DocumentId:'old-doc',publishedAt:'2026-12-11T09:00:00Z'}})
      await btn(page,'Проверить сейчас').click()
      await btn(page,'Повторно опубликовать').waitFor()
      await btn(page,'Повторно опубликовать').click();await waitAction(page,'/publish',2)
      await card(page).getByText('Опубликован',{exact:true}).waitFor()
      await btn(page,'Загрузить выпуск во вкладку ВОР').click()
      const dialog=card(page).getByRole('dialog',{name:'Загрузить состав выпуска'})
      await dialog.waitFor();assert.match(await dialog.innerText(),/КП прежних версий сохранятся/)
      await dialog.getByRole('button',{name:'Подтвердить'}).click();await waitAction(page,'/load-estimate')
      const load=(await calls(page)).find(c=>c.path.endsWith('/load-estimate'))
      assert.equal(load.body.expectedEstimateVersion,'11111111-1111-4111-8111-000000000004')
      await page.waitForFunction(()=>window.__fakeDb.tender_estimate_versions.some(v=>v.estimate_name==='Корпус 1'&&v.superseded_at!=null))
      assert.deepEqual(await page.evaluate(()=>window.__fakeDb.tender_counterparty_proposals.map(p=>p.id)),oldKp)
      await card(page).getByRole('button',{name:/^Загруженный состав/}).click()
      await card(page).getByText('Живая штукатурка').waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      // Скачивание разрешённого выпуска без новой вкладки.
      const downloaded=page.waitForEvent('download')
      await btn(page,'Скачать выпуск').click()
      assert.equal((await downloaded).suggestedFilename(),'Выпуск.xlsx')
      assert.equal(context.pages().length,1)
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
      await page.evaluate(()=>{window.__estimatState.nextRelease={empty:false,publicationError:'too_many'}})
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
      await card(page).getByText('Выпуск №2',{exact:false}).waitFor()
      await page.evaluate(()=>{window.__estimatState.fail=c=>/\/links\/[^/]+\/live$/.test(c.path)?{status:403,code:'forbidden'}:null})
      await card(page).getByLabel('Базис сравнения').selectOption('release')
      await card(page).getByRole('alert').filter({hasText:'Недостаточно прав'}).waitFor()
      assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
      assert.equal(await btn(page,'Принять изменения').isDisabled(),true)
      await card(page).getByRole('button',{name:/^Загруженный состав/}).click()
      assert.equal(await btn(page,'Опубликовать участникам').isDisabled(),true)
      assert.equal(await btn(page,'Загрузить выпуск во вкладку ВОР').isDisabled(),true)
      await card(page).getByRole('button',{name:'Живая ВОР',exact:true}).click()
      await page.evaluate(()=>{window.__estimatState.fail=null;const l=window.__estimatState.summary.slots[0].links[0];l.fresh=false;l.actuality='unknown';l.source.status='error'})
      await btn(page,'Проверить сейчас').click()
      await card(page).getByText('Данные не актуализированы',{exact:true}).waitFor()
      assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true)
      assert.deepEqual(errors,[])
    }finally{await close()}
  })

  it('цены только при эффективном праве и охвате; просмотр роли без объектов и подрядчик не запрашивают живой состав',async()=>{
    for(const extra of ['&noView=estimat_prices','&rolePreview=1&scope=obj-1','&canEdit=0&noView=estimat_prices','&noEdit=tenders&noView=estimat_prices']){
      const {page,errors,close}=await open({extra})
      try{await waitCard(page);assert.equal(await card(page).getByText('Сметная цена за ед.').count(),0)
        if(extra.includes('canEdit=0')){assert.equal(await btn(page,'Сформировать выпуск').isDisabled(),true);assert.equal(await btn(page,'Проверить сейчас').isEnabled(),true)}
        if(extra.includes('noEdit=tenders')){assert.equal(await btn(page,'Сформировать выпуск').isEnabled(),true);assert.equal(await btn(page,'Загрузить выпуск во вкладку ВОР').isDisabled(),true)}
        assert.deepEqual(errors,[])
      }finally{await close()}
    }
    for(const extra of ['&rolePreview=1','&scope=obj-2','&asRole=contractor']){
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
      assert.equal(await card(page).getByRole('button',{name:/Загруженный состав|Загрузить выпуск/}).count(),0)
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
      await page.getByRole('tab',{name:/Новая живая ВОР/}).click()
      await card(page).waitFor();assert.equal(await page.evaluate(()=>window.__location.hash),'#vor-'+second)
      assert.deepEqual(errors,[])
    }finally{await close()}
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
