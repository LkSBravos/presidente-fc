// Presidente FC — Cloudflare Worker (Pix do Mercado Pago + modo online)
// O jogo mora no GitHub Pages; este worker cria e confere pagamentos Pix e guarda as salas do modo online (banco D1 'DB').
// Variáveis do Worker: MP_ACCESS_TOKEN (segredo, obrigatório) e PAYER_EMAIL (opcional).
const SITE='https://lksbravos.github.io/presidente-fc/';
const APK='https://github.com/LkSBravos/presidente-fc/releases/latest/download/PresidenteFC.apk';
const PACKS={p1:{amount:2.99,name:'Aporte pequeno'},p2:{amount:5.99,name:'Aporte médio'},p3:{amount:9.99,name:'Aporte grande'}};
const CORS={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'content-type','access-control-expose-headers':'x-ver'};
/* ===== modo online (salas entre amigos) — banco D1 ligado ao worker com o nome DB ===== */
const CH=1500000, DAY=86400000, MAXP=4, LOCKMS=180000;
let ready=false;
async function initDB(env){ if(ready) return; await env.DB.batch([
  env.DB.prepare('CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY,name TEXT,host TEXT,status TEXT,seed INTEGER,pace TEXT,ver INTEGER,round INTEGER,deadline INTEGER,lock_by TEXT,lock_at INTEGER,created INTEGER,updated INTEGER)'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS players(code TEXT,pid TEXT,name TEXT,club TEXT,token TEXT,ready INTEGER DEFAULT 0,seen INTEGER,PRIMARY KEY(code,pid))'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS chunks(code TEXT,ver INTEGER,idx INTEGER,data BLOB,PRIMARY KEY(code,ver,idx))'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS orders(code TEXT,ver INTEGER,pid TEXT,seq INTEGER,t INTEGER,data TEXT,PRIMARY KEY(code,ver,pid,seq))')]); ready=true; }
const rnd=(n,abc)=>{ const a=new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a,x=>abc[x%abc.length]).join(''); };
const CODEABC='ABCDEFGHJKLMNPQRSTUVWXYZ23456789', TOKABC='abcdefghijklmnopqrstuvwxyz0123456789';
const clean=(s,n)=>String(s||'').replace(/[<>]/g,'').trim().slice(0,n);
async function roomOf(env,code){ return await env.DB.prepare('SELECT * FROM rooms WHERE code=?').bind(code).first(); }
async function auth(env,code,pid,token){ const pl=await env.DB.prepare('SELECT * FROM players WHERE code=? AND pid=?').bind(code,pid).first(); return pl&&pl.token===token?pl:null; }
async function state(env,code){ const r=await roomOf(env,code); if(!r) return null; const ps=(await env.DB.prepare('SELECT pid,name,club,ready,seen FROM players WHERE code=? ORDER BY pid').bind(code).all()).results;
  return {room:{code:r.code,name:r.name,host:r.host,status:r.status,seed:r.seed,pace:r.pace,ver:r.ver,round:r.round,deadline:r.deadline,lock:r.lock_by&&Date.now()-r.lock_at<LOCKMS?r.lock_by:null,now:Date.now()},players:ps}; }
async function putWorld(env,code,ver,buf){ const u=new Uint8Array(buf); const st=[]; for(let i=0,k=0;i<u.length;i+=CH,k++) st.push(env.DB.prepare('INSERT OR REPLACE INTO chunks(code,ver,idx,data) VALUES(?,?,?,?)').bind(code,ver,k,u.slice(i,i+CH)));
  for(let i=0;i<st.length;i+=8) await env.DB.batch(st.slice(i,i+8)); }
async function online(req,env,url,act){
  await initDB(env); const q=url.searchParams; const now=Date.now();
  const body=(req.method==='POST' && (req.headers.get('content-type')||'').includes('json'))? await req.json().catch(()=>({})) : {};
  const P=k=>body[k]!=null?body[k]:q.get(k);
  if(act==='create'){ const name=clean(P('name'),20)||'Presidente'; let code; for(let i=0;i<5;i++){ code=rnd(6,CODEABC); if(!await roomOf(env,code)) break; }
    const pid='p1', token=rnd(24,TOKABC), pace=P('pace')==='semana'?'semana':'jogo';
    await env.DB.batch([env.DB.prepare('INSERT INTO rooms(code,name,host,status,seed,pace,ver,round,deadline,created,updated) VALUES(?,?,?,?,?,?,0,0,0,?,?)').bind(code,clean(P('room'),30)||('Sala de '+name),pid,'lobby',2027+Math.floor(Math.random()*1000),pace,now,now),
      env.DB.prepare('INSERT INTO players(code,pid,name,token,seen) VALUES(?,?,?,?,?)').bind(code,pid,name,token,now)]);
    return J({code,pid,token}); }
  const code=clean(P('code'),8).toUpperCase(); const r=await roomOf(env,code); if(!r) return J({error:'Sala não encontrada. Confira o código.'},404);
  if(act==='join'){ if(r.status!=='lobby') return J({error:'Essa sala já começou.'},409); const n=(await env.DB.prepare('SELECT COUNT(*) AS n FROM players WHERE code=?').bind(code).first()).n;
    if(n>=MAXP) return J({error:'A sala está cheia (4 presidentes).'},409); const taken=new Set((await env.DB.prepare('SELECT pid FROM players WHERE code=?').bind(code).all()).results.map(x=>x.pid)); let pid='p2'; for(let i=2;i<=MAXP;i++){ if(!taken.has('p'+i)){ pid='p'+i; break; } } const token=rnd(24,TOKABC);
    await env.DB.prepare('INSERT INTO players(code,pid,name,token,seen) VALUES(?,?,?,?,?)').bind(code,pid,clean(P('name'),20)||('Presidente '+(n+1)),token,now).run(); return J({pid,token}); }
  const pid=clean(P('pid'),4), me=await auth(env,code,pid,clean(P('token'),40)); if(!me) return J({error:'Acesso negado a esta sala.'},403);
  if(act==='room'){ await env.DB.prepare('UPDATE players SET seen=? WHERE code=? AND pid=?').bind(now,code,pid).run(); return J(await state(env,code)); }
  if(act==='club'){ if(r.status!=='lobby') return J({error:'A sala já começou.'},409); const club=clean(P('club'),24);
    const used=await env.DB.prepare('SELECT pid FROM players WHERE code=? AND club=? AND pid<>?').bind(code,club,pid).first(); if(used) return J({error:'Outro presidente já escolheu esse clube.'},409);
    await env.DB.prepare('UPDATE players SET club=? WHERE code=? AND pid=?').bind(club,code,pid).run(); return J(await state(env,code)); }
  if(act==='start'){ if(r.host!==pid) return J({error:'Só quem criou a sala pode começar.'},403); if(r.status!=='lobby') return J({error:'A sala já começou.'},409);
    await putWorld(env,code,1,await req.arrayBuffer()); await env.DB.prepare('UPDATE rooms SET status=?,ver=1,round=0,deadline=?,updated=? WHERE code=?').bind('play',now+DAY,now,code).run(); return J(await state(env,code)); }
  if(act==='world'){ const v=+q.get('ver')||r.ver; const rows=(await env.DB.prepare('SELECT data FROM chunks WHERE code=? AND ver=? ORDER BY idx').bind(code,v).all()).results;
    if(!rows.length) return J({error:'mundo não encontrado'},404); return new Response(new Blob(rows.map(x=>new Uint8Array(x.data))),{headers:Object.assign({'content-type':'application/octet-stream','cache-control':'no-store','x-ver':String(v)},CORS)}); }
  if(act==='orders' && req.method==='POST'){ if(+P('ver')!==r.ver) return J({error:'rodada já mudou',stale:true,ver:r.ver},409); const data=String(P('data')||''); if(data.length>2e6) return J({error:'ordem grande demais'},413);
    await env.DB.prepare('INSERT OR REPLACE INTO orders(code,ver,pid,seq,t,data) VALUES(?,?,?,?,?,?)').bind(code,r.ver,pid,+P('seq')||0,+P('t')||now,data).run(); return J({ok:true}); }
  if(act==='orders'){ const v=+q.get('ver')||r.ver; const mine=q.get('mine')==='1'; const st=mine? env.DB.prepare('SELECT pid,seq,t,data FROM orders WHERE code=? AND ver=? AND pid=? ORDER BY seq').bind(code,v,pid) : env.DB.prepare('SELECT pid,seq,t,data FROM orders WHERE code=? AND ver=? ORDER BY t,pid,seq').bind(code,v);
    return J({ver:v,orders:(await st.all()).results}); }
  if(act==='ready'){ if(+P('ver')!==r.ver) return J({error:'rodada já mudou',stale:true},409); await env.DB.prepare('UPDATE players SET ready=? WHERE code=? AND pid=?').bind(P('ready')?1:0,code,pid).run(); return J(await state(env,code)); }
  if(act==='lock'){ if(+P('ver')!==r.ver) return J({ok:false,stale:true});
    const all=(await env.DB.prepare('SELECT MIN(ready) AS m FROM players WHERE code=?').bind(code).first()).m; if(!all && now<r.deadline) return J({ok:false,error:'ainda falta gente'});
    const res=await env.DB.prepare('UPDATE rooms SET lock_by=?,lock_at=? WHERE code=? AND ver=? AND (lock_by IS NULL OR lock_by=? OR lock_at<?)').bind(pid,now,code,r.ver,pid,now-LOCKMS).run();
    return J({ok:res.meta.changes===1}); }
  if(act==='commit'){ const v=+q.get('ver'); if(v!==r.ver||r.lock_by!==pid) return J({error:'a rodada não está travada para você'},409);
    await putWorld(env,code,v+1,await req.arrayBuffer());
    await env.DB.batch([env.DB.prepare('UPDATE rooms SET ver=?,round=round+1,deadline=?,lock_by=NULL,lock_at=NULL,updated=? WHERE code=?').bind(v+1,now+DAY,now,code),
      env.DB.prepare('UPDATE players SET ready=0 WHERE code=?').bind(code),
      env.DB.prepare('DELETE FROM chunks WHERE code=? AND ver<?').bind(code,v),
      env.DB.prepare('DELETE FROM orders WHERE code=? AND ver<?').bind(code,v)]);
    return J(await state(env,code)); }
  if(act==='leave'){ if(r.status==='lobby'){ await env.DB.prepare('DELETE FROM players WHERE code=? AND pid=?').bind(code,pid).run(); } return J({ok:true}); }
  return J({error:'ação desconhecida'},404);
}
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:Object.assign({'content-type':'application/json','cache-control':'no-store'},CORS)});
export default {
  async fetch(req, env){
    const url=new URL(req.url); const p=url.pathname;
    if(req.method==='OPTIONS') return new Response(null,{status:204,headers:CORS});
    if(p==='/app'||p==='/app.apk'||p==='/baixar') return Response.redirect(APK,302);
    if(p==='/api/pix' && req.method==='POST'){
      if(!env.MP_ACCESS_TOKEN) return J({error:'loja não configurada (falta MP_ACCESS_TOKEN)'},500);
      let body={}; try{ body=await req.json(); }catch(e){}
      const pack=PACKS[body.pack]; if(!pack) return J({error:'pacote inválido'},400);
      const r=await fetch('https://api.mercadopago.com/v1/payments',{method:'POST',headers:{'Authorization':'Bearer '+env.MP_ACCESS_TOKEN,'Content-Type':'application/json','X-Idempotency-Key':crypto.randomUUID()},
        body:JSON.stringify({transaction_amount:pack.amount,description:'Presidente FC - '+pack.name,payment_method_id:'pix',external_reference:body.pack,payer:{email:env.PAYER_EMAIL||'jogador@presidentefc.com.br'}})});
      const d=await r.json(); if(!r.ok) return J({error:(d&&d.message)||'erro no Mercado Pago'},502);
      const t=(d.point_of_interaction&&d.point_of_interaction.transaction_data)||{};
      return J({id:d.id,qr:t.qr_code,qr64:t.qr_code_base64,status:d.status});
    }
    if(p.startsWith('/api/pix/') && req.method==='GET'){
      const id=p.split('/').pop(); if(!/^\d+$/.test(id)) return J({error:'id inválido'},400);
      const r=await fetch('https://api.mercadopago.com/v1/payments/'+id,{headers:{'Authorization':'Bearer '+env.MP_ACCESS_TOKEN}});
      const d=await r.json(); if(!r.ok) return J({error:'não encontrado'},404);
      return J({status:d.status,pack:d.external_reference});
    }
    if(p.startsWith('/api/on/')){ if(!env.DB) return J({error:'modo online não configurado (falta o banco D1 com o nome DB)'},500); try{ return await online(req,env,url,p.slice(8)); }catch(e){ return J({error:'erro no servidor: '+e.message},500); } }
    if(p.startsWith('/api/')) return J({error:'não encontrado'},404);
    return Response.redirect(SITE,302);
  }
};
