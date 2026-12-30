import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import {randomBytes} from 'node:crypto';
import {devData, startDevHost} from './dev-host.mjs';
import {once} from 'node:events';
import {configure} from './config.mjs';
import {readStatus} from './video-response.mjs';

const state=path.join(devData,'state');
const upstream='https://www.75api.com';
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
function json(res,status,obj){
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(obj));
}
const routes = [
    ['GET',/^\/v1\/models$/],
    ['GET',/^\/v1\/videos\/[\w.:-]+(?:\/content)?$/],
    ['POST',/^\/v1\/(?:images\/(?:generations|edits)|videos|chat\/completions|responses)$/]
];
function handle(req,res){
    if(req.headers.host!==host+':'+bridge || req.headers.origin || req.headers['sec-fetch-site']==='cross-site')
        return json(res,403,{error:'local access only'});
    if(req.url==='/health' && req.method==='GET') return json(res,200,health);
    if(!token || req.headers.authorization!=='Bearer '+token) return json(res,401,{error:'local auth'});
    if(req.url==='/close' && req.method==='POST') {json(res,200,{ok:true});return stop()}
    if(/^\/v1\/videos\/\.{1,2}(?:\/|$)/.test(req.url)) return json(res,404,{error:'route'});
    if(!routes.some(([m,p])=>req.method===m && p.test(req.url))) return json(res,404,{error:'route'});
    // Keep the real credential out of Canvas, never pass cookies or follow redirects with it.
    const headers={authorization:'Bearer '+secret, accept:req.headers.accept || '*/*','accept-encoding':'identity'};
    for(const name of ['content-type','content-length']) if(req.headers[name]) headers[name]=req.headers[name];
    const fail=()=>res.headersSent ? res.destroy() : json(res,502,{error:{message:'75API 网络连接失败'}});
    const request=https.request(upstream+req.url,{method:req.method,headers,timeout:req.url==='/v1/models'?18000:600000},response=>{
        const h={'Cache-Control':'no-store'};
        for(const n of ['content-type','content-encoding','retry-after']) if(response.headers[n]) h[n]=response.headers[n];
        if(response.statusCode>=300 && response.statusCode<400) {
            response.resume();
            const location=response.headers.location;
            if(req.url.endsWith('/content') && /^https:\/\//i.test(location||'')){
                // Axios strips the local Authorization header on cross-host redirects.
                res.writeHead(303,{Location:location}); return res.end();
            }
            return fail();
        }
        if(req.method==='GET' && /^\/v1\/videos\/[\w.:-]+$/.test(req.url) &&
            response.statusCode===200 && (!response.headers['content-encoding'] || response.headers['content-encoding']==='identity')) {
            readStatus(response,req.url).then(body=>json(res,200,body)).catch(fail);
            return;
        }
        res.writeHead(response.statusCode,h);
        response.on('error',fail).pipe(res);
    });
    request.on('error',fail).on('timeout',()=>request.destroy());
    res.on('close',()=>{if(!res.writableEnded) request.destroy()});
    req.on('error',()=>request.destroy()).pipe(request);
}
const gateway=http.createServer(handle);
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
