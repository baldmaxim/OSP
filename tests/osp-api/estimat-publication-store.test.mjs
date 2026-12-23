// Э8а: временная PostgreSQL, настоящий общий генератор, обычные
// версии документов/КП и поддельное закрытое хранилище. Никаких сетевых ключей.
import { describe,it,before,after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { ROOT,signalDbSkip,startSignalDb,uuid } from './lib/signal-db.mjs'
import { createEstimatPublicationStore,createEstimatPublicationStorage } from '../../server/osp-api/src/lib/estimatPublicationStore.js'
import { createEstimatLiveStore } from '../../server/osp-api/src/lib/estimatLiveStore.js'
import { buildEstimatBasis } from '../../server/osp-api/src/shared/estimatLiveDiff.js'
import * as book from '../../server/osp-api/src/shared/estimatVorBook.js'
import { buildEstimatVorBook } from '../tender/lib/estimat-vor-machine-book.mjs'
import { bookSample } from '../tender/lib/estimat-book-samples.mjs'
import { vorFilesForImport,planFileImports,shadowedTabNames,currentSourceViews } from '../../server/osp-api/src/shared/supplyAutoImport.js'
import { parseInChild,createSupplyImport } from '../../server/osp-api/src/lib/supplyImport.js'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import {installAccess} from '../../server/osp-api/src/lib/access.js'
import {createRateLimit} from '../../server/osp-api/src/lib/limits.js'
import {createEstimatRuntime} from '../../server/osp-api/src/lib/estimatRuntime.js'
import {registerEstimatPublication} from '../../server/osp-api/src/routes/estimatPublication.js'
import {registerEstimatLive} from '../../server/osp-api/src/routes/estimatLive.js'

const MIG='20270325_estimat_publications'
const ya=n=>path.join(ROOT,'migration','yandex',n+'.sql')
const read=f=>fs.readFileSync(f,'utf8')
const check=ya(MIG+'.check'),rollback=path.join(ROOT,'migration','rollback',MIG+'_rollback.sql')
const dto=JSON.parse(read(path.join(ROOT,'integration','osp-tender','samples','content-200-regular.json'))).response.body.data
const id=n=>uuid('e8',n),q=v=>v==null?'null':"'"+String(v).replaceAll("'","''")+"'"
const who=userId=>({userId,email:''})
const TOKEN=c=>'sha256:'+c.repeat(64)
const O={a:id(1),b:id(2)},U={admin:id(3),edit:id(4),view:id(5),foreign:id(6),contractor:id(7),vors:id(8),materials:id(11)}
const CP=id(9),P={a:dto.projectId,b:id(10)}
const ETAG='"fixture"',DAY=86400000
const sha=v=>createHash('sha256').update(v).digest('hex')
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}}
const skip=process.env.ESTIMAT_PUBLICATION_STATIC_ONLY==='1'?'только быстрые проверки':signalDbSkip
function fnText(file,name) {
  const text=read(file),start=text.indexOf('CREATE OR REPLACE FUNCTION '+name+'('),end=text.indexOf('\n$$;',start)
  assert.ok(start>=0&&end>start,name)
  return text.slice(start,end+4)
}

describe('Э8а: закрытая схема и S3 адаптер',()=>{
  it('CopyObject с If-Match и COPY метаданными; удалить можно только зарезервированный обычный ключ',async()=>{
    const src='estimat-releases/'+id(20)+'/'+id(21)+'/'+id(22)+'.xlsx'
    const dst='tenders/'+id(20)+'/'+id(23)+'-VOR.xlsx',calls=[]
    const hash='a'.repeat(64),s=createEstimatPublicationStorage({bucket:'synthetic',s3:{async send(cmd,opts){
      calls.push({name:cmd.constructor.name,input:cmd.input,opts})
      if(cmd.constructor.name==='HeadObjectCommand')return{ContentLength:30,Metadata:{sha256:hash},ETag:ETAG}
    }}})
    const signal=new AbortController().signal
    assert.deepEqual(await s.head({key:src,signal}),{size:30,sha256:hash,etag:ETAG})
    await s.copy({sourceKey:src,key:dst,sourceEtag:ETAG,signal});await s.delete({key:dst,signal})
    assert.deepEqual(calls.map(c=>c.name),['HeadObjectCommand','CopyObjectCommand','DeleteObjectCommand'])
    assert.equal(calls[1].input.CopySource,'synthetic/'+src);assert.equal(calls[1].input.CopySourceIfMatch,ETAG)
    assert.equal(calls[1].input.MetadataDirective,'COPY');assert.equal(calls[1].input.ACL,undefined)
    assert.equal(calls[1].opts.abortSignal,signal)
    await assert.rejects(s.delete({key:src,signal}),{code:'storage_unavailable'})
    await assert.rejects(s.copy({sourceKey:src,key:dst,sourceEtag:'*',signal}),{code:'storage_unavailable'})
    assert.equal(calls.length,3)
  })
  it('только Яндекс, явный закрытый loader; откат сохраняет данные и исправления охвата',()=>{
    const sql=read(ya(MIG))
    assert.doesNotMatch(sql,/^--\s*osp:allow/m)
    assert.match(sql,/CREATE OR REPLACE FUNCTION osp_private\.estimat_load_release/)
    assert.match(sql,/ручная загрузка не принимает выпуск EstiMat/)
    assert.equal(read(check),read(path.join(ROOT,'migration','backup','checks',MIG+'.sql')))
    assert.doesNotMatch(read(rollback).replace(/--.*$/gm,''),/DROP TABLE|DROP COLUMN|DELETE FROM|CASCADE|TRUNCATE/i)
    assert.ok(!fs.existsSync(path.join(ROOT,'supabase','migrations',MIG+'.sql')))
  })
})

