// Снимок фактического ответа Fastify inject. Значения ключей/сессий не попадают в JSON.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
export const SAMPLE_DIR=fileURLToPath(new URL('../../../integration/osp-tender/tender-samples/',import.meta.url))
export function captureTenderSample(file, about, request, reply) {
  if(process.env.UPDATE_ESTIMAT_TENDER_SAMPLES!=='1')return
  const h=request.headers||{},headers={}
  if(h.authorization!==undefined)headers.Authorization='Bearer <синтетический ключ>'
  if(h['x-api-key']!==undefined)headers['X-API-Key']='<синтетический ключ>'
  for(const [key,label] of [['x-actor-kc-sub','X-Actor-Kc-Sub'],['x-correlation-id','X-Correlation-Id'],['idempotency-key','Idempotency-Key']]){
    if(h[key]!==undefined)headers[label]=h[key]
  }
  const responseHeaders={'X-Correlation-Id':reply.headers['x-correlation-id']}
  if(reply.headers['retry-after'])responseHeaders['Retry-After']=reply.headers['retry-after']
  const sample={about,request:{method:request.method,url:request.url,headers,...(request.payload===undefined?{}:{body:request.payload})},
    response:{status:reply.statusCode,headers:responseHeaders,body:reply.json()}}
  fs.mkdirSync(SAMPLE_DIR,{recursive:true})
  fs.writeFileSync(path.join(SAMPLE_DIR,file+'.json'),JSON.stringify(sample,null,2)+'\n')
}
