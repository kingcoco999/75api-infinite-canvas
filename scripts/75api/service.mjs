import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {handle75} from './gateway.mjs';
import {randomBytes} from 'node:crypto';
import {devData, startDevHost} from './dev-host.mjs';
import {once} from 'node:events';
import {configure} from './config.mjs';

const state=path.join(devData,'state');
const host='127.0.0.1', port=17471, bridge=17475, base='http://'+host+':'+bridge;
const url='http://'+host+':'+port;
const cache=path.join(state,'models.json');
const keyfile=path.join(state,'bridge.id');
const errfile=path.join(state,'startup.log');
let health={app:'Canvas75Dev',ready:false}, child,closing=false,secret,token;
fs.mkdirSync(state,{recursive:true});
function log(code) { fs.appendFileSync(errfile,new Date().toISOString()+' '+code+'\n'); }
function stop(status=0) {
    if(closing) return;
    closing=true;health.ready=false;
    if(child?.connected) child.disconnect();
    if(!child || child.exitCode!==null || child.signalCode) process.exit(status);
    child.once('exit',()=>process.exit(status));
    setTimeout(()=>{child.kill();process.exit(status)},12000).unref();
}
const gateway=http.createServer((req,res)=>handle75(req,res,{bridge,secret,token,health,stop}));
async function getNames(){
    let response;
    try{
        response=await fetch(base+'/v1/models',{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(22000)});
        if(response.status===401 || response.status===403) throw Error('CHECK_KEY');
        if(!response.ok) throw Error('UPSTREAM_UNAVAILABLE');
        const j=await response.json();
        const names=j.data.map(m=>m.id).filter(n=>typeof n==='string' && n.length<200 && !n.includes(secret) && !/^sk-/i.test(n));
        if(!names.length) throw Error('NO_MODELS');
        fs.writeFileSync(cache,JSON.stringify(names,null,2)); return {names,online:true};
    }catch(e){
        if(e.message==='CHECK_KEY') throw e;
        if(!fs.existsSync(cache)) throw Error('UPSTREAM_UNAVAILABLE');
        return {names:JSON.parse(fs.readFileSync(cache,'utf8')),online:false};
    }
}
export async function run(){
    const chunks=[];
    for await(const chunk of process.stdin) chunks.push(chunk);
    secret=Buffer.concat(chunks).toString('utf8').trim();
    if(!/^[!-~]+$/.test(secret)) throw Error('CHECK_KEY');
    gateway.listen(bridge,host);
    await once(gateway,'listening');
    if(!fs.existsSync(keyfile)) fs.writeFileSync(keyfile,randomBytes(32).toString('hex'),{flag:'wx'});
    token=fs.readFileSync(keyfile,'utf8').trim();
    if(!/^[a-f0-9]{64}$/.test(token)) throw Error('LOCAL_CONFIG');
    const inventory=await getNames();
    child=startDevHost(devData,port);
    child.once('exit',()=>{if(!closing){log('CANVAS_EXIT');process.exit(1)}});
    const timer=setTimeout(()=>{log('CANVAS_TIMEOUT');stop(1)},25000);
    const [msg]=await once(child,'message');
    clearTimeout(timer);
    if(msg.type!=='ready' || msg.url!==url) {
        throw Error(msg.code==='EADDRINUSE'?'CANVAS_PORT_BUSY':'CANVAS_BIND');
    }
    const models=await configure(url,base+'/v1',token,inventory.names,state);
    health={app:'Canvas75Dev',ready:true,url,online:inventory.online,models:models.length,
        video:models.filter(m=>m.capability==='video').length,image:models.filter(m=>m.capability==='image').length,
        text:models.filter(m=>m.capability==='text').length};
    log('READY '+JSON.stringify(health));
}
process.once('SIGINT',()=>stop()); process.once('SIGTERM',()=>stop());
process.on('uncaughtException',()=>{log('RUNTIME_ERROR');stop(1)});
run().catch(e=>{
    const reason=e.code==='EADDRINUSE'?'PORT_BUSY':/^(?:CANVAS_|NO_MODELS|LOCAL_CONFIG|CHECK_KEY|UPSTREAM_UNAVAILABLE)/.test(e.message)?e.message:'START_FAILED';
    log(reason);stop(1);
});
