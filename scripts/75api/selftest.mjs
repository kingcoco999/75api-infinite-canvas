// Runs in an isolated scratch workspace against loopback only. No external credentials.
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {startDevHost} from './dev-host.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {catalog,configure,local,groupId,videoSource,scriptId} from './config.mjs';
import {forCanvas} from './video-response.mjs';
const path75='/v1/videos/mock-video-id';
const videoReceipt={status:'completed',video_url:'https://www.75api.com'+path75+'/content',result_url:'https://example.invalid/expired.mp4'};
assert.equal(forCanvas({data:videoReceipt},path75).data.video_url,undefined);
assert.equal(forCanvas(videoReceipt,path75+'/other'),videoReceipt);
const external={status:'completed',video_url:'https://example.invalid/file.mp4'};
assert.equal(forCanvas(external,path75),external);
assert.deepEqual(catalog(['happywan','gpt-image-2','deepseek-v4.1-flash']).map(m=>m.scriptId),
    [scriptId,'openai-image','openai-chat-text']);
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'canvas75-dev-test-'));
const fixture=Buffer.from('fixture');
const images=Array.from({length:13},()=> 'data:image/png;base64,'+fixture.toString('base64'));
let posted=0,poll=0,download=0;
const mock=http.createServer(async(req,res)=>{
    const reply=obj=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(obj))};
    if(req.url==='/ref.png'){
        res.setHeader('content-type','image/png');
        return res.end(fixture);
    }
    if(req.headers.authorization!=='Bearer local-test') {res.writeHead(401);return res.end()}
    if(req.url==='/v1/videos' && req.method==='POST'){
        const chunks=[];for await(const chunk of req) chunks.push(chunk);
        const b=JSON.parse(Buffer.concat(chunks).toString());
        assert.deepEqual(b,{model:'happywan',prompt:'test',seconds:'10',resolution:'720p',aspect_ratio:'9:16',audio:true,images});
        posted++;return reply({data:{task_id:'mock-video-id'}});
    }
    if(req.url===path75 && req.method==='GET'){
        poll++;
        if(poll===1 || poll===2){
            res.statusCode=poll===1?404:503;
            return reply({error:{message:'offline test'}});
        }
        return reply(forCanvas({data:poll===3?{status:'pending'}:videoReceipt},req.url));
    }
    if(req.url==='/v1/videos/mock-video-id/content'){download++;res.setHeader('content-type','video/mp4');return res.end('offline fixture')}
    res.writeHead(404);res.end();
});
mock.listen(0,'127.0.0.1');await once(mock,'listening');
const child=startDevHost(temp,17487,true);
try {
    const [msg]=await once(child,'message',{signal:AbortSignal.timeout(15000)});
    assert.equal(msg.type,'ready',msg.code);
    const url=msg.url;
    assert.equal(url,'http://127.0.0.1:17487');
    await configure(url,'http://127.0.0.1:'+mock.address().port+'/v1','local-test',['happywan'],path.join(temp,'state'));
    const taskId=crypto.randomUUID();
    const call={groupId,model:'happywan',scriptId,script:videoSource,systemPrompt:'',reasoningEffort:'auto'};
    const request={action:'video',call,prompt:'test',options:{seconds:'10',resolution:'720p',ratio:'9:16',generateAudio:true}};
    request.images=images.map(()=>({url:'http://127.0.0.1:'+mock.address().port+'/ref.png'}));
    await local(url,'/api/models/task',{taskId,request});
    let result;
    async function untilStopped(){
        do {
            await delay(100);
            result=await local(url,'/api/models/task/'+taskId+(result?.status==='running'?'?after='+result.revision:''));
        } while(result.status==='running');
    }
    await untilStopped();
    assert.equal(result.status,'paused');
    assert.equal((await fetch(url+'/api/models/task/'+taskId+'/resume',{method:'POST'})).status,204);
    await untilStopped();
    assert.equal(result.status,'completed',JSON.stringify(result));
    assert.equal(result.result.collection,'media');
    assert.deepEqual([posted,poll,download],[1,4,1]);
    const asset=await fetch(url+'/api/assets/media/'+encodeURIComponent(result.result.key));
    assert.equal(asset.headers.get('content-type'),'video/mp4');
    assert.equal(await asset.text(),'offline fixture');
    assert.match(fs.readFileSync(path.join(temp,'state','video-poll.log'),'utf8'),/retry 1 MODEL_BUSY/);
    const main=new Function(videoSource+';return main')();
    let body;
    const utils={http:{post:async(_,b)=>{body=b;return {id:'fixture-id'}}},toDataUrl:async s=>s};
    await main({model:'seedance-2.5-flash-720p',prompt:'测试',images:['a','b'],videos:['c'],audios:['d'],options:{seconds:'6'},utils});
    assert.equal(body.prompt,'测试\n参考素材：@image1 @image2 @video1 @audio1');
    assert.equal(body.resolution,'720p');
    console.log('PASS: 13 images, 1 submission, pause/resume, 503, pending, authenticated download, saved bytes, Seedance tags. Loopback only.');
} finally {
    if(child.connected) child.disconnect();
    mock.close();
    if(child.exitCode===null && !child.signalCode) await once(child,'exit');
    if(path.dirname(temp)===path.resolve(os.tmpdir()) && /^canvas75-dev-test-[a-zA-Z0-9]+$/.test(path.basename(temp))){
        fs.rmSync(temp,{recursive:true,force:true});
    }
}
