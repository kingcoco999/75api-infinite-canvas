import { z } from "zod";
import { toast } from "sonner";
import { APP_VERSION } from "@workbench/constant/env";
import { network } from "@workbench/services/network/runtime";
import type { TeamSnapshot } from "./team-snapshot";

export type EditorReply={result:"conflict"|"busy"|"inactive"|"expired"|"invalid"|"denied"|"failed"|"saved"|"opened"|"started";uid?:string};
export type BoardEditor=(msg:{id:string;revision:string;action:unknown},valid:()=>boolean)=>Promise<EditorReply>;

function officeIP(ip: string) {
    const parts = ip.split(".");
    return ip === "127.0.0.1" || (parts.length === 4 && parts.every(s => /^(0|[1-9]\d{0,2})$/.test(s) && Number(s) <= 255)
        && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip));
}

const encoder = new TextEncoder();
async function digest(input: string) {
    const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(input));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

async function cipherKey(secret: string) {
    return crypto.subtle.importKey("raw", Uint8Array.from(secret.match(/../g)!, hex => parseInt(hex, 16)), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(secret: string, label: string, data: unknown) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(label) },
        await cipherKey(secret), encoder.encode(JSON.stringify(data)));
    return new Blob([iv, bytes]);
}

export async function connectDevice(signal: AbortSignal, identify: (owner: string, label?: string) => void) {
    const local = await fetch("/__canvas75/connection", {
        headers: { "x-canvas75-client": "1" }, cache: "no-store", redirect: "error", signal,
    });
    if (!local.ok) throw new Error("请刷新页面，重新验证设备授权。");
    const connection = await local.json();
    signal.throwIfAborted();
    if (connection.offline === true) {
        identify(z.string().regex(/^[0-9a-f]{64}$/).parse(connection.owner), typeof connection.label==="string"?connection.label:undefined);
        throw new Error("管理台暂未连接。");
    }
    const { address, key, device } = z.object({
        address: z.string().refine(officeIP),
        key: z.string().regex(/^[0-9a-f]{32}$/),
        device: z.string().regex(/^[0-9a-f]{32}$/),
    }).parse(connection);
    const owner = await digest("canvas-team-member:" + key);
    signal.throwIfAborted();
    identify(owner);
    const authorization = "Bearer " + await digest("canvas-team-v1:" + key) + "~" + device + "~" + APP_VERSION;
    async function request(path: string, signal: AbortSignal, method = "GET", body?: Blob) {
        const url = network.url("http://" + address + ":17479/v1/team" + path, "sync");
        const response = await fetch(url, { method, signal, body, headers: { authorization }, cache: "no-store", redirect: "error", credentials: "omit" });
        if (!response.ok) throw new Error("无法连接管理台，请检查网络和授权状态。");
        return response;
    }
    const presence = new AbortController();
    const timer = setTimeout(() => presence.abort(), 6000);
    const stream = await request("/presence", AbortSignal.any([signal, presence.signal])).finally(() => clearTimeout(timer));
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
    const projectKey = async (projectId: string) => owner + "." + await digest(projectId);
    // The stream identifies one connected desktop. A fresh client channel prevents
    // a saved packet from being accepted after a reconnect.
    const channel=crypto.randomUUID();
    let streamId="", counter=0, hello=0, last=0, managed=false, connected=false, clock=0;
    let editor:BoardEditor|undefined, current:string|undefined;
    const readBox=async(label:string,box:string)=>{
        const bytes=Uint8Array.from(atob(box),c=>c.charCodeAt(0));
        const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12),additionalData:encoder.encode(owner+label)},
            await cipherKey(key),bytes.slice(12));
        return JSON.parse(new TextDecoder().decode(plain));
    };
    async function post(msg:Record<string,unknown>){
        const packet=await seal(key,owner+"/editor-device",{...msg,channel,stream:streamId,n:++counter});
        const response=await request("/board-editor",AbortSignal.any([signal,AbortSignal.timeout(9000)]),"POST",packet);
        return response.json();
    }
    let reportCounter=0;
    async function report(){
        const seq=++reportCounter;
        if(!connected||signal.aborted)return;
        const opened=current?await projectKey(current):"";
        if(seq!==reportCounter||!connected||signal.aborted)return;
        try{await post({kind:"presence",hello,managed,enabled:!!editor,opened});}
        catch{if(seq===reportCounter&&connected&&!signal.aborted)presence.abort();}
    }
    async function policy(change:(on:boolean)=>void){
        connected=false;
        if(!streamId||!window.canvas75)return;
        const n=counter+1, started=performance.now();
        const reply=await post({kind:"hello"});
        const info=await readBox("/editor-policy",reply.box);
        if(info.channel!==channel || info.n!==n || !Number.isFinite(info.now))throw Error("Invalid editor session");
        signal.throwIfAborted();
        clock=info.now-started;hello=n;
        managed=info.managed===true;connected=true;
        change(managed);
        await report();
    }
    async function receive(box:string){
        const msg=await readBox("/editor-action",box);
        if(!connected||signal.aborted||msg.channel!==channel||!Number.isSafeInteger(msg.seq)||msg.seq<=last)return;
        last=msg.seq;
        const target=editor;
        const valid=()=>!!target&&editor===target&&connected&&!signal.aborted&&performance.now()+clock<=msg.expires;
        let reply:EditorReply={result:"denied"};
        try{
            if(!valid())reply={result:target?"expired":"denied"};
            else if(target&&typeof msg.id==="string"&&msg.id.startsWith(owner+"."))reply=await target(msg,valid);
        }catch{reply={result:"failed"};}
        await post({kind:"ack",request:msg.request,...reply});
    }
    return {
        owner, projectKey,
        attachEditor(handler:BoardEditor){
            editor=handler;void report();
            return ()=>{if(editor===handler){editor=undefined;current=undefined;void report();}};
        },
        setCurrent(id?:string){current=id;void report();},
        device: device.slice(0, 8),
        async listen(onProfile: (profile?: DeviceProfile) => void,onPolicy:(on:boolean)=>void) {
            let revoked = false;
            function showName(name: unknown) {
                if (!revoked && !signal.aborted && typeof name === "string" && name.trim()) {
                    onProfile({ owner, name: name.trim() });
                }
            }
            let rest = "";
            let heartbeat = false;
            for (;;) {
                const expiry = heartbeat ? setTimeout(() => presence.abort(), 45000) : undefined;
                const { done, value } = await reader.read().finally(() => clearTimeout(expiry));
                if (done) break;
                const records = (rest + value).split("\n");
                rest = records.pop()!;
                for (const record of records) {
                    const data = JSON.parse(record);
                    if (data.event === "connected") {
                        heartbeat = data.heartbeat === true;
                        if(window.canvas75&&typeof data.stream==="string"){
                            streamId=data.stream;
                            await policy(onPolicy);
                        }else onPolicy(false);
                        if (typeof data.name === "string") showName(data.name);
                        // Older servers only include the label in the listing. Keep listening for revocation while it loads.
                        else void request("", signal).then(r => r.json()).then(profile => showName(profile?.name)).catch(() => undefined);
                    }
                    if(!revoked&&data.event==="workspace-policy")await policy(onPolicy);
                    if(!revoked&&data.event==="board-action"&&typeof data.box==="string"){
                        void receive(data.box).catch(()=>undefined);
                    }
                    if (data.event === "update") toast.info("管理员提醒你检查画布版本，请点击右上角的更新状态灯。");
                    if (data.event === "policy") void window.canvas75?.studio("sync").catch(() => undefined);
                    if (data.event === "revoked") {
                        void window.canvas75?.studio("verify").catch(() => undefined);
                        revoked = true;connected=false;editor=undefined;onPolicy(false);
                        onProfile(undefined);
                        toast.warning("设备授权已变更，已停止共享。");
                    }
                }
            }
        },
        async publish(projectId: string, snapshot: TeamSnapshot, signal: AbortSignal) {
            const id = await projectKey(projectId);
            // A normal share can replace an editable snapshot without changing the local document.
            if(!snapshot.summary.personal){
                try{localStorage.removeItem("canvas75.workspace.v2."+owner+"."+projectId);}catch{}
            }
            const summary = await seal(key, id + "/summary", snapshot.summary);
            const length = new DataView(new ArrayBuffer(4));
            length.setUint32(0, summary.size);
            const graph = await seal(key, id + "/graph", snapshot);
            await request("/" + id, AbortSignal.any([signal, AbortSignal.timeout(45000)]), "PUT", new Blob([length, summary, graph], { type: "application/octet-stream" }));
        },
        async remove(projectId: string, signal: AbortSignal) {
            await request("/" + await projectKey(projectId), signal, "DELETE");
        },
    };
}
export type Device = Awaited<ReturnType<typeof connectDevice>>;
export type DeviceProfile = { owner: string; name: string };
