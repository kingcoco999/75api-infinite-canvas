import { create } from "zustand";
import type { CanvasNodeData, Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { decodeGroupModel, findGroupModel, type AiConfig } from "@workbench/stores/use-config-store";
import { clampVideoSeconds, parseVideoResolution } from "@workbench/lib/media-size";
import type { CanvasSession } from "./canvas-session";

export const studioEnabled = import.meta.env.VITE_CANVAS75_DESKTOP === "1";
export type StudioTab = "story" | "batch" | "tasks" | "library" | "backup";
export type TeamAsset = { id:string; name:string; aliases:string[]; group:"role"|"scene"|"product"|"other"; type:string; author:string; bytes:number };
export type LocalTask = { taskId:string; action:string; status:string; model:string; createdAt:number; updatedAt:number; canResume:boolean;
    target?:{page:string; projectId?:string; nodeId?:string}; message?:string };
export type BatchItem = { id:string; nodeId:string; title:string; status:"waiting"|"running"|"success"|"error"|"cancelled"|"review"; detail?:string; signature:string; startedAt?:number; taskId?:string; resultId?:string };
type Rate = { price:number|null; unit:"second"|"call"|"image"; source:"custom"|"sample"; resolution?:string };
type Quota = { calls:number; seconds:number; money:number; actual:number; unknown:number };
export type StudioProfile = {
    finishingPersonal?:boolean;
    rates: Record<string,Rate>; managed:boolean; configured?:boolean; disabled:string[]; legacy?:boolean; unavailable?:boolean; independent?:boolean;
    usage?:{ day:Quota;month:Quota }; policy?:{dayMoney:number|null; monthMoney:number|null; dayCalls:number|null; monthCalls:number|null; daySeconds:number|null; monthSeconds:number|null};
};
export type StudioProject = {
    session:CanvasSession; center:()=>Position;
    commit:(ops:CanvasDocumentOp[], ids?:string[])=>Promise<unknown>;
    generate:(nodeId:string,prompt:string)=>Promise<unknown>;
    focus:(nodeId:string)=>unknown;
    stop:(nodeId:string)=>Promise<unknown>;
    start:(ids:string[], parallel:boolean, resume?:boolean)=>Promise<void>; pause:()=>void; cancel:(id:string)=>Promise<void>;
};
type StudioState = {
    tab?:StudioTab; project?:StudioProject; ids:string[]; profile?:StudioProfile; batch:BatchItem[]; running:boolean;
    show:(tab:StudioTab,ids?:string[])=>void;
};
export const useStudio = create<StudioState>((set,get)=>({
    ids:[], batch:[], running:false,
    show:(tab,ids)=>set({tab,ids:ids??get().project?.session.getSnapshot().selection.nodeIds??[]}),
}));
export async function studio<T>(action:string,value?:unknown):Promise<T> {
    if(!window.canvas75)throw Error("此功能需要桌面版。");
    return window.canvas75.studio<T>(action,value);
}
export async function refreshProfile() {
    const profile=await studio<StudioProfile>("profile");
    useStudio.setState({profile});
}
export const costText=(amount:number|null)=>amount===null?"待定价":"¥"+amount.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:6});
// A manually added 75API channel has its own group ID. Never price a different
// provider just because it exposes an identically named model.
function has75ApiRates(config: AiConfig, groupId?: string) {
    if (groupId === "local-75api-models") return true;
    const selected = findGroupModel(config, config.model);
    if (selected?.group.id === "local-75api-models") return true;
    if (!selected && (groupId || config.channels.length)) return false;
    try {
        const url = new URL(selected?.channel.baseUrl ?? config.baseUrl);
        return (url.origin === "https://www.75api.com" || url.origin === "https://75api.com")
            && !url.username && !url.password && /^\/(?:v1\/?)?$/.test(url.pathname);
    } catch { return false; }
}
export function estimate(config:AiConfig,profile?:StudioProfile,kind:"video"|"image"="video") {
    const chosen=decodeGroupModel(config.model);
    const model=chosen?.model??config.model;
    const fixed=model.match(/(?:^|-)(480|720|1080)p(?:-|$)/i);
    const resolution=kind==="video"?(fixed?.[1]||parseVideoResolution(config.vquality)||"720")+"p":"";
    const seconds=kind==="video"?Number(clampVideoSeconds(config.videoSeconds)):0;
    const eligible = has75ApiRates(config, chosen?.groupId);
    const rate=eligible ? profile?.rates[model+"|"+resolution]??profile?.rates[model] : undefined;
    const valid=rate && rate.price!=null && (!rate.resolution || rate.resolution===resolution)
        && (rate.unit==="call" || rate.unit===(kind==="image"?"image":"second"));
    const units=rate?.unit==="second"?seconds:rate?.unit==="image"?Math.max(1,Number(config.count)||1):1;
    const amount=valid ? Math.round(rate.price!*units*1e6)/1e6 : null;
    return {model,resolution,seconds,amount,eligible,sample:rate?.source==="sample",disabled:!!profile?.disabled.includes(model)};
}

export function orderedMedia(nodes:readonly CanvasNodeData[], ids:readonly string[]) {
    const set=new Set(ids);
    const media=nodes.filter(n=>set.has(n.id) && (n.type==="image"||n.type==="video"));
    return media.sort((a,b)=>a.position.y-b.position.y||a.position.x-b.position.x||a.id.localeCompare(b.id));
}
export function nodePrompt(node:CanvasNodeData) {
    return (node.metadata?.composerContent??node.metadata?.prompt??"").trim();
}
export function errorText(error:unknown) {
    return error instanceof Error?error.message.replace(/^Error invoking remote method .*?: (?:Error: )?/,""):"操作未完成，请重试。";
}
