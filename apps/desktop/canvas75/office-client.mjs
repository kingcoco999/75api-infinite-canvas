import { request } from "node:https";
import { X509Certificate } from "node:crypto";

export function officeClient(access) {
    const url = "https://" + access.address + ":17480";
    const options = { ca:new X509Certificate(Buffer.from(access.certificate,"base64")).toString(),
        servername:"canvas75.office", agent:false, rejectUnauthorized:true };
    const token = access.id + "~" + access.credential;
    async function call(route, file, binary=false, signal) {
        const headers = { authorization:"Bearer "+token };
        if(route==="/usage")headers["content-type"]="application/json";
        else if(file){
            headers["content-type"]=file.type;
            headers["x-canvas-meta"]=Buffer.from(JSON.stringify({name:file.name,aliases:file.aliases,group:file.group})).toString("base64");
        }
        return new Promise((resolve,reject)=>{
            const req=request(url+route, { ...options, signal, method:file?"POST":"GET",headers }, res=>{
                const chunks=[];
                res.on("data",chunk=>chunks.push(chunk));
                res.on("error",reject);
                res.on("end",()=>{
                    const bytes=Buffer.concat(chunks);
                    if(binary && res.statusCode===200)return resolve(bytes);
                    let data;
                    try{data=JSON.parse(bytes.toString());}catch{return reject(Error("OFFICE_RESPONSE"));}
                    if(res.statusCode<200||res.statusCode>=300)return reject(Object.assign(Error("OFFICE_REQUEST"),{ status:res.statusCode, reason:data.message }));
                    resolve(data);
                });
            });
            req.on("error",reject);
            if(route.startsWith("/profile/watch/"))req.setTimeout(32000,()=>req.destroy(Error("WATCH_TIMEOUT")));
            if(route==="/profile" || route==="/usage"){
                const timer=setTimeout(()=>req.destroy(Error("OFFICE_TIMEOUT")),route==="/profile"?3500:10000);
                req.once("close",()=>clearTimeout(timer));
            }
            req.end(route==="/usage"?JSON.stringify(file):file?Buffer.from(file.bytes):undefined);
        });
    }
    return {url,options,token,call};
}
