export function createApi(base='http://localhost:3000/api', fetcher=globalThis.fetch) {
 return async function request(path,body) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),path.includes('/orchestrator/fix')||path.includes('/forecast/ask-qwen')?200000:/\/investigate(?:[?]|$)/.test(path)||path.includes('/forecast/fix')?105000:15000);
  try {
   const response=await fetcher(base+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:controller.signal});
   const data=await response.json();
   if(!response.ok)throw Object.assign(new Error(data.error||`Request failed (${response.status})`),{status:response.status});
   return data;
  } catch(error) {
   if(error.name==='AbortError')throw new Error('Backend request timed out. Refresh to check whether the action was saved before retrying.');
   if(error instanceof TypeError)throw new Error('Cannot reach the backend. Start it with npm start in the backend folder.');
   throw error;
  } finally {clearTimeout(timer)}
 };
}
export function adaptCase(raw) {
 const ledger={...raw.ledger,ledger_id:raw.ledger.id,account_token:raw.ledger.account_id,business_date:raw.ledger.transaction_date};
 return {id:raw.case_id,l:ledger,type:raw.type,status:raw.status,raw,
  settlements:(raw.related_settlements||[]).map(s=>({...s,settlement_id:s.id,account_token:s.account_id,business_date:s.transaction_date,format_version:String(s.format_version)})),
  events:(raw.audit_events||[]).map(e=>({time:e.event_time,text:e.details,actor:e.actor,type:e.event_type}))};
}
export async function loadDeskWorkspace(api,prepare=false) {
 const state=await (prepare?api('/orchestrator/prepare',{}):api('/orchestrator/workspace'));
 return {...state,cases:state.cases.map(adaptCase)};
}

// Kept for legacy component clients. The desk uses the single snapshot endpoint.
export async function loadWorkspace(api) {
 const [list,metrics]=await Promise.all([api('/cases'),api('/metrics')]);
 const details=new Array(list.cases.length);let cursor=0;
 // Bound concurrency; a future aggregate endpoint can remove the detail fan-out.
 await Promise.all(Array.from({length:Math.min(6,list.cases.length)},async()=>{
  while(cursor<list.cases.length){const i=cursor++;details[i]=adaptCase(await api('/cases/'+encodeURIComponent(list.cases[i].case_id)));}
 }));
 return {cases:details,metrics};
}
