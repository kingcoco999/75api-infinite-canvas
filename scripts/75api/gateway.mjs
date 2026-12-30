import https from 'node:https';
import {readStatus} from './video-response.mjs';

const host='127.0.0.1';
const upstream='https://www.75api.com';
function json(res,status,obj){
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(obj));
}
const routes = [
    ['GET',/^\/v1\/models$/],
    ['GET',/^\/v1\/videos\/[\w.:-]+(?:\/content)?$/],
    ['POST',/^\/v1\/(?:images\/(?:generations|edits)|videos|chat\/completions|responses)$/]
];
export async function handle75(req,res,{bridge,token,secret,health,stop,office,authorize,track}){
    if(req.headers.host!==host+':'+bridge || req.headers.origin || req.headers['sec-fetch-site']==='cross-site')
        return json(res,403,{error:'local access only'});
    if(health && req.url==='/health' && req.method==='GET') return json(res,200,health);
    const [auth,job,extra]=(req.headers.authorization||'').split('~');
    if(!secret || !token || auth!=='Bearer '+token || extra!==undefined || (job!==undefined && (!authorize || !/^[\w:-]+$/.test(job))))
        return json(res,401,{error:'local auth'});
    if(stop && req.url==='/close' && req.method==='POST') {json(res,200,{ok:true});return stop()}
    if(/^\/v1\/videos\/\.{1,2}(?:\/|$)/.test(req.url)) return json(res,404,{error:'route'});
    if(!routes.some(([m,p])=>req.method===m && p.test(req.url))) return json(res,404,{error:'route'});
    if(authorize && req.method==='POST' && !await authorize().catch(()=>false))return json(res,403,{error:{message:'未能验证设备授权，未提交生成。'}});
    // Keep the real credential out of Canvas, never pass cookies or follow redirects with it.
    const headers={authorization:'Bearer '+secret, accept:req.headers.accept || '*/*','accept-encoding':'identity'};
    if(office && job)headers['x-canvas-task']=job;
    for(const name of ['content-type','content-length']) if(req.headers[name]) headers[name]=req.headers[name];
    const fail=()=>res.headersSent ? res.destroy() : json(res,502,{error:{message:'无法连接服务商，请检查网络连接。'}});
    const usage=track?.(req);
    const request=https.request((office?.url||upstream)+req.url,{...office?.options,method:req.method,headers,timeout:req.url==='/v1/models'?18000:600000},response=>{
        usage?.response?.(response);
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
            readStatus(response,req.url,usage?.status).then(body=>json(res,200,body)).catch(fail);
            return;
        }
        res.writeHead(response.statusCode,h);
        response.on('error',fail).pipe(res);
    });
    request.on('error',fail).on('timeout',()=>request.destroy());
    res.on('close',()=>{if(!res.writableEnded) request.destroy()});
    req.on('error',()=>request.destroy()).pipe(request);
}