describe('Э8а: PostgreSQL 17, публикации, W и атомарный КП', {skip},()=>{
  let fixture,db,liveStore,store,time=Date.now(),serial=100,readOnly=false,copies=0,heads=0
  let onCopy,onHead,onDelete
  const files=new Map()
  const tick=(ms=1000)=>{time+=ms;return new Date(time)}
  const sql=(query,args=[])=>db.write(null,async tx=>(await tx.query(query,args)).rows)
  const one=async(query,args=[]) => (await sql(query,args))[0]
  const as=(user,query,args=[])=>db.write(who(user),async tx=>(await tx.query(query,args)).rows)
  const binding=(o,p)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_set(${q(o)},${q(p)},null,null)`)
  const enabled=(o,v)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_live_set(${q(o)},${v})`)
  const storage={
    async head({key}) {heads++;if(onHead)return onHead(key);const f=files.get(key);if(!f)throw Error('нет объекта');return{size:f.bytes.length,sha256:f.sha256,etag:f.etag}},
    async copy({sourceKey,key,sourceEtag}) {copies++;const f=files.get(sourceKey);assert.equal(sourceEtag,f.etag);files.set(key,{...f,etag:'"copied-'+copies+'"'});await onCopy?.(key)},
    async delete({key}) {await onDelete?.(key);files.delete(key)},
  }
  const makeStore=(over={})=>createEstimatPublicationStore({db,storage,now:()=>time,isReadOnly:()=>readOnly,...over})
  const current=f=>one('select row_version::text as version,version_group_id,estimate_name from osp_private.tender_vor_slots where id=$1',[f.slot])
  const publish=async(f,release=f.release,opts={},user=U.edit,s=store)=>s.publish(who(user),release,{expectedTargetVersion:(await current(f)).version,...opts})
  const load=async(f,release=f.release,opts={},user=U.edit,s=store)=>s.loadEstimate(who(user),release,{expectedTargetVersion:(await current(f)).version,expectedEstimateVersion:null,...opts})
  const events=f=>sql('select * from osp_private.estimat_vor_publications where slot_id=$1 order by published_at,id',[f.slot])
  const docs=f=>sql("select * from public.s3_documents where owner_type='tender' and owner_id=$1 order by created_at,id",[f.tender])
  const rows=version=>sql('select * from public.tender_estimate_items where version_id=$1 order by row_number',[version])
  const releaseRow=r=>one('select * from osp_private.estimat_vor_releases where id=$1',[r])
  const manualRows=[{row_number:1,code:'Р',cost_name:'Ручная позиция',unit:'м',work_volume:3}]
  const manual=(f,name,expected=null,user=U.edit)=>as(user,'select public.tender_estimate_replace($1,$2,$3,$4) as r',[f.tender,name,JSON.stringify(manualRows),expected]).then(r=>r[0].r)
  const cp=(f,name,version,items,user=U.edit,clear=false)=>as(user,`select public.tender_proposal_replace($1,$2,$3,$4::uuid[],$5::jsonb,$6::date,$7) as g`,
    [f.tender,CP,name,[version],JSON.stringify(items),clear?null:'2026-12-11',clear]).then(r=>r[0].g)
  const capture=g=>sql('select * from osp_private.estimat_kp_basis where proposal_group_id=$1 order by slot_id',[g])
  const target=f=>({sourceVorId:f.data.vorId,projectId:f.data.projectId,estimateId:f.data.estimateId})
  async function newRelease(f,data=f.data,publicationError) {
    if(data!==f.data) {await liveStore.saveContent(target(f),data,{checkedAt:tick(),etag:ETAG,intervalSec:60});f.data=data}
    const r=id(++serial),basisId=id(++serial),b=buildEstimatBasis(data),snapshot=book.createEstimatReleaseSnapshot(data)
    const bytes=buildEstimatVorBook(snapshot),verified=book.verifyEstimatVorBook(bytes,snapshot)
    const key='estimat-releases/'+f.tender+'/'+f.slot+'/'+r+'.xlsx'
    files.set(key,{bytes:Buffer.from(bytes),sha256:sha(bytes),etag:ETAG})
    await db.write(null,async tx=>{
      await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
        source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
        values($1,$2,'release',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
      [basisId,f.link,b.contentToken,b.priceToken,b.hashSchemaVersion,b.sourceName,b.sourceArchived,b.sourceDeletionMarked,
        JSON.stringify(b.filters),JSON.stringify(b.rows),U.edit])
      await tx.query(`insert into osp_private.estimat_vor_releases(id,slot_id,link_id,seq,content_token,generator_version,s3_key,created_by)
        values($1,$2,$3,(select coalesce(max(seq),0)+1 from osp_private.estimat_vor_releases where slot_id=$2),$4,$5,$6,$7)`,
      [r,f.slot,f.link,data.contentToken,book.ESTIMAT_VOR_GENERATOR_VERSION,key,U.edit])
      await tx.query(`update osp_private.estimat_vor_releases set status='ready',basis_id=$2,file_sha256=$3,file_size=$4,snapshot_sha256=$5,
        publication_checked=true,publication_error=$6 where id=$1`,[r,basisId,sha(bytes),bytes.length,sha(JSON.stringify(snapshot)),publicationError??verified.publicationError])
      await tx.query('update osp_private.estimat_vor_links set last_release_id=$2,ack_basis_id=$3 where id=$1',[f.link,r,basisId])
      await tx.query('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1',[f.slot])
    })
    f.release=r;return r
  }
  async function newLink({legacy=false,empty=false,name='ВОР Э8',object=O.a,project=P.a,dataPatch={},existingTender=null,beforeSlot=null}={}) {
    const tender=existingTender??id(++serial),slot=id(++serial),link=id(++serial),source=id(++serial),start=id(++serial)
    const data={...structuredClone(dto),vorId:source,projectId:project,vorNo:1,contentToken:TOKEN('a'),priceToken:TOKEN('b'),
      name:'Синтетическая ВОР',rows:empty?[]:structuredClone(dto.rows),removed:[],...dataPatch}
    await db.write(null,async tx=>{
      if(!existingTender) {
        await tx.query("insert into public.tenders(id,object_id,work_description,status) values($1,$2,'Синтетический тендер','Идет тендерная процедура')",[tender,object])
        await tx.query("insert into public.tender_counterparties(tender_id,counterparty_id,status) values($1,$2,'request_sent')",[tender,CP])
      }
      if(beforeSlot)await beforeSlot(tx,{tender,slot})
      await tx.query("insert into osp_private.tender_vor_slots(id,tender_id,name,version_group_id,created_via,created_by) values($1,$2,$3,$4,'tender',$5)",[slot,tender,name,legacy?slot:null,U.edit])
      if(legacy&&!beforeSlot)await tx.query("insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category,version_group_id) values($1,'tender',$2,'old/legacy.xlsx','Старая.xlsx','vor',$1)",[slot,tender])
      assert.equal(await liveStore.writeContent(tx,data,{etag:ETAG,checkedAt:tick(),intervalSec:60}),true)
      await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,
        source_vor_no,source_name,linked_by,linked_via) values($1,$2,$3,$4,$5,$6,$7,1,'История',$8,'tender')`,
      [link,slot,tender,object,data.projectId,data.estimateId,source,U.edit])
      const b=buildEstimatBasis(data)
      await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
        source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
        values($1,$2,'start',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
      [start,link,b.contentToken,b.priceToken,b.hashSchemaVersion,b.sourceName,b.sourceArchived,b.sourceDeletionMarked,
        JSON.stringify(b.filters),JSON.stringify(b.rows),U.edit])
      await tx.query('update osp_private.estimat_vor_links set start_basis_id=$2,ack_basis_id=$2 where id=$1',[link,start])
    })
    const f={tender,slot,link,data,start,name}
    await newRelease(f);return f
  }
  // Выпуск версии обработки «estimat-book-1»: файл — книга EstiMat как есть (образец), базис и снимок — из состава ВОР связи.
  async function newBookRelease(f,bytes,publicationError=null) {
    const r=id(++serial),basisId=id(++serial),b=buildEstimatBasis(f.data),snapshot=book.createEstimatReleaseSnapshot(f.data)
    const key='estimat-releases/'+f.tender+'/'+f.slot+'/'+r+'.xlsx'
    files.set(key,{bytes:Buffer.from(bytes),sha256:sha(bytes),etag:ETAG})
    await db.write(null,async tx=>{
      await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
        source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
        values($1,$2,'release',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
      [basisId,f.link,b.contentToken,b.priceToken,b.hashSchemaVersion,b.sourceName,b.sourceArchived,b.sourceDeletionMarked,
        JSON.stringify(b.filters),JSON.stringify(b.rows),U.edit])
      await tx.query(`insert into osp_private.estimat_vor_releases(id,slot_id,link_id,seq,content_token,generator_version,s3_key,created_by)
        values($1,$2,$3,(select coalesce(max(seq),0)+1 from osp_private.estimat_vor_releases where slot_id=$2),$4,'estimat-book-1',$5,$6)`,
      [r,f.slot,f.link,f.data.contentToken,key,U.edit])
      await tx.query(`update osp_private.estimat_vor_releases set status='ready',basis_id=$2,file_sha256=$3,file_size=$4,snapshot_sha256=$5,
        publication_checked=true,publication_error=$6 where id=$1`,[r,basisId,sha(bytes),bytes.length,sha(JSON.stringify(snapshot)),publicationError])
      await tx.query('update osp_private.estimat_vor_links set last_release_id=$2,ack_basis_id=$3 where id=$1',[f.link,r,basisId])
      await tx.query('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1',[f.slot])
    })
    f.release=r;return r
  }
  async function point(f,r) {
    const release=await releaseRow(r)
    await sql('update osp_private.estimat_vor_links set last_release_id=$2,ack_basis_id=$3 where id=$1',[f.link,r,release.basis_id])
    await sql('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1',[f.slot])
    f.release=r
  }
  const ordinary=async(f,category='vor_statement',group=f.slot,owner=f.tender)=>{
    const d=id(++serial)
    await sql("insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category,version_group_id,created_at) values($1,'tender',$2,$3,'Ручная новая.xlsx',$4,$5,clock_timestamp())",[d,owner,'manual/'+d+'.xlsx',category,group])
    return d
  }
  let backfill,backfillDoc,contractorFixture,contractorManual,retainedMapping,oldSupply,oldSupplySource
  before(async()=>{
    fixture=await startSignalDb({migrate:false})
    fixture.sql(`create schema if not exists osp_meta;
      create table if not exists osp_meta.policy_roles(schema_name text,table_name text,policy_name text,roles text[],primary key(schema_name,table_name,policy_name));
      create table public.tenders(id uuid primary key,object_id uuid references public.objects(id) on delete set null,
      work_description text not null,status text not null,tender_type text not null default 'main',deleted_at timestamptz,
      department text not null default 'construction',public_tender_number integer,created_at timestamptz default now(),parent_tender_id uuid);
      create table public.s3_documents(id uuid primary key,owner_type text not null,owner_id uuid not null,s3_key text not null,
        file_name text not null,doc_category text,version_group_id uuid,created_at timestamptz not null default now(),
        mime_type text,size_bytes bigint,uploaded_by uuid,uploaded_by_name text,sha256 text,content_etag text);
      create table public.tender_supply_sources(id uuid primary key default gen_random_uuid(),
        tender_id uuid not null references public.tenders on delete cascade,estimate_name text not null,source text not null,
        s3_document_id uuid references public.s3_documents on delete set null, file_name text,sheet_name text,column_map jsonb,
        source_version text,positions jsonb not null default '[]',positions_count integer not null default 0,row_version integer not null default 1,
        parsed_by uuid,parsed_at timestamptz default now(),created_at timestamptz default now(),updated_at timestamptz default now(),
        prior_document_ids uuid[] not null default '{}',separate_at timestamptz,separate_by uuid,unique(tender_id,estimate_name));
      create table public.tender_vor_supply_rates(id uuid primary key default gen_random_uuid(),tender_id uuid,estimate_name text,material_name text,supply_price numeric);
      create table public.tender_supply_import_state(tender_id uuid primary key,status text,files_sig text,tab_sig text,parser_version integer,
        issues jsonb,positions_count integer,checked_at timestamptz);
      create function public.supply_rates_locked(uuid) returns boolean language sql stable as $$ select false $$;
      create table public.tender_audit_log(id uuid primary key default gen_random_uuid(),tender_id uuid not null,event_type text not null,
        old_value jsonb,new_value jsonb,description text,changed_by_name text,changed_by_role text);
      create table public.tender_counterparties(id uuid primary key default gen_random_uuid(),tender_id uuid references public.tenders on delete cascade,
        counterparty_id uuid references public.counterparties on delete cascade,status text,unique(tender_id,counterparty_id));
      create table public.tender_estimate_items(id uuid primary key default gen_random_uuid(),tender_id uuid not null references public.tenders on delete cascade,
        row_number integer not null,code varchar(50),cost_type varchar(255),cost_name text not null,calculation_note text,unit varchar(50),
        work_volume numeric(15,4),material_consumption numeric(15,4),created_at timestamptz default now(),updated_at timestamptz default now(),
        estimate_name text default 'Основная смета',is_section boolean default false,original_row_number text,outline_level integer default 0 not null);
      create table public.tender_counterparty_proposals(id uuid primary key default gen_random_uuid(),tender_id uuid not null references public.tenders on delete cascade,
        counterparty_id uuid not null references public.counterparties on delete cascade,estimate_item_id uuid not null references public.tender_estimate_items on delete cascade,
        unit_price_materials numeric(15,2),unit_price_works numeric(15,2),total_unit_price numeric(15,2),total_materials numeric(15,2),
        total_works numeric(15,2),total_cost numeric(15,2),participant_note text,proposal_date date,proposal_group_id uuid);
      do $$ declare n text; begin foreach n in array array['tenders','s3_documents','tender_supply_sources','tender_audit_log',
        'tender_counterparties','tender_estimate_items','tender_counterparty_proposals','tender_vor_supply_rates','tender_supply_import_state'] loop
        execute format('alter table public.%I enable row level security',n);
        execute format('alter table public.%I force row level security',n);
        execute format('create policy osp_internal on public.%I for all using ((select osp_private.bypass())) with check ((select osp_private.bypass()))',n);
      end loop; end $$;`)
    fixture.sql(fnText(path.join(ROOT,'supabase','migrations','20261010_r2ab_employee_only.sql'),'public.osp_is_employee'))
    fixture.sql(fnText(ya('20261020_supply_pricing'),'public.supply_norm_name'))
    // Как load-single-owner.sql помечает служебные функции в Яндексе.
    fixture.sql("alter function public.osp_can(text,text) set application_name='osp:internal'; alter function public.is_admin() set application_name='osp:internal';")
    fixture.sql(fnText(ya('20261020_supply_pricing'),'public.supply_can_edit'))
    // Настоящий RPC переноса, реальные ключи overlap и ветка триггера
    // истории при смене имени. Прочий расчёт ставок здесь не нужен.
    fixture.sql(`alter table public.tender_vor_supply_rates add column material_key text generated always as (public.supply_norm_name(material_name)) stored;
      create table public.tender_supply_links(id uuid primary key default gen_random_uuid(),tender_id uuid not null,
        estimate_name text not null,material_name text not null,material_key text generated always as(public.supply_norm_name(material_name)) stored,url text not null,
        unique(tender_id,estimate_name,material_key));
      create table public.tender_supply_revisions(id bigint generated always as identity primary key,tender_id uuid not null,estimate_name text not null);
      alter table public.tender_supply_links enable row level security;
      alter table public.tender_supply_links force row level security;
      create policy osp_internal on public.tender_supply_links for all using((select osp_private.bypass())) with check((select osp_private.bypass()));
      do $$ declare n text; begin foreach n in array array['tender_supply_sources','tender_vor_supply_rates','tender_supply_links'] loop
        execute format('create policy supply_staff on public.%I for all using (public.supply_can_edit()) with check(public.supply_can_edit())',n);
      end loop; end $$;`)
    fixture.sql(fnText(ya('20261029_supply_vor_versions'),'public.tender_supply_revision_write')+
      '\ncreate trigger tender_supply_sources_revision after update of estimate_name on public.tender_supply_sources for each row execute function public.tender_supply_revision_write();')
    fixture.sql(fnText(ya('20261029_supply_vor_versions'),'public.tender_supply_sources_compute')+
      '\ncreate trigger tender_supply_sources_compute before insert or update on public.tender_supply_sources for each row execute function public.tender_supply_sources_compute();')
    // Реальные политики SQL18/20261201/20270301 над синтетическим
    // участником managed кабинета; роль-владелец не superuser и FORCE RLS.
    fixture.sql(`create function public.current_counterparty_id() returns uuid language sql stable security definer set application_name='osp:internal'
      as $$ select counterparty_id from public.user_roles where user_id=auth.uid() and is_approved and not is_blocked $$;
      create function public.osp_counterparty_id() returns uuid language sql stable as $$ select public.current_counterparty_id() $$;
      create function public.osp_self_registered() returns boolean language sql stable as $$ select false $$;
      create function public.is_my_tender(p_tender uuid) returns boolean language sql stable security definer set application_name='osp:internal'
        as $$ select exists(select 1 from public.tender_counterparties where tender_id=p_tender and counterparty_id=public.current_counterparty_id()) $$;
      create function public.bid_access(uuid) returns text language sql stable as $$ select case when auth.uid()=${q(U.contractor)}::uuid then 'open'::text end $$;
      create function public.bid_tender_open(uuid) returns boolean language sql stable as $$ select true $$;`)
    fixture.sql(fnText(ya('20270307_s3_document_versions'),'public.bid_vor_superseded'))
    fixture.sql(fnText(ya('20270307_s3_document_versions'),'public.s3_documents_version_guard')+
      `\ncreate trigger s3_documents_version_guard before insert or update of version_group_id,owner_type,owner_id,doc_category
      on public.s3_documents for each row when (new.version_group_id is not null) execute function public.s3_documents_version_guard();`)
    assert.match(fixture.sql(read(check)),/^FAIL/m)
    assert.match(fixture.sqlError(read(ya(MIG))).message,/Э8 требует/)
    fixture.applyFile(ya('20270317_tender_estimate_versions'))
    const e2=ya('20270318_tender_estimate_consumers')
    for(const n of ['tender_estimate_archive_guard','tender_proposal_current_guard','tender_estimate_replace','tender_proposal_replace','contractor_kp_item_open'])fixture.sql(fnText(e2,'public.'+n))
    const priorPolicy=read(e2),policyStart=priorPolicy.indexOf('DROP POLICY IF EXISTS portal_contractor_select ON public.tender_estimate_items;')
    fixture.sql(priorPolicy.slice(policyStart,priorPolicy.indexOf('-- Реализация Э1',policyStart)))
    const insertPolicy=read(ya('20261201_contractor_access')),insertStart=insertPolicy.indexOf('DROP POLICY IF EXISTS portal_contractor_insert ON public.tender_counterparty_proposals;')
    fixture.sql(insertPolicy.slice(insertStart,insertPolicy.indexOf('DROP POLICY IF EXISTS portal_contractor_delete',insertStart)))
    const docPolicy=read(ya('20270301_bid_site_pricing')),docStart=docPolicy.indexOf('DROP POLICY IF EXISTS portal_contractor_select ON public.s3_documents;')
    fixture.sql(docPolicy.slice(docStart,docPolicy.indexOf('COMMENT ON POLICY portal_contractor_select ON public.s3_documents',docStart)))
    fixture.sql(`create trigger tender_estimate_archive_guard before update on public.tender_estimate_items for each row execute function public.tender_estimate_archive_guard();
      create trigger tender_proposal_current_guard before insert or update or delete on public.tender_counterparty_proposals for each row execute function public.tender_proposal_current_guard();`)
    for(const n of ['20261111_api_keys','20270319_estimat_live_vor','20270320_estimat_api_key_scope',
      '20270321_estimat_live_read','20270323_estimat_inbound_links','20270324_estimat_releases'])fixture.applyFile(ya(n))
    db=await fixture.serverDb({max:8})
    liveStore=createEstimatLiveStore({db,now:()=>time,isReadOnly:()=>readOnly})
    store=makeStore()
    fixture.sql(`insert into public.objects(id,name,address) values(${q(O.a)},'А','А'),(${q(O.b)},'Б','Б');
      insert into public.roles(key,label,object_scoped) values('admin','Администратор',false),('edit','Правка',true),('view','Просмотр',true),('vors','ВОР',true),('materials','Материалы',true),('contractor','Подрядчик',false);
      insert into public.role_permissions(role,section,can_view,can_edit) values('edit','tenders',true,true),('view','tenders',true,false),
        ('vors','vors',true,true),('materials','tenders_materials',true,false),('contractor','tenders',true,true);
      insert into public.counterparties(id,name) values(${q(CP)},'Синтетический подрядчик');
      insert into public.user_roles(user_id,role,full_name,is_approved,is_blocked,counterparty_id,object_ids) values
        (${q(U.admin)},'admin','Администратор',true,false,null,'{}'),(${q(U.edit)},'edit','Автор',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.view)},'view','Просмотр А',true,false,null,array[${q(O.a)}]::uuid[]),(${q(U.foreign)},'edit','Сотрудник Б',true,false,null,array[${q(O.b)}]::uuid[]),
        (${q(U.vors)},'vors','Правка ВОР',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.materials)},'materials','Снабжение',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.contractor)},'contractor','Подрядчик',true,false,${q(CP)},'{}');`)
    binding(O.a,P.a);enabled(O.a,true);binding(O.b,P.b);enabled(O.b,true)
    // Старый факт опубликования до Э8, обычный документ уже удалён.
    backfill=await newLink()
    await sql('update osp_private.tender_vor_slots set version_group_id=id where id=$1',[backfill.slot])
    backfillDoc=await ordinary(backfill)
    await sql('update osp_private.estimat_vor_releases set published_at=clock_timestamp(),published_by=$2,s3_document_id=$3 where id=$1',[backfill.release,U.edit,backfillDoc])
    await sql('delete from public.s3_documents where id=$1',[backfillDoc])
    oldSupply=await newLink({legacy:true})
    oldSupplySource=(await sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,'До SQL25','vor_file',$2) returning id",[oldSupply.tender,oldSupply.slot]))[0].id
    fixture.applyFile(ya(MIG));fixture.applyFile(ya(MIG))
    assert.deepEqual(await sql('select source_id,document_id from osp_private.estimat_supply_source_lineage where tender_id=$1',[oldSupply.tender]),[{source_id:oldSupplySource,document_id:oldSupply.slot}])
    assert.deepEqual(await as(U.edit,'select * from osp_private.estimat_supply_source_lineage'),[])
    assert.deepEqual(await as(U.contractor,'select * from osp_private.estimat_supply_doc_lineage'),[])
    assert.doesNotMatch(fixture.sql(read(check)),/FAIL/)
  })
  after(async()=>{await db?.close();await fixture?.stop()})

  it('бэкфилл первого факта даже без файла; закрытость таблиц, запрет отдельной правки/удаления',async()=>{
    const [p]=await events(backfill)
    assert.equal(p.s3_document_id,backfillDoc);assert.equal((await docs(backfill)).length,0)
    assert.equal(fixture.as(U.view,'select count(*) from osp_private.estimat_vor_publications').split('\n')[0],'0')
    await assert.rejects(sql('update osp_private.estimat_vor_publications set published_by=$2 where id=$1',[p.id,U.admin]),{code:'23514'})
    await assert.rejects(sql('delete from osp_private.estimat_vor_publications where id=$1',[p.id]),{code:'23514'})
  })
  it('managed contractor SELECT * и собственное КП: только ручная W, даже после публикации живого файла',async()=>{
    const x=await newLink({name:'Живая ВОР'}),manualV=await manual(x,'Ручная ВОР'),[mw]=await rows(manualV.version_id)
    contractorFixture=x;contractorManual=mw.id
    const live=await load(x),lw=(await rows(live.version.version_id)).find(r=>r.code==='Р')
    await cp(x,'Ручная ВОР',manualV.version_id,[{i:mw.id,m:0,w:6}])
    await cp(x,'Живая ВОР',live.version.version_id,[{i:lw.id,m:0,w:9}])
    const visible=async()=>{
      const w=await as(U.contractor,'select * from public.tender_estimate_items where tender_id=$1',[x.tender])
      assert.deepEqual(w.map(r=>r.id),[mw.id])
      assert.ok(w.every(r=>r.source_item_id==null&&r.source_material_id==null))
      const kp=await as(U.contractor,'select * from public.tender_counterparty_proposals where tender_id=$1',[x.tender])
      assert.deepEqual(kp.map(r=>r.estimate_item_id),[mw.id])
    }
    await visible()
    const allowed=await as(U.contractor,'select public.contractor_kp_item_open($1,$2) as manual,public.contractor_kp_item_open($1,$3) as live',[x.tender,mw.id,lw.id])
    assert.deepEqual(allowed[0],{manual:true,live:false})
    await assert.rejects(as(U.contractor,'insert into public.tender_counterparty_proposals(tender_id,counterparty_id,estimate_item_id) values($1,$2,$3)',[x.tender,CP,lw.id]),{code:'42501'})
    assert.equal((await as(U.contractor,'delete from public.tender_counterparty_proposals where estimate_item_id=$1 returning id',[lw.id])).length,0)
    const p=await publish(x)
    assert.deepEqual((await as(U.contractor,'select id from public.s3_documents where owner_id=$1',[x.tender])).map(r=>r.id),[p.s3DocumentId])
    await visible()
    assert.equal((await as(U.contractor,'select count(*)::int n from osp_private.estimat_vor_releases')).at(0).n,0)
  })
  it('служебная и пользовательская mapping: только doc id/имя, оба staff права+охват, forceFull сохраняется',async()=>{
    const x=await newLink(),pub=await publish(x)
    const empty=await as(U.materials,'select osp_private.estimat_supply_mapping($1) as r',[x.tender])
    assert.deepEqual(empty[0].r,{mappings:[]})
    await load(x)
    const expected={mappings:[{documentId:pub.s3DocumentId,estimateName:x.name,boundSourceId:null}]}
    retainedMapping={x,expected}
    for(const user of [U.edit,U.view,U.materials])assert.deepEqual((await as(user,'select osp_private.estimat_supply_mapping($1) as r',[x.tender]))[0].r,expected)
    await assert.rejects(as(U.foreign,'select osp_private.estimat_supply_mapping($1)',[x.tender]),{code:'EM404'})
    await assert.rejects(as(U.contractor,'select osp_private.estimat_supply_mapping($1)',[x.tender]),{code:'EM403'})
    await assert.rejects(as(U.vors,'select osp_private.estimat_supply_mapping($1)',[x.tender]),{code:'EM403'})
    assert.deepEqual(await sql('select document_id,estimate_name from osp_private.estimat_supply_file_mapping where tender_id=$1',[x.tender]),[{document_id:pub.s3DocumentId,estimate_name:x.name}])
    await sql('update osp_private.estimat_live_sources set force_full=true where source_vor_id=$1',[x.data.vorId])
    assert.equal((await liveStore.readTender(who(U.edit),x.tender)).slots[0].links[0].source.forceFull,true)
  })
  let f,first,initialRelease,latest
  it('публикация в legacy vor, обычный файл становится текущим у кабинета и снабжения; повтор без копии',async()=>{
    f=await newLink({legacy:true});initialRelease=f.release
    const old=(await docs(f))[0],before=copies
    first=await publish(f)
    assert.equal(first.already,false);assert.equal(copies,before+1)
    const all=await docs(f),d=all.find(x=>x.id===first.s3DocumentId)
    assert.deepEqual(all.find(x=>x.id===old.id),old);assert.equal(d.doc_category,'vor_statement');assert.equal(d.version_group_id,f.slot)
    assert.equal(d.sha256,(await releaseRow(initialRelease)).file_sha256);assert.equal(d.content_etag,files.get(d.s3_key).etag)
    assert.deepEqual(await as(U.contractor,'select * from public.bid_vor_superseded($1)',[f.tender]),[{file_id:old.id,current_file_id:d.id}])
    const supply=vorFilesForImport(all.map(x=>({...x,created_at:x.created_at.toISOString()})))
    assert.deepEqual(supply.map(x=>x.id),[d.id]);assert.ok((await parseInChild(files.get(d.s3_key).bytes,null)).positions.length>0)
    assert.equal((await publish(f)).already,true);assert.equal(copies,before+1)
    const summary=await liveStore.readTender(who(U.view),f.tender)
    assert.equal(summary.slots[0].currentPublication.publicationId,first.publicationId)
    assert.equal(summary.slots[0].links[0].releases[0].publications.length,1)
    await assert.rejects(ordinary(f,'rd'),{code:'23514'})
    const other=await newLink({object:O.b,project:P.b})
    await assert.rejects(ordinary(f,'vor_statement',f.slot,other.tender),{code:'23514'})
  })
  it('два слота с одинаковой подписью дают два списка снабжения, название файла стабильно по линии',async()=>{
    const a=await newLink({name:'Одинаковая ВОР'}),b=await newLink({name:'Одинаковая ВОР',existingTender:a.tender})
    const a1=await publish(a),b1=await publish(b)
    const oldName=(await docs(a)).find(d=>d.id===a1.s3DocumentId).file_name
    const currentDocs=()=>docs(a).then(all=>vorFilesForImport(all.map(x=>({...x,created_at:x.created_at.toISOString()}))))
    let plan=planFileImports(await currentDocs(),[],[])
    assert.equal(plan.jobs.length,2);assert.equal(plan.skipped.length,0)
    assert.notEqual(plan.jobs[0].name,plan.jobs[1].name)
    await newRelease(a,{...a.data,contentToken:TOKEN('c')})
    const a2=await publish(a)
    assert.equal((await docs(a)).find(d=>d.id===a2.s3DocumentId).file_name,oldName)
    plan=planFileImports(await currentDocs(),[],[])
    assert.deepEqual(plan.jobs.map(j=>j.doc.id).sort(),[a2.s3DocumentId,b1.s3DocumentId].sort())
    assert.equal(plan.skipped.length,0)
  })
  it('новый выпуск и возврат прежнего токена: повторная публикация новой обычной версией, первый факт неизменен',async()=>{
    const old=structuredClone(await releaseRow(initialRelease))
    const data={...f.data,contentToken:TOKEN('c')}
    const r2=await newRelease(f,data),second=await publish(f)
    assert.notEqual(second.releaseId,initialRelease)
    await point(f,initialRelease)
    latest=await publish(f)
    assert.notEqual(latest.publicationId,first.publicationId);assert.notEqual(latest.s3DocumentId,first.s3DocumentId)
    assert.equal(latest.releaseId,initialRelease);assert.deepEqual(await releaseRow(initialRelease),old)
    assert.equal((await events(f)).length,3)
    assert.equal((await docs(f)).length,4)
    assert.equal((await one('select count(*)::int n from osp_private.estimat_vor_releases where slot_id=$1',[f.slot])).n,2)
    const m=await liveStore.readTender(who(U.edit),f.tender)
    assert.equal(m.slots[0].currentPublication.publicationId,latest.publicationId)
    assert.deepEqual(m.slots[0].links[0].releases.find(r=>r.releaseId===initialRelease).publications.map(p=>p.publicationId).sort(),[first.publicationId,latest.publicationId].sort())
    await assert.rejects(publish(f,r2),{code:'release_not_current'})
  })
  it('W: явный выбор ручной сметы, точные строки/ID/объёмы, КП прежней версии и основание публикации сохранены',async()=>{
    const manualV=await manual(f,f.name),[work]=await rows(manualV.version_id)
    const group=await cp(f,f.name,manualV.version_id,[{i:work.id,m:0,w:17}])
    const [basis]=await capture(group)
    assert.equal(basis.publication_id,latest.publicationId);assert.equal(basis.s3_document_id,latest.s3DocumentId)
    await assert.rejects(load(f,f.release,{expectedEstimateVersion:manualV.version_id}),{code:'estimate_name_conflict'})
    const loaded=await load(f,f.release,{estimateName:f.name,expectedEstimateVersion:manualV.version_id})
    assert.equal(loaded.version.previous_kept,true);assert.equal(loaded.version.previous_version_id,manualV.version_id)
    assert.equal((await one('select total_works from public.tender_counterparty_proposals where estimate_item_id=$1',[work.id])).total_works,'51.00')
    const vr=await one('select * from public.tender_estimate_versions where id=$1',[loaded.version.version_id])
    assert.equal(vr.source,'estimat_release');assert.equal(vr.release_id,initialRelease)
    const position=await rows(vr.id),release=await releaseRow(initialRelease)
    const expected=await one(`select rows,filters,content_token as "contentToken",hash_schema_version as "hashSchemaVersion",
      source_name as "sourceName",source_archived as "sourceArchived",source_deletion_marked as "sourceDeletionMarked"
      from osp_private.estimat_vor_bases where id=$1`,[release.basis_id])
    const snapshot=book.releaseSnapshotFromBasis(expected,{projectId:f.data.projectId,estimateId:f.data.estimateId,sourceVorId:f.data.vorId,sourceVorNo:f.data.vorNo})
    assert.equal(sha(JSON.stringify(snapshot)),release.snapshot_sha256)
    const works=position.filter(x=>x.code==='Р'),materials=position.filter(x=>x.code==='мат.')
    assert.deepEqual(works.map(x=>x.source_item_id),expected.rows.map(x=>x.itemId.toLowerCase()))
    assert.deepEqual(works.map(x=>Number(x.work_volume)),expected.rows.map(x=>x.quantity))
    assert.deepEqual(materials.map(x=>x.source_material_id),expected.rows.flatMap(x=>x.materials.map(m=>m.id.toLowerCase())))
    assert.deepEqual(materials.map(x=>Number(x.material_consumption)),expected.rows.flatMap(x=>x.materials.map(m=>m.quantity)))
    assert.ok(position.some(x=>x.is_section))
    assert.ok(works.every(x=>x.source_material_id===null&&x.material_consumption===null))
    assert.ok(materials.every(x=>x.work_volume===null&&x.source_item_id))
    const noOp=await load(f,f.release,{expectedEstimateVersion:vr.id})
    assert.equal(noOp.already,true);assert.equal(noOp.version.version_id,vr.id)
    await assert.rejects(load(f,f.release,{expectedEstimateVersion:manualV.version_id}),{code:'estimate_version_conflict'})
    await assert.rejects(load(f,f.release,{estimateName:'Чужое имя',expectedEstimateVersion:vr.id}),{code:'estimate_name_conflict'})
    await sql('update public.tender_estimate_items set work_volume=1 where id=$1',[works[0].id])
    const reloaded=await load(f,f.release,{expectedEstimateVersion:vr.id})
    assert.equal(reloaded.already,false)
    assert.equal(Number((await rows(reloaded.version.version_id)).find(x=>x.code==='Р').work_volume),expected.rows[0].quantity)
    assert.deepEqual((await capture(group))[0],basis)
    // Пустой архив — явная пустая версия, прежнее КП остаётся на своих строках.
    const currentWork=(await rows(reloaded.version.version_id)).find(x=>x.code==='Р')
    const cp2=await cp(f,f.name,reloaded.version.version_id,[{i:currentWork.id,m:0,w:3}])
    const empty=await newRelease(f,{...f.data,contentToken:TOKEN('d'),rows:[]})
    await assert.rejects(publish(f,empty),{code:'publication_incompatible',details:{publicationError:'empty'}})
    const emptyLoad=await load(f,empty,{expectedEstimateVersion:reloaded.version.version_id})
    assert.equal(emptyLoad.version.rows,0);assert.equal(emptyLoad.version.previous_kept,true)
    assert.equal((await one('select release_id from public.tender_estimate_versions where id=$1',[emptyLoad.version.version_id])).release_id,empty)
    assert.equal((await rows(emptyLoad.version.version_id)).length,0);assert.equal((await capture(cp2))[0].publication_id,latest.publicationId)
    assert.equal((await events(f)).length,3)
  })
  it('пустой маркер A не входит в ожидаемый состав КП: общее удаление B сохраняет прежнее КП A',async()=>{
    const a=await newLink({name:'Смета А'}),a1=await load(a),[aWork]=(await rows(a1.version.version_id)).filter(i=>i.code==='Р')
    const gA=await cp(a,'Смета А',a1.version.version_id,[{i:aWork.id,m:0,w:5}])
    await newRelease(a,{...a.data,contentToken:TOKEN('c'),rows:[]})
    const empty=await load(a,a.release,{expectedEstimateVersion:a1.version.version_id})
    assert.equal(empty.version.rows,0);assert.equal(empty.version.previous_kept,true)
    const b=await newLink({name:'Смета Б',existingTender:a.tender}),pB=await publish(b),b1=await load(b)
    const [bWork]=(await rows(b1.version.version_id)).filter(i=>i.code==='Р')
    const gB=await cp(b,'Смета Б',b1.version.version_id,[{i:bWork.id,m:0,w:7}])
    assert.equal((await capture(gB))[0].publication_id,pB.publicationId)
    // Общий путь staff p_clear=true/p_estimate_name=null: клиент передаёт
    // только версии фактических текущих строк, не пустой маркер A.
    await cp(b,null,b1.version.version_id,[],U.edit,true)
    const historical=await one('select proposal_group_id from public.tender_counterparty_proposals where estimate_item_id=$1',[aWork.id])
    assert.equal(historical.proposal_group_id,gA)
    assert.equal((await one('select count(*)::int n from public.tender_counterparty_proposals where estimate_item_id=$1',[bWork.id])).n,0)
    assert.equal((await capture(gB))[0].publication_id,pB.publicationId)
    await assert.rejects(cp(a,'Смета А',empty.version.version_id,[],U.edit,true),{code:'40001'})
    const again=await cp(b,'Смета Б',b1.version.version_id,[{i:bWork.id,m:0,w:8}])
    assert.equal((await capture(again))[0].publication_id,pB.publicationId)
    assert.equal((await one('select rows_count from public.tender_estimate_versions where id=$1',[empty.version.version_id])).rows_count,0)
  })
  it('права, текущий указатель, несовместимый архив, точная точность numeric; forged public RPC не загружает выпуск',async()=>{
    const x=await newLink(),n=heads
    await assert.rejects(publish(x,x.release,{},U.foreign),{code:'release_not_found'})
    await assert.rejects(publish(x,x.release,{},U.contractor),{code:'forbidden'})
    await assert.rejects(load(x,x.release,{},U.vors),{code:'actor_forbidden'})
    await assert.rejects(manual(x,'Чужая ВОР',null,U.foreign),{code:'42501'})
    await assert.rejects(as(U.edit,'select public.tender_estimate_replace($1,$2,$3,$4,$5,$6)',[x.tender,x.name,'[]',null,'estimat_release',x.release]),{code:'22023'})
    await assert.rejects(as(U.edit,'select public.tender_estimate_replace($1,$2,$3,$4)',[x.tender,x.name,JSON.stringify([{...manualRows[0],source_item_id:id(++serial)}]),null]),{code:'22023'})
    const manualV=await manual(x,'Ручная')
    const [w]=await rows(manualV.version_id)
    await assert.rejects(cp(x,'Ручная',manualV.version_id,[{i:w.id,m:0,w:1}],U.foreign),{code:'42501'})
    assert.equal(heads,n)
    assert.equal((await publish(x,x.release,{},U.vors)).already,false)
    const incompatible=await newLink();await newRelease(incompatible,{...incompatible.data,contentToken:TOKEN('c')},'too_many')
    const h=heads;await assert.rejects(publish(incompatible),{code:'publication_incompatible',details:{publicationError:'too_many'}});assert.equal(heads,h)
    const precise=await newLink(),data=structuredClone(precise.data);data.rows[0].quantity=1.23456;data.contentToken=TOKEN('c')
    await newRelease(precise,data)
    const before=await current(precise)
    await assert.rejects(load(precise),{code:'estimate_unsupported'})
    assert.deepEqual(await current(precise),before)
    const named=await newLink(),loaded=await load(named)
    await assert.rejects(sql("update osp_private.tender_vor_slots set estimate_name='Другое имя' where id=$1",[named.slot]),{code:'23514'})
    await assert.rejects(sql(`insert into osp_private.tender_vor_slots(id,tender_id,name,estimate_name,created_via,created_by)
      values($1,$2,'Другой слот',$3,'tender',$4)`,[id(++serial),named.tender,loaded.estimateName,U.edit]),{code:'23505'})
  })
  it('выпуск книги EstiMat «estimat-book-1»: публикация копирует байты EstiMat как есть, имя по слоту, повтор без копии; при publicationError — запрет',async()=>{
    const sample=bookSample('regular')
    const f=await newLink({name:'ВОР Э8 книга'}),r=await newBookRelease(f,sample.bytes),before=copies
    assert.equal((await releaseRow(r)).generator_version,'estimat-book-1')
    const pub=await publish(f,r)
    assert.equal(pub.already,false);assert.equal(copies,before+1)
    const d=(await docs(f)).find(x=>x.id===pub.s3DocumentId)
    assert.equal(d.doc_category,'vor_statement');assert.equal(d.version_group_id,f.slot);assert.equal(d.sha256,sha(sample.bytes))
    assert.equal(d.file_name,'ВОР Э8 книга — '+sha(f.slot).slice(0,8)+'.xlsx','имя: «ВОР <подпись слота> — <8 знаков>.xlsx»')
    assert.ok(files.get(d.s3_key).bytes.equals(sample.bytes),'в файл ВОР тендера попадает та же книга EstiMat')
    assert.equal(d.content_etag,files.get(d.s3_key).etag)
    assert.equal((await publish(f,r)).already,true);assert.equal(copies,before+1,'повтор без новой копии')
    // Запрет совместимости действует и для книги EstiMat: ни HEAD, ни копии.
    for(const publicationError of ['too_large','too_many','bid_position_limits']) {
      const g=await newLink(),bad=await newBookRelease(g,sample.bytes,publicationError),h=heads,c=copies
      await assert.rejects(publish(g,bad),{code:'publication_incompatible',details:{publicationError}})
      assert.equal(heads,h);assert.equal(copies,c)
    }
    const empty=await newLink({empty:true}),archived=await newBookRelease(empty,sample.bytes,'empty')
    await assert.rejects(publish(empty,archived),{code:'publication_incompatible',details:{publicationError:'empty'}})
  })
  it('ошибка HEAD, CAS обычного файла, SQL rollback и readOnly не меняют опубликованные версии/КП',async()=>{
    const x=await newLink({legacy:true}),old=await docs(x)
    onHead=()=>({size:1,sha256:'неверно',etag:ETAG})
    try{await assert.rejects(publish(x),{code:'storage_unavailable'})}finally{onHead=null}
    assert.deepEqual(await docs(x),old);assert.equal((await events(x)).length,0)
    onCopy=key=>{files.get(key).sha256='0'.repeat(64)}
    try{await assert.rejects(publish(x),{code:'storage_unavailable'})}finally{onCopy=null}
    assert.deepEqual(await docs(x),old);assert.equal((await events(x)).length,0)
    onCopy=()=>sql("update public.tenders set status='Приостановка тендера' where id=$1",[x.tender])
    try{await assert.rejects(publish(x),{code:'tender_not_active'})}finally{onCopy=null}
    assert.deepEqual(await docs(x),old)
    await sql("update public.tenders set status='Идет тендерная процедура' where id=$1",[x.tender])
    onCopy=()=>ordinary(x)
    try{await assert.rejects(publish(x),{code:'target_version_conflict'})}finally{onCopy=null}
    assert.equal((await docs(x)).length,2);assert.equal((await events(x)).length,0)
    const docs2=await docs(x)
    const brokenDb={...db,write:(w,fn,opts)=>db.write(w,tx=>fn({...tx,query:(s,args)=>{
      if(s.includes('insert into public.tender_audit_log'))throw Error('синтетическая ошибка')
      return tx.query(s,args)
    }}),opts)}
    await assert.rejects(publish(x,x.release,{},U.edit,makeStore({db:brokenDb})),{code:'publication_unavailable'})
    assert.deepEqual(await docs(x),docs2);assert.equal((await events(x)).length,0)
    const blockedDb={...db,write:(w,fn,opts)=>db.write(w,tx=>fn({...tx,query:async(s,args)=>{
      const result=await tx.query(s,args);if(s.includes('delete from osp_private.estimat_publication_objects'))readOnly=true;return result
    }}),opts)}
    try{await assert.rejects(publish(x,x.release,{},U.edit,makeStore({db:blockedDb})),{code:'integration_disabled'})}finally{readOnly=false}
    assert.deepEqual(await docs(x),docs2);assert.equal((await events(x)).length,0)
    assert.equal((await releaseRow(x.release)).published_at,null)
  })
  it('две публикации одной версии: одна обычная книга; отказ W на последнем awaited SQL откатывает и имя',async()=>{
    const x=await newLink(),expected=(await current(x)).version
    const both=deferred(),resume=deferred()
    let copying=0
    onCopy=async()=>{if(++copying===2)both.resolve();await resume.promise}
    const a=publish(x,x.release,{expectedTargetVersion:expected}),b=publish(x,x.release,{expectedTargetVersion:expected})
    try{await Promise.race([both.promise,a.then(()=>assert.fail('ранний COMMIT')),b.then(()=>assert.fail('ранний COMMIT'))])}
    finally{resume.resolve();onCopy=null}
    const results=await Promise.allSettled([a,b])
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    assert.equal(results.find(r=>r.status==='rejected').reason.code,'target_version_conflict')
    assert.equal((await events(x)).length,1);assert.equal((await docs(x)).length,1)
    const before=await current(x)
    const barrierDb={...db,write:(who,fn,opts)=>db.write(who,tx=>fn({...tx,query:async(q,args)=>{
      const value=await tx.query(q,args);if(q.includes('select osp_private.estimat_load_release('))readOnly=true;return value
    }}),opts)}
    try{await assert.rejects(load(x,x.release,{},U.edit,makeStore({db:barrierDb})),{code:'integration_disabled'})}
    finally{readOnly=false}
    assert.deepEqual(await current(x),before)
    assert.equal((await one('select count(*)::int n from public.tender_estimate_versions where tender_id=$1',[x.tender])).n,0)
  })
  it('КП во время Copy фиксирует старый файл, затем КП под общим замком фиксирует новый; обычная загрузка сериализована',async()=>{
    const x=await newLink(),older=await publish(x),v=await manual(x,'Ручная'),[w]=await rows(v.version_id)
    const next=await newRelease(x,{...x.data,contentToken:TOKEN('c')})
    const copied=deferred(),resume=deferred()
    onCopy=async()=>{copied.resolve();await resume.promise}
    const publishing=publish(x,next)
    let group
    try{await copied.promise;group=await cp(x,'Ручная',v.version_id,[{i:w.id,m:0,w:5}]);assert.equal((await capture(group))[0].publication_id,older.publicationId)}
    finally{resume.resolve();onCopy=null}
    const newer=await publishing
    assert.notEqual(newer.publicationId,older.publicationId)
    const r3=await newRelease(x,{...x.data,contentToken:TOKEN('d')})
    const inserted=deferred(),finish=deferred()
    const gated={...db,write:(w,fn,opts)=>db.write(w,tx=>fn({...tx,query:async(s,args)=>{
      const result=await tx.query(s,args)
      if(s.includes('insert into public.s3_documents')){inserted.resolve();await finish.promise}
      return result
    }}),opts)}
    const p3=publish(x,r3,{},U.edit,makeStore({db:gated}))
    let c3,m3,cpDone=false,manualDone=false
    try{
      await Promise.race([inserted.promise,p3.then(()=>assert.fail('нет INSERT обычного файла'))])
      c3=cp(x,'Ручная',v.version_id,[{i:w.id,m:0,w:7}]).then(value=>{cpDone=true;return value})
      await pause(35)
      m3=ordinary(x).then(value=>{manualDone=true;return value})
      await pause(35)
      assert.equal(cpDone,false);assert.equal(manualDone,false)
    }finally{finish.resolve()}
    const newest=await p3,g3=await c3;await m3
    assert.equal((await capture(g3))[0].publication_id,newest.publicationId)
    assert.equal((await capture(group))[0].publication_id,older.publicationId)
    assert.equal((await liveStore.readTender(who(U.edit),x.tender)).slots[0].currentPublication,null)
    await cp(x,'Ручная',v.version_id,[],U.edit,true)
    assert.equal((await capture(g3))[0].publication_id,newest.publicationId)
  })
  it('после переноса объекта текущая мета скрывает захваченную чужую связь; обычный документ остаётся',async()=>{
    const x=await newLink(),p=await publish(x)
    await sql('update public.tenders set object_id=$2 where id=$1',[x.tender,O.b])
    const hidden=await liveStore.readTender(who(U.foreign),x.tender)
    assert.equal(hidden.slots.length,0);assert.ok((await docs(x)).some(d=>d.id===p.s3DocumentId))
    const admin=await liveStore.readTender(who(U.admin),x.tender)
    assert.equal(admin.slots[0].currentPublication.publicationId,p.publicationId)
    // Новый видимый link в том же слоте не открывает old captured event.
    const newLinkId=id(++serial),data={...x.data,vorId:id(++serial),projectId:P.b}
    await db.write(null,async tx=>{
      assert.equal(await liveStore.writeContent(tx,data,{etag:ETAG,checkedAt:tick(),intervalSec:60}),true)
      await tx.query("update osp_private.estimat_vor_links set state='ended',end_reason='replaced',ended_at=clock_timestamp(),ended_by=$2 where id=$1",[x.link,U.foreign])
      await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,
        source_vor_no,source_name,linked_by,linked_via) values($1,$2,$3,$4,$5,$6,$7,1,'Новый проект',$8,'tender')`,
      [newLinkId,x.slot,x.tender,O.b,P.b,data.estimateId,data.vorId,U.foreign])
    })
    const visible=await liveStore.readTender(who(U.foreign),x.tender)
    assert.equal(visible.slots.length,1)
    assert.equal(visible.slots[0].currentPublication,null)
    assert.deepEqual(visible.slots[0].links.map(l=>l.linkId),[newLinkId])
  })
  it('удаление обычного документа оставляет историю события/КП; физический родитель удаляет свои факты',async()=>{
    const x=await newLink(),p=await publish(x),v=await manual(x,'Ручная'),[w]=await rows(v.version_id)
    const g=await cp(x,'Ручная',v.version_id,[{i:w.id,m:0,w:3}])
    await sql('delete from public.s3_documents where id=$1',[p.s3DocumentId])
    assert.equal((await events(x))[0].id,p.publicationId)
    assert.equal((await capture(g))[0].publication_id,p.publicationId)
    assert.equal((await liveStore.readTender(who(U.edit),x.tender)).slots[0].currentPublication,null)
    await sql('delete from public.tenders where id=$1',[x.tender])
    assert.equal((await events(x)).length,0);assert.equal((await capture(g)).length,0)
  })
  it('уборка поздних unconfirmed копий, никогда confirmed doc или private release',async()=>{
    const x=await newLink(),before=await current(x)
    onCopy=()=>{throw Error('ответ Copy потерян')}
    try{await assert.rejects(publish(x),{code:'storage_unavailable'})}finally{onCopy=null}
    assert.deepEqual(await current(x),before)
    const ledger=await one('select * from osp_private.estimat_publication_objects where tender_id=$1',[x.tender])
    const delayed=files.get(ledger.s3_key);assert.ok(delayed)
    const committed=await publish(x),doc=(await docs(x)).find(d=>d.id===committed.s3DocumentId),release=await releaseRow(x.release)
    // Даже ошибочно сохранившийся след подтверждённого документа не удалит его.
    await sql(`insert into osp_private.estimat_publication_objects(document_id,tender_id,slot_id,release_id,actor_id,safe_file_name,s3_key,
      lease_until,next_due_at,retain_until) values($1,$2,$3,$4,$5,$6,$7,now()-interval '2 hours',now()-interval '1 hour',now()+interval '7 days')`,
    [doc.id,x.tender,x.slot,x.release,U.edit,doc.s3_key.split(doc.id+'-')[1],doc.s3_key])
    tick(2*3600000);await store.cleanupPublicationObjects()
    assert.equal(files.has(ledger.s3_key),false);assert.ok(files.has(doc.s3_key));assert.ok(files.has(release.s3_key))
    await assert.rejects(sql(`insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category)
      values($1,'tender',$2,$3,'Запоздавший.xlsx','vor_statement')`,[ledger.document_id,x.tender,ledger.s3_key]),{code:'23514'})
    files.set(ledger.s3_key,delayed);tick(DAY+1000);await store.cleanupPublicationObjects()
    assert.equal(files.has(ledger.s3_key),false);assert.ok(files.has(doc.s3_key))
  })
  const supplyMapping=async x=>(await as(U.materials,'select osp_private.estimat_supply_mapping($1) as r',[x.tender]))[0].r.mappings
  const proofFor=x=>sql('select l.source_id,l.document_id,d.group_id from osp_private.estimat_supply_source_lineage l join osp_private.estimat_supply_doc_lineage d using(tender_id,document_id) where l.tender_id=$1 order by l.source_id',[x.tender])
  const supplySources=x=>sql('select * from public.tender_supply_sources where tender_id=$1 order by estimate_name',[x.tender])
  const supplyRates=x=>sql('select * from public.tender_vor_supply_rates where tender_id=$1 order by estimate_name',[x.tender])
  const materialsChild=x=>sql("insert into public.tenders(id,object_id,work_description,status,tender_type,parent_tender_id) values($1,$2,'Материалы','В работе','materials',$3)",[id(++serial),O.a,x.tender])
  const supplyPrice=(x,name)=>sql("insert into public.tender_vor_supply_rates(tender_id,estimate_name,material_name,supply_price) values($1,$2,'Материал',77)",[x.tender,name])
  const supplyJob=()=>createSupplyImport({db,bucket:'synth',log:{warn(){}},s3:{async send(command){
    const file=files.get(command.input.Key);if(!file)throw Object.assign(Error('нет объекта'),{name:'NotFound'})
    if(command.constructor.name==='HeadObjectCommand')return {ContentLength:file.bytes.length}
    return {Body:{transformToByteArray:async()=>file.bytes}}
  }}})
  it('реальная служба снабжения: W A с ценой → первая публикация → вторая версия, один прежний список и ставка',async()=>{
    const x=await newLink({name:'Смета A'});await materialsChild(x);await load(x)
    const job=supplyJob()
    await job.runOnce()
    const [a]=await supplySources(x)
    assert.equal(a.source,'vor_tab');assert.equal(a.estimate_name,x.name);assert.ok(a.positions_count>0)
    await supplyPrice(x,x.name);const prices=await supplyRates(x)
    const p1=await publish(x);await job.runOnce()
    const [p]=await supplySources(x)
    assert.equal(p.id,a.id);assert.equal(p.estimate_name,x.name);assert.equal(p.source,'vor_file');assert.equal(p.s3_document_id,p1.s3DocumentId)
    assert.equal((await supplySources(x)).length,1);assert.deepEqual(await supplyRates(x),prices)
    await newRelease(x,{...x.data,contentToken:TOKEN('c')})
    const p2=await publish(x);await job.runOnce()
    const [next]=await supplySources(x)
    assert.equal(next.id,a.id);assert.equal(next.s3_document_id,p2.s3DocumentId);assert.equal((await supplySources(x)).length,1)
    assert.deepEqual(await supplyRates(x),prices)
    await assert.rejects(sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,'Неверное имя','vor_file',$2)",[x.tender,p2.s3DocumentId]),{code:'23514'})
    assert.ok((await supplyMapping(x)).every(m=>m.boundSourceId===a.id))
    await sql('delete from public.s3_documents where id in ($1,$2)',[p1.s3DocumentId,p2.s3DocumentId])
    const [orphan]=await supplySources(x);assert.equal(orphan.id,a.id);assert.equal(orphan.s3_document_id,null)
    assert.deepEqual(await proofFor(x),[{source_id:a.id,document_id:p2.s3DocumentId,group_id:x.slot}])
    await job.runOnce()
    const p3=await publish(x);assert.deepEqual(await supplyMapping(x),[{documentId:p3.s3DocumentId,estimateName:x.name,boundSourceId:a.id}])
    await job.runOnce()
    const [again]=await supplySources(x)
    assert.equal(again.id,a.id);assert.equal(again.s3_document_id,p3.s3DocumentId)
    assert.equal((await supplySources(x)).length,1);assert.deepEqual(await supplyRates(x),prices)

  })
  it('обратная линия H с ценой сохраняется, W A гасится по доказательству; удалён файл — H без объёмов, A восстановлена',async()=>{
    const x=await newLink({name:'Смета обратная'});await materialsChild(x)
    // До закрепления W у слота обычный файл имеет прежнее независимое имя H.
    const v=await manual(x,x.name),w=(await rows(v.version_id))[0]
    await sql("update public.tender_estimate_items set code='мат.',material_consumption=5,work_volume=null where id=$1",[w.id])
    const job=supplyJob();await job.runOnce()
    const [a]=await supplySources(x);assert.equal(a.source,'vor_tab');await supplyPrice(x,x.name)
    const p=await publish(x);await job.runOnce()
    let sources=await supplySources(x)
    const h=sources.find(s=>s.source==='vor_file')
    assert.ok(h&&h.estimate_name!==x.name);await supplyPrice(x,h.estimate_name)
    const prices=await supplyRates(x)
    await load(x,x.release,{estimateName:x.name,expectedEstimateVersion:v.version_id})
    await job.runOnce()
    sources=await supplySources(x)
    const shadow=sources.find(s=>s.id===a.id)
    assert.equal(shadow.positions_count,0);assert.equal(shadow.source_version,'vor2-shadow:'+h.id+':'+p.s3DocumentId)
    assert.ok(sources.find(s=>s.id===h.id).positions_count>0)
    assert.deepEqual(await supplyRates(x),prices)
    // Следующий обычный файл той же группы сохраняет H и обновляет
    // точное доказательство на A, а не создаёт третий список.
    await newRelease(x,{...x.data,contentToken:TOKEN('c')})
    const p2=await publish(x);await job.runOnce()
    sources=await supplySources(x)
    assert.equal(sources.find(s=>s.id===h.id).s3_document_id,p2.s3DocumentId)
    assert.equal(sources.find(s=>s.id===a.id).source_version,'vor2-shadow:'+h.id+':'+p2.s3DocumentId)
    assert.equal(sources.length,2);assert.deepEqual(await supplyRates(x),prices)
    await sql('delete from public.s3_documents where id in ($1,$2)',[p.s3DocumentId,p2.s3DocumentId])
    assert.equal((await supplySources(x)).find(s=>s.id===h.id).s3_document_id,null)
    await job.runOnce()
    sources=await supplySources(x)
    assert.equal(sources.find(s=>s.id===h.id).positions_count,0)
    assert.ok(sources.find(s=>s.id===a.id).positions_count>0)
    assert.match(sources.find(s=>s.id===a.id).source_version,/^vor2:/)
    assert.deepEqual(await supplyRates(x),prices)
    const p3=await publish(x)
    assert.deepEqual(await supplyMapping(x),[{documentId:p3.s3DocumentId,estimateName:x.name,boundSourceId:h.id}])
    // Ошибка при очистке A откатывает и запись H (не две независимые
    // записи). Ловим реальный триггер и проверяем промежуточное состояние.
    const oldRows=await supplySources(x)
    fixture.sql(`create function public.test_fail_shadow() returns trigger language plpgsql as $$
      begin if new.id=${q(a.id)}::uuid and new.source_version like 'vor2-shadow:%' then
        raise exception 'синтетический конфликт A' using errcode='23514'; end if; return new; end $$;
      create trigger test_fail_shadow before update on public.tender_supply_sources for each row execute function public.test_fail_shadow();`)
    const restoreH=()=>sql(`update public.tender_supply_sources set s3_document_id=$2,source_version=$3,
      positions='[{"name":"Материал","unit":"м","volume":2}]'::jsonb where id=$1`,[h.id,p3.s3DocumentId,'file:'+p3.s3DocumentId+':fixture'])
    try {
      await assert.rejects(restoreH(),{code:'23514'})
      assert.deepEqual(await supplySources(x),oldRows)
    }finally{fixture.sql('drop trigger test_fail_shadow on public.tender_supply_sources; drop function public.test_fail_shadow();')}
    const aLocked=deferred(),aResume=deferred()
    const blocker=db.write(null,async tx=>{
      await tx.query('select id from public.tender_supply_sources where id=$1 for update',[a.id])
      aLocked.resolve();await aResume.promise
    })
    await aLocked.promise
    try{await assert.rejects(restoreH(),{code:'40001'});assert.deepEqual(await supplySources(x),oldRows)}
    finally{aResume.resolve();await blocker}
    // Реальный парсер уже разобрал P3, но до сохранения опубликована
    // P4. P3 всё ещё живая ordinary версия этой линии. Проверяем сразу
    // после COMMIT H (ещё нет следующего прохода/очистки A).
    const p3Doc=(await docs(x)).find(d=>d.id===p3.s3DocumentId)
    const parsedP3=await parseInChild(files.get(p3Doc.s3_key).bytes,null)
    assert.ok(!parsedP3.error&&parsedP3.positions.length>0)
    await newRelease(x,{...x.data,contentToken:TOKEN('d')})
    const p4=await publish(x)
    assert.notEqual(p4.s3DocumentId,p3.s3DocumentId)
    assert.ok((await supplyMapping(x)).every(m=>m.boundSourceId===h.id))
    await sql(`update public.tender_supply_sources set s3_document_id=$2,source_version=$3,positions=$4::jsonb where id=$1`,
      [h.id,p3.s3DocumentId,'file:'+p3.s3DocumentId+':parsed-before-P4',JSON.stringify(parsedP3.positions)])
    const atomic=await supplySources(x)
    assert.ok(atomic.find(s=>s.id===h.id).positions_count>0)
    assert.equal(atomic.find(s=>s.id===a.id).positions_count,0)
    assert.equal(atomic.reduce((n,s)=>n+s.positions_count,0),atomic.find(s=>s.id===h.id).positions_count)
    assert.equal(atomic.find(s=>s.id===a.id).source_version,'vor2-shadow:'+h.id+':'+p3.s3DocumentId)
    // Запоздалая запись W не должна восстановить второй объём, пока
    // следующая версия P4 ещё не разобрана.
    await assert.rejects(sql(`update public.tender_supply_sources set positions='[{"name":"Материал","unit":"м","volume":6}]' where id=$1`,[a.id]),{code:'40001'})
    await job.runOnce()
    sources=await supplySources(x)
    assert.equal(sources.find(s=>s.id===h.id).s3_document_id,p4.s3DocumentId)
    assert.equal(sources.find(s=>s.id===a.id).source_version,'vor2-shadow:'+h.id+':'+p4.s3DocumentId)
    assert.ok(sources.find(s=>s.id===h.id).positions_count>0)
    assert.equal(sources.find(s=>s.id===a.id).positions_count,0)
    assert.equal(sources.length,2);assert.deepEqual(await supplyRates(x),prices)

  })
  it('ручной список до materialization и первой публикации, удалённый singleton: доказательство переживает, rename переносит ставки, ссылки и историю',async()=>{
    const hName='Прежняя ручная линия',hId=id(++serial)
    const x=await newLink({name:'Закреплённая вручную',legacy:true,beforeSlot:async(tx,{tender,slot})=>{
      await tx.query(`insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category)
        values($1,'tender',$2,'manual/initial.xlsx','Прежняя.xlsx','vor')`,[slot,tender])
      await tx.query(`insert into public.tender_supply_sources(id,tender_id,estimate_name,source,s3_document_id,source_version,positions)
        values($1,$2,$3,'vor_file',$4,$5,'[{"name":"Материал","unit":"м","volume":2}]')`,[hId,tender,hName,slot,'file:'+slot+':old'])
      await tx.query('update public.s3_documents set version_group_id=id where id=$1',[slot])
    }})
    await supplyPrice(x,hName)
    const links=await sql("insert into public.tender_supply_links(tender_id,estimate_name,material_name,url) values($1,$2,'Материал','https://example.invalid/fake') returning id",[x.tender,hName])
    const history=await sql("insert into public.tender_supply_revisions(tender_id,estimate_name) values($1,$2) returning id",[x.tender,hName])
    const oldRate=(await supplyRates(x))[0]
    await sql('delete from public.s3_documents where id=$1',[x.slot])
    assert.deepEqual(await proofFor(x),[{source_id:hId,document_id:x.slot,group_id:x.slot}])
    await load(x);const p=await publish(x)
    assert.deepEqual(await supplyMapping(x),[{documentId:p.s3DocumentId,estimateName:x.name,boundSourceId:hId}])
    await materialsChild(x);await supplyJob().runOnce()
    assert.equal((await supplySources(x))[0].id,hId);assert.equal((await supplySources(x))[0].s3_document_id,p.s3DocumentId)
    // Прямое переименование обошло бы перенос цены/ссылки. RPC не
    // должен быть заменён таким UPDATE.
    await assert.rejects(as(U.edit,'update public.tender_supply_sources set estimate_name=$2 where id=$1',[hId,x.name]),{code:'23514'})
    await supplyPrice(x,x.name)
    await assert.rejects(as(U.edit,'select public.supply_estimate_rename($1,$2,$3)',[x.tender,hName,x.name]),{code:'23505'})
    assert.equal((await supplySources(x))[0].estimate_name,hName)
    await sql('delete from public.tender_vor_supply_rates where tender_id=$1 and estimate_name=$2',[x.tender,x.name])
    await assert.rejects(as(U.edit,'select public.supply_estimate_rename($1,$2,$3)',[x.tender,hName,'Посторонняя']),{code:'23514'})
    assert.deepEqual((await as(U.edit,'select public.supply_estimate_rename($1,$2,$3) as r',[x.tender,hName,x.name]))[0].r,{rates:1,sources:1,links:1})
    assert.equal((await supplySources(x))[0].id,hId);assert.equal((await supplySources(x))[0].estimate_name,x.name)
    assert.deepEqual((await supplyRates(x))[0],{...oldRate,estimate_name:x.name})
    assert.deepEqual(await sql('select id,estimate_name from public.tender_supply_links where tender_id=$1',[x.tender]),[{id:links[0].id,estimate_name:x.name}])
    assert.deepEqual(await sql('select id,estimate_name from public.tender_supply_revisions where tender_id=$1',[x.tender]),[{id:history[0].id,estimate_name:x.name}])
  })
  it('явное отделение/смена группы и отвязка не воскрешают прежний source id; каскад удаляет доказательство',async()=>{
    const x=await newLink({name:'Точная линия'});await load(x);const p=await publish(x)
    const [h]=await sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,$2,'vor_file',$3) returning id",[x.tender,x.name,p.s3DocumentId])
    assert.equal((await supplyMapping(x))[0].boundSourceId,h.id)
    const other=await ordinary(x,'vor_statement',id(++serial))
    await sql('update public.tender_supply_sources set s3_document_id=$2 where id=$1',[h.id,other])
    assert.equal((await supplyMapping(x))[0].boundSourceId,null)
    await sql('delete from public.s3_documents where id=$1',[other])
    assert.notEqual((await proofFor(x))[0].group_id,x.slot)
    await assert.rejects(sql('update public.tender_supply_sources set s3_document_id=$2 where id=$1',[h.id,p.s3DocumentId]),{code:'23514'})
    const h2=await sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,'Независимая','vor_file',null) returning id",[x.tender])
    // Явная отвязка существующего unrelated документа — не FK SET NULL.
    const d=await ordinary(x,'vor_statement',id(++serial))
    await sql('update public.tender_supply_sources set s3_document_id=$2 where id=$1',[h2[0].id,d])
    await sql('update public.tender_supply_sources set s3_document_id=null where id=$1',[h2[0].id])
    assert.ok(!(await proofFor(x)).some(r=>r.source_id===h2[0].id))
    // Перемещение самого документа обновляет фактическую группу.
    const x2=await newLink({name:'Отдельный legacy',legacy:true})
    const [old]=await sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,'Старый','vor_file',$2) returning id",[x2.tender,x2.slot])
    const group=id(++serial)
    await sql('update public.s3_documents set version_group_id=$2 where id=$1',[x2.slot,group])
    assert.deepEqual(await proofFor(x2),[{source_id:old.id,document_id:x2.slot,group_id:group}])
    await sql('delete from public.s3_documents where id=$1',[x2.slot])
    await load(x2);const fresh=await publish(x2)
    assert.deepEqual(await supplyMapping(x2),[{documentId:fresh.s3DocumentId,estimateName:x2.name,boundSourceId:null}])
    await sql('delete from public.tenders where id=$1',[x2.tender])
    assert.deepEqual(await proofFor(x2),[])
    assert.deepEqual(await sql('select * from osp_private.estimat_supply_doc_lineage where tender_id=$1',[x2.tender]),[])
  })
  it('две первые записи одной линии при появлении mapping: короткий конфликт и повтор не создают второй список',async()=>{
    const x=await newLink({legacy:true,name:'W новая'})
    const locked=deferred(),resume=deferred()
    const first=db.write(null,async tx=>{
      await tx.query("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,'H первая','vor_file',$2)",[x.tender,x.slot])
      locked.resolve();await resume.promise
    })
    await locked.promise
    try {
      await load(x)
      await assert.rejects(sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,$2,'vor_file',$3)",[x.tender,x.name,x.slot]),{code:'40001'})
    }finally{resume.resolve();await first}
    const [h]=await supplySources(x)
    assert.deepEqual(await supplyMapping(x),[{documentId:x.slot,estimateName:x.name,boundSourceId:h.id}])
    await assert.rejects(sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,$2,'vor_file',$3)",[x.tender,x.name,x.slot]),{code:'23514'})
    assert.equal((await supplySources(x)).length,1)
    const y=await newLink({legacy:true,name:'Неоднозначная'})
    await sql("insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id) values($1,'H1','vor_file',$2),($1,'H2','vor_file',$2)",[y.tender,y.slot])
    await load(y)
    await assert.rejects(supplyMapping(y),{code:'EM409'})
    assert.equal((await sql('select binding_conflict from osp_private.estimat_supply_file_mapping where tender_id=$1',[y.tender]))[0].binding_conflict,true)
  })
  it('первые A и H в двух транзакциях: одна линия не получает два объёма в обоих порядках',async()=>{
    const make=async name=>{
      const x=await newLink({legacy:true,name}),hName='Ранее связанный файл '+name
      // Ручная ordinary связь существовала до закрепления W; список
      // файла пока без разбора, списка A ещё нет вовсе.
      const [h]=await sql(`insert into public.tender_supply_sources(tender_id,estimate_name,source,s3_document_id)
        values($1,$2,'vor_file',$3) returning id`,[x.tender,hName,x.slot])
      await load(x)
      await supplyPrice(x,x.name);await supplyPrice(x,hName)
      assert.deepEqual(await supplyMapping(x),[{documentId:x.slot,estimateName:x.name,boundSourceId:h.id}])
      const insertA=(tx)=>tx.query(`insert into public.tender_supply_sources(tender_id,estimate_name,source,positions)
        values($1,$2,'vor_tab','[{"name":"Материал","unit":"м","volume":5}]')`,[x.tender,x.name])
      const saveH=(tx)=>tx.query(`update public.tender_supply_sources set s3_document_id=$2,source_version=$3,
        positions='[{"name":"Материал","unit":"м","volume":8}]'::jsonb where id=$1`,[h.id,x.slot,'file:'+x.slot+':parsed'])
      const prices=await supplyRates(x)
      return {x,h,insertA,saveH,prices}
    }
    const a=await make('Первой вставляется A')
    const aPending=deferred(),aResume=deferred()
    const firstA=db.write(null,async tx=>{await a.insertA(tx);aPending.resolve();await aResume.promise})
    await aPending.promise
    try{
      await assert.rejects(db.write(null,a.saveH),{code:'40001'})
      assert.equal((await supplySources(a.x)).find(s=>s.id===a.h.id).positions_count,0)
    }finally{aResume.resolve();await firstA}
    await db.write(null,a.saveH)
    const rowsA=await supplySources(a.x)
    assert.equal(rowsA.length,2);assert.equal(rowsA.find(s=>s.estimate_name===a.x.name).positions_count,0)
    assert.equal(rowsA.find(s=>s.id===a.h.id).positions_count,1)
    assert.equal(rowsA.reduce((n,s)=>n+s.positions_count,0),1)
    assert.deepEqual(await supplyRates(a.x),a.prices)

    const b=await make('Первым сохраняется H')
    const hPending=deferred(),hResume=deferred()
    const firstH=db.write(null,async tx=>{await b.saveH(tx);hPending.resolve();await hResume.promise})
    await hPending.promise
    try{await assert.rejects(db.write(null,b.insertA),{code:'40001'})}
    finally{hResume.resolve();await firstH}
    await assert.rejects(db.write(null,b.insertA),{code:'40001'})
    const rowsB=await supplySources(b.x)
    assert.equal(rowsB.length,1);assert.equal(rowsB[0].id,b.h.id);assert.equal(rowsB[0].positions_count,1)
    assert.deepEqual(await supplyRates(b.x),b.prices)
  })
  it('откат оставляет историю, обычные документы, W/КП и guard; повтор восстанавливает метаданные',async()=>{
    const oldEvents=await events(f),oldDocs=await docs(f),oldKp=await sql('select * from osp_private.estimat_kp_basis where tender_id=$1',[f.tender])
    const oldProof=await sql('select * from osp_private.estimat_supply_source_lineage order by source_id')
    fixture.sql(read(rollback));assert.match(fixture.sql(read(check)),/FAIL/)
    // Полезные охранные правила/сопоставление нужны и после отката UI.
    assert.deepEqual((await as(U.contractor,'select id from public.tender_estimate_items where tender_id=$1',[contractorFixture.tender])).map(r=>r.id),[contractorManual])
    assert.deepEqual((await as(U.materials,'select osp_private.estimat_supply_mapping($1) as r',[retainedMapping.x.tender]))[0].r,retainedMapping.expected)
    assert.deepEqual(await sql('select * from osp_private.estimat_supply_source_lineage order by source_id'),oldProof)
    assert.deepEqual(await events(f),oldEvents);assert.deepEqual(await docs(f),oldDocs)
    assert.deepEqual(await sql('select * from osp_private.estimat_kp_basis where tender_id=$1',[f.tender]),oldKp)
    await assert.rejects(manual(f,'Чужая',null,U.foreign),{code:'42501'})
    fixture.applyFile(ya(MIG));assert.doesNotMatch(fixture.sql(read(check)),/FAIL/)
    assert.deepEqual(await events(f),oldEvents)
  })
  it('Э8b: реальные HTTP publish/load/mapping, неизменяемый выпуск, старый КП, scope и срок',async()=>{
    // Только синтетическое хранилище. Даже отключённый (неподтверждённый)
    // внешний ключ не нужен для готовой книги или её неизменяемого базиса.
    fixture.applyFile(ya('20270322_estimat_price_access'))
    const rt=createEstimatRuntime({db,config:{live:true},deps:{now:()=>time,estimatClient:{fetch:()=>assert.fail('Э8 не читает EstiMat')}}})
    rt.store=liveStore;rt.publication=makeStore({abortSignal:rt.abortSignal,isReadOnly:()=>readOnly||!rt.config.live||!rt.capability.publicationSchemaReady()})
    let storageReady=true;rt.publicationStorageReady=()=>storageReady
    const app=Fastify({logger:false}),staff={role:'edit',is_approved:true,is_blocked:false,counterparty_id:null}
    const setupAccess=(server)=>installAccess(server,{authenticate:async(req,reply)=>{
      const uid=req.headers.authorization?.slice(7)
      if(!Object.values(U).includes(uid)){reply.code(401).send({error:'Нет входа'});return null}
      return{user:{id:uid},who:who(uid)}
    },userStatus:{get:async uid=>uid===U.contractor?{...staff,role:'contractor',counterparty_id:CP}:{...staff,role:uid===U.vors?'vors':'edit'}},openRoutes:[],
    limiters:{estimatRelease:createRateLimit({max:100,windowMs:60_000}),estimatRefresh:createRateLimit({max:30,windowMs:60_000})}})
    setupAccess(app)
    registerEstimatPublication(app,{estimat:rt,db,isReadOnly:()=>readOnly})
    registerEstimatLive(app,{estimat:rt,isReadOnly:()=>readOnly,now:()=>time})
    const req=(method,url,payload,user=U.edit,server=app)=>server.inject({method,url,headers:{authorization:'Bearer '+user},...(payload===undefined?{}:{payload})})
    const pubUrl=x=>'/api/estimat/releases/'+x.release+'/publish',loadUrl=x=>'/api/estimat/releases/'+x.release+'/load-estimate',mappingUrl=x=>'/api/estimat/tenders/'+x.tender+'/supply-mapping'
    const expected=async x=>({expectedTargetVersion:(await current(x)).version}),wBody=async(x,more={})=>({...await expected(x),expectedEstimateVersion:null,...more})
    try{
      await app.ready();await rt.capability.refresh({external:false})
      assert.equal(rt.capability.active(),false);assert.equal(rt.capability.publicationSchemaReady(),true);assert.equal(rt.capability.mappingSchemaReady(),true)
      const x=await newLink({legacy:true,name:'Смета через HTTP'}),before=copies,headBefore=heads
      const summaryFor=async user=>{
        const r=await req('GET','/api/estimat/tenders/'+x.tender+'/live',undefined,user);assert.equal(r.statusCode,200,r.body);return r.json()
      }
      // Тот же scoped SQL снимок, но локальные действия не зависят от
      // неработающего ключа и свежести. W только tenders edit.
      const vorsMeta=await summaryFor(U.vors)
      assert.equal(vorsMeta.enabled,false);assert.equal(vorsMeta.canEdit,false);assert.equal(vorsMeta.publicationReady,true);assert.equal(vorsMeta.publicationEnabled,true)
      assert.equal(vorsMeta.canPublish,true);assert.equal(vorsMeta.canLoad,false)
      const editMeta=await summaryFor(U.edit);assert.equal(editMeta.canPublish,true);assert.equal(editMeta.canLoad,true)
      const viewMeta=await summaryFor(U.view);assert.equal(viewMeta.canPublish,false);assert.equal(viewMeta.canLoad,false)
      const detailRights=await req('GET','/api/estimat/links/'+x.link+'/live',undefined,U.edit)
      assert.equal(detailRights.statusCode,200,detailRights.body);assert.equal(detailRights.json().publicationEnabled,true);assert.equal(detailRights.json().tender.canPublish,true);assert.equal(detailRights.json().tender.canLoad,true)
      assert.equal((await req('GET','/api/estimat/tenders/'+x.tender+'/live',undefined,U.foreign)).statusCode,404)
      await sql("update public.tenders set status='Приостановка тендера' where id=$1",[x.tender])
      try{const paused=await summaryFor(U.edit);assert.equal(paused.canPublish,false);assert.equal(paused.canLoad,false)}
      finally{await sql("update public.tenders set status='Идет тендерная процедура' where id=$1",[x.tender])}
      // Раздельные права: vors edit может публиковать, но не загружать W.
      const p=await req('POST',pubUrl(x),await expected(x),U.vors);assert.equal(p.statusCode,200,p.body)
      const first=p.json();assert.equal(first.already,false);assert.equal(copies,before+1);assert.equal(heads,headBefore+2)
      const same=await req('POST',pubUrl(x),await expected(x),U.vors);assert.equal(same.statusCode,200,same.body);assert.equal(same.json().already,true);assert.equal(copies,before+1)
      const denied=await req('POST',loadUrl(x),await wBody(x),U.vors);assert.equal(denied.statusCode,403,denied.body)
      assert.equal((await req('POST',pubUrl(x),await expected(x),U.foreign)).statusCode,404)
      assert.equal((await req('POST',pubUrl(x),await expected(x),U.contractor)).statusCode,403)
      assert.deepEqual((await req('GET',mappingUrl(x),undefined,U.view)).json(),{mappings:[]})
      // Независимый прежний ручной W и КП сохраняются после загрузки.
      const manualV=await manual(x,x.name),[work]=await rows(manualV.version_id),group=await cp(x,x.name,manualV.version_id,[{i:work.id,m:0,w:11}])
      const oldCapture=await capture(group);assert.equal(oldCapture[0].publication_id,first.publicationId)
      storageReady=false
      const noS3=await summaryFor(U.edit);assert.equal(noS3.publicationStorageReady,false);assert.equal(noS3.canPublish,false);assert.equal(noS3.canLoad,true)
      const loaded=await req('POST',loadUrl(x),await wBody(x,{estimateName:x.name,expectedEstimateVersion:manualV.version_id}));assert.equal(loaded.statusCode,200,loaded.body)
      const w=loaded.json();assert.equal(w.version.previous_kept,true);assert.equal(w.version.previous_version_id,manualV.version_id)
      assert.equal((await one('select total_works from public.tender_counterparty_proposals where estimate_item_id=$1',[work.id])).total_works,'33.00')
      const works=(await rows(w.version.version_id)).filter(i=>i.code==='Р')
      assert.deepEqual(works.map(i=>i.source_item_id),x.data.rows.map(i=>i.id.toLowerCase()))
      assert.deepEqual(works.map(i=>Number(i.work_volume)),x.data.rows.map(i=>i.quantity))
      assert.equal(copies,before+1);assert.equal(heads,headBefore+2,'load без S3')
      let mapping=(await req('GET',mappingUrl(x),undefined,U.view)).json()
      assert.ok(mapping.mappings.some(m=>m.documentId===first.s3DocumentId&&m.estimateName===x.name))
      assert.ok(mapping.mappings.some(m=>m.documentId===x.slot&&m.estimateName===x.name),'предыдущая обычная версия тоже имеет точное имя')
      assert.ok(mapping.mappings.every(m=>m.boundSourceId===null),'без обычной строки снабжения нет захваченного id')
      await materialsChild(x);await supplyJob().runOnce()
      const [source]=await supplySources(x);assert.ok(source);assert.equal(source.estimate_name,x.name)
      mapping=(await req('GET',mappingUrl(x),undefined,U.view)).json()
      assert.ok(mapping.mappings.some(m=>m.documentId===first.s3DocumentId&&m.boundSourceId===source.id))
      assert.ok(mapping.mappings.every(m=>m.boundSourceId===source.id))
      // Известное false при общем epoch не доказывает отсутствия helper.
      rt.capability.mappingSchemaFailed();assert.equal(rt.capability.mappingSchemaReady(),false)
      assert.deepEqual((await req('GET',mappingUrl(x),undefined,U.materials)).json(),mapping,'отдельное право снабжения')
      assert.equal(rt.capability.mappingSchemaReady(),false,'mapping не зависит от общего capability refresh')
      assert.equal((await req('GET',mappingUrl(x),undefined,U.foreign)).statusCode,404)
      assert.equal((await req('GET',mappingUrl(x),undefined,U.vors)).statusCode,403)
      assert.equal((await req('GET',mappingUrl(x),undefined,U.contractor)).statusCode,403)
      rt.config.live=false;readOnly=true
      const offMeta=await summaryFor(U.edit);assert.equal(offMeta.publicationReady,true);assert.equal(offMeta.publicationEnabled,false);assert.equal(offMeta.canPublish,false);assert.equal(offMeta.canLoad,false)
      assert.deepEqual((await req('GET',mappingUrl(x),undefined,U.view)).json(),mapping)
      assert.equal((await req('POST',loadUrl(x),await wBody(x))).statusCode,503)
      readOnly=false;rt.config.live=true;storageReady=true
      // Обычная ручная новая версия не уничтожает готовый выпуск; та же
      // неизменяемая книга публикуется новым документом и новым событием.
      await ordinary(x)
      const next=await req('POST',pubUrl(x),await expected(x));assert.equal(next.statusCode,200,next.body)
      const republished=next.json();assert.equal(republished.releaseId,first.releaseId);assert.notEqual(republished.s3DocumentId,first.s3DocumentId);assert.notEqual(republished.publicationId,first.publicationId)
      assert.equal((await releaseRow(x.release)).s3_document_id,first.s3DocumentId);assert.equal((await events(x)).length,2)
      assert.deepEqual(await capture(group),oldCapture)
      const afterRepublish=(await req('GET',mappingUrl(x),undefined,U.view)).json()
      assert.ok(afterRepublish.mappings.some(m=>m.documentId===republished.s3DocumentId&&m.boundSourceId===source.id))
      const summary=await req('GET','/api/estimat/tenders/'+x.tender+'/live',undefined,U.view);assert.equal(summary.statusCode,200,summary.body)
      const b=summary.json();assert.equal(b.publicationReady,true);assert.equal(b.slots[0].currentPublication.publicationId,republished.publicationId)
      assert.equal(b.slots[0].links[0].releases[0].publications.length,2);assert.equal(b.slots[0].links[0].releases[0].s3DocumentId,first.s3DocumentId)
      const detail=await req('GET','/api/estimat/links/'+x.link+'/live',undefined,U.view);assert.equal(detail.statusCode,200,detail.body);assert.deepEqual(detail.json().slot.currentPublication,b.slots[0].currentPublication)
      assert.doesNotMatch(summary.body,/priceToken|unitPrice|s3Key|snapshotSha256/);assert.doesNotMatch(detail.body,/priceToken|unitPrice|s3Key|snapshotSha256/)
      const empty=await newLink({empty:true,name:'Пустой архив'}),h=heads
      const emptyPub=await req('POST',pubUrl(empty),await expected(empty));assert.equal(emptyPub.statusCode,409,emptyPub.body);assert.deepEqual(emptyPub.json().details,{publicationError:'empty'});assert.equal(heads,h)
      const emptyLoad=await req('POST',loadUrl(empty),await wBody(empty));assert.equal(emptyLoad.statusCode,200,emptyLoad.body);assert.equal(emptyLoad.json().version.rows,0)
      const race=await newLink(),raceBefore=await docs(race)
      onCopy=()=>sql('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1',[race.slot])
      try{const stale=await req('POST',pubUrl(race),await expected(race));assert.equal(stale.statusCode,409,stale.body);assert.equal(stale.json().code,'target_version_conflict')}
      finally{onCopy=null}
      assert.deepEqual(await docs(race),raceBefore);assert.equal((await events(race)).length,0)
      onCopy=()=>{readOnly=true}
      try{assert.equal((await req('POST',pubUrl(race),await expected(race))).statusCode,503)}finally{onCopy=null;readOnly=false}
      assert.deepEqual(await docs(race),raceBefore)
      // Короткий срок SQL lock и COPY: не создаём поздний документ/версию.
      const short=Fastify({logger:false});setupAccess(short)
      registerEstimatPublication(short,{estimat:rt,db,isReadOnly:()=>readOnly,operationMs:250})
      await short.ready()
      const locked=deferred(),unlock=deferred(),owner=db.write(null,async tx=>{
        await tx.query("select pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:'||$1::uuid::text,0))",[race.tender]);locked.resolve();await unlock.promise
      })
      try{await locked.promise;const begin=performance.now(),r=await req('POST',loadUrl(race),await wBody(race),U.edit,short)
        assert.equal(r.statusCode,503,r.body);assert.ok(performance.now()-begin<1200)}finally{unlock.resolve();await owner}
      assert.equal((await one('select count(*)::int n from public.tender_estimate_versions where tender_id=$1',[race.tender])).n,0)
      const copied=deferred(),finish=deferred();onCopy=async()=>{copied.resolve();await finish.promise}
      const pending=req('POST',pubUrl(race),await expected(race),U.edit,short)
      try{await Promise.race([copied.promise,pending.then(r=>assert.fail('нет COPY: '+r.statusCode))]);const late=await pending;assert.equal(late.statusCode,503,late.body)}
      finally{finish.resolve();onCopy=null;await pending.catch(()=>{});await short.close()}
      assert.deepEqual(await docs(race),raceBefore);assert.equal((await events(race)).length,0)
      // Неопределённый ACK после реального COMMIT: потерянный HTTP ответ,
      // а перечитывание слота видит ровно одно подтверждённое событие.
      const uncertain=await newLink(),lostApp=Fastify({logger:false});setupAccess(lostApp)
      const wrapped={...db,write:async(who,fn,opts)=>{const result=await db.write(who,fn,opts);if(opts?.reportCommitUncertain)throw Object.assign(new Error('Синтетический потерянный ACK'),{code:'OSP_DB_COMMIT_UNCERTAIN'});return result}}
      registerEstimatPublication(lostApp,{estimat:{...rt,publication:makeStore({db:wrapped,abortSignal:rt.abortSignal})},db,isReadOnly:()=>readOnly})
      await lostApp.listen({host:'127.0.0.1',port:0})
      try{await assert.rejects(fetch('http://127.0.0.1:'+lostApp.server.address().port+pubUrl(uncertain),{method:'POST',headers:{authorization:'Bearer '+U.edit,'content-type':'application/json'},body:JSON.stringify(await expected(uncertain))}))}
      finally{await lostApp.close()}
      assert.equal((await events(uncertain)).length,1);assert.equal((await docs(uncertain)).length,1)
      // Обратная миграция намеренно сохраняет mapping обычных файлов.
      fixture.sql(read(rollback));await rt.capability.refresh({external:false})
      assert.equal(rt.capability.publicationSchemaReady(),false);assert.equal(rt.capability.mappingSchemaReady(),true)
      const rollbackMeta=await summaryFor(U.edit);assert.equal(rollbackMeta.publicationReady,false);assert.equal(rollbackMeta.publicationEnabled,false);assert.equal(rollbackMeta.canPublish,false);assert.equal(rollbackMeta.canLoad,false)
      assert.equal(Object.hasOwn(rollbackMeta.slots[0],'currentPublication'),false)
      const afterRollback=await req('GET',mappingUrl(x),undefined,U.view);assert.equal(afterRollback.statusCode,200,afterRollback.body);assert.ok(afterRollback.json().mappings.some(m=>m.documentId===republished.s3DocumentId))
      assert.equal((await req('POST',pubUrl(x),await expected(x))).statusCode,503)
      fixture.sql('drop function osp_private.estimat_supply_mapping(uuid)')
      const missing=await req('GET',mappingUrl(x),undefined,U.view);assert.equal(missing.statusCode,503);assert.deepEqual(missing.json(),{error:'mapping_schema_missing'})
      fixture.applyFile(ya(MIG));assert.doesNotMatch(fixture.sql(read(check)),/FAIL/)
    }finally{readOnly=false;onCopy=null;await rt.stop();await app.close()}
  })

})
