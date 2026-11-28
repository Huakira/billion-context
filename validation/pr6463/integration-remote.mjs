import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const rows=[];
const all=[];
const cases=[
  { id:'native-sonnet55', model:'claude-sonnet-5-5', beta:null, base:200000, candidate:1000000 },
  { id:'old-sonnet45', model:'claude-sonnet-4-5', beta:null, base:200000, candidate:200000 },
  { id:'old-sonnet45-beta', model:'claude-sonnet-4-5', beta:'context-1m-2025-08-07', base:1000000, candidate:1000000 },
];
async function listen(s) { s.listen(0,'127.0.0.1'); await once(s,'listening'); return s.address().port; }
async function freePort() { const s=http.createServer(); const p=await listen(s); await new Promise(r=>s.close(r)); return p; }
async function close(s) { s.closeAllConnections?.(); await new Promise(r=>s.close(r)); }
for (const flavor of ['base','candidate']) {
  const run=resolve('runs',flavor); mkdirSync(run,{recursive:true});
  const captured=[];
  const upstream=http.createServer(async(req,res)=>{
    const chunks=[]; for await(const c of req) chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks).toString());
    captured.push({url:req.url,model:body.model,beta:req.headers['anthropic-beta']??null,hop:req.headers['x-bili-hop']??null,body});
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({id:'isolated-fixture',type:'message',role:'assistant',model:body.model,content:[{type:'text',text:'isolated-ok'}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:20,output_tokens:2}}));
  });
  const upstreamPort=await listen(upstream); const proxyPort=await freePort();
  const origin=`http://127.0.0.1:${upstreamPort}`; const proxy=`http://127.0.0.1:${proxyPort}`;
  const config={port:proxyPort,host:'127.0.0.1',upstream:origin,providers:{[origin]:{protocol:'anthropic',models:{}}},autoUpdate:false,autoRestartOnUpdate:false,advisoryCheck:false,releaseNotesCheck:false,mitm:{enabled:false,domains:[]},log:false,compress:{injectTool:true,injectNudge:false},sessionHeader:'x-acp-session'};
  writeFileSync(`${run}/config.json`,JSON.stringify(config,null,2));
  const env={PATH:process.env.PATH,HOME:`${run}/home`,XDG_CONFIG_HOME:`${run}/config`,XDG_STATE_HOME:`${run}/state`,XDG_DATA_HOME:`${run}/data`,XDG_CACHE_HOME:`${run}/cache`,BILI_CONFIG_FILE:`${run}/config.json`,BILI_PERSIST:'0',BILI_ADVISORY_CHECK:'0',BILI_RELEASE_NOTES_CHECK:'0',ACP_AUTO_UPDATE:'0',BILI_MITM:'0'};
  for(const k of ['HOME','XDG_CONFIG_HOME','XDG_STATE_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) mkdirSync(env[k],{recursive:true});
  const child=spawn(process.execPath,[resolve('artifacts',flavor,'dist/index.js'),'start','--host','127.0.0.1','--port',String(proxyPort),'--config',`${run}/config.json`],{env,cwd:run,stdio:['ignore','pipe','pipe']});
  let log=''; child.stdout.on('data',d=>log+=d); child.stderr.on('data',d=>log+=d);
  try {
    let ready=false;
    for(let i=0;i<100;i++) {
      if(child.exitCode!==null) throw new Error(`proxy exited ${child.exitCode}: ${log}`);
      try {const r=await fetch(`${proxy}/__bili/status`,{signal:AbortSignal.timeout(1000)}); if(r.ok){ready=true;break;}}catch{}
      await new Promise(r=>setTimeout(r,100));
    }
    assert.ok(ready,`proxy startup: ${log}`);
    for(const c of cases) {
      const session=`isolated-6463-${flavor}-${c.id}`;
      const before=captured.length;
      const headers={'content-type':'application/json','x-acp-session':session,'anthropic-version':'2023-06-01'};
      if(c.beta) headers['anthropic-beta']=c.beta;
      const r=await fetch(`${proxy}/bili/${origin}/v1/messages`,{method:'POST',headers,body:JSON.stringify({model:c.model,max_tokens:1024,stream:false,messages:[{role:'user',content:`Verify window for ${c.id}.`}]}),signal:AbortSignal.timeout(10000)});
      const responseText=await r.text();
      assert.equal(r.status,200,`${flavor}/${c.id} status: ${responseText}`);
      assert.equal(captured.length-before,1, 'one actual upstream request');
      assert.equal(captured.at(-1).model,c.model);
      assert.ok(captured.at(-1).body.tools?.some(t=>t.name==='compress'),'real compression pipeline injected its tool');
      assert.ok(captured.at(-1).hop,'processed request carries Bili hop marker');
      if(c.beta) assert.ok(captured.at(-1).beta.includes(c.beta));
      const stats=await (await fetch(`${proxy}/__bili/stats`)).json();
      const s=stats.sessions.find(x=>x.id===session);
      assert.ok(s,`session ${session} present: ${JSON.stringify(stats)}`);
      const row={flavor,case:c.id,model:c.model,beta:c.beta,status:r.status,forwardedRequests:captured.length-before,sessionId:s.id,contextWindow:s.contextWindow,expected:c[flavor],requestCount:s.requests,blocks:s.blocks};
      rows.push(row); console.log(JSON.stringify(row));
      assert.equal(s.contextWindow,c[flavor],`${flavor}/${c.id} effective request window`);
    }
    all.push({flavor,proxyPort,upstreamPort,config,env,captured});
  } finally {
    child.kill('SIGTERM');
    if(child.exitCode===null) { const timer=setTimeout(()=>child.kill('SIGKILL'),3000); await once(child,'exit'); clearTimeout(timer); }
    writeFileSync(`${run}/proxy.log`,log);
    await close(upstream);
    writeFileSync('integration.json',JSON.stringify({rows,details:all,scope:'Real standalone Bili CLI and HTTP proxy to local deterministic Anthropic fixture; request metadata verified via /__bili/stats. No real provider tokens, credentials, model capacity or large-prompt admission tested.',pass:rows.length===6&&rows.every(r=>r.contextWindow===r.expected)},null,2)+'\n');
  }
}
console.log('PASS six real proxy requests; baseline reproduces native-family 200K cap, candidate corrects to 1M.');
