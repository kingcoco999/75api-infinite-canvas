import { VIDEO_SECONDS_MIN } from "../media-size";

// 先保留脚本的完整整秒数，选择模型后再按该模型的时长上限预览。
function wholeSeconds(value: number) {
    return Number.isFinite(value) ? String(Math.max(VIDEO_SECONDS_MIN, Math.floor(value))) : undefined;
}

export type Shot = { title:string; prompt:string; seconds?:string; size?:string; vquality?:string };
const heading = /^[ \t]*(?:#{1,6}[ \t]+)?[【\[]?[ \t]*(?:(?:第[ \t]*[0-9〇零一二三四五六七八九十百千两]+[ \t]*(?:段|镜头?|场|幕))|(?:分镜|镜头|段落|shot|scene|场景)[ \t]*[：:#-]?[ \t]*[0-9〇零一二三四五六七八九十百千两]+)[ \t]*[】\]]?(?=[ \t：:、.，,|｜\-—]|$|[^\d])/gim;
const numeric = /^[ \t]*(?:\d{1,4})[.、）)]\s+/gm;
const section = /^[ \t　]*(?:#{1,6}[ \t]+)?[【\[]?[ \t　]*第[ \t　]*[0-9〇零一二三四五六七八九十百千两]+[ \t　]*段/gm;

function shotSeconds(text: string) {
    const header = text.normalize("NFKC").replace(/∶/g, ":");
    // Requested output takes precedence over the original cut and its individual events.
    const requested = /生成(?:视频)?(?:时长)?[ \t:为约]*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i.exec(header)
        ?? /(?:时长|片长|长度|持续)[ \t:为约]*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i.exec(header)
        ?? /(?:^|[（(【[\s|｜·,])(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i.exec(header.split("\n", 1)[0]);
    if (requested && Number(requested[1]) > 0) return wholeSeconds(Number(requested[1]));

    const range = /(?:原片|全片|时间码|时间区间|起止时间|^)[ \t:]*((?:\d+:)?\d+:\d{2}(?:\.\d+)?)\s*(?:[-–—~至到]|-->)\s*((?:\d+:)?\d+:\d{2}(?:\.\d+)?)/m.exec(header);
    if (range) {
        // Subtract whole seconds separately so equal fractional parts never lose a second.
        const clock = (value: string) => {
            const [time, fraction = "0"] = value.split(".");
            return { seconds: time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0), fraction: Number("0." + fraction) };
        };
        const start = clock(range[1]), end = clock(range[2]);
        const duration = end.seconds - start.seconds + (end.fraction - start.fraction);
        if (duration > 0) return wholeSeconds(duration);
    }
    const frames = /共\s*(\d+)\s*帧/.exec(header);
    const fps = /(\d+(?:\.\d+)?)\s*(?:帧\s*\/\s*秒|fps\b)/i.exec(header);
    if (frames && fps && Number(frames[1]) > 0 && Number(fps[1]) > 0)
        return wholeSeconds(Number(frames[1]) / Number(fps[1]));
}

export function parseShots(text:string,split:"headings"|"paragraphs"|"lines"|"sections"="headings"):Shot[] {
    const input=text.replace(/\r\n?/g,"\n").trim();
    if(!input)return [];
    let parts:string[];
    if(split==="paragraphs")parts=input.split(/\n\s*\n/);
    else if(split==="lines")parts=input.split(/\n/);
    else {
        const template=split==="sections";
        let breaks=[...input.matchAll(template?section:heading)].map(m=>m.index!);
        if(!template && !breaks.length)breaks=[...input.matchAll(numeric)].map(m=>m.index!);
        if(!breaks.length)parts=template?[input]:input.split(/^[ \t]*(?:-{3,}|={3,})[ \t]*$/m);
        else {
            const intro=template?"":input.slice(0,breaks[0]).trim();
            parts=breaks.map((start,i)=>{
                const body=input.slice(start,breaks[i+1]??input.length).trim();
                return intro?body+"\n\n"+intro:body;
            });
        }
    }
    return parts.map(s=>s.trim()).filter(Boolean).map((prompt,i)=>{
        const first=prompt.split("\n")[0].replace(/^#+\s*/,"").trim();
        const settings=split==="sections"?prompt.split(/\n[ \t　]*【/m,1)[0]:prompt;
        const seconds=shotSeconds(settings);
        const ratio=/(?:^|[^\d:])(16:9|9:16|1:1|4:3|3:4|21:9)(?![\d:])/.exec(settings.replace(/[：∶]/g,":"))?.[1];
        const size=ratio && ({"16:9":"1280x720","9:16":"720x1280","1:1":"1024x1024","4:3":"1024x768","3:4":"768x1024","21:9":"1680x720"} as Record<string,string>)[ratio];
        const pixels=split==="sections"?/\b(\d{3,4})\s*[×xX]\s*(\d{3,4})\b/.exec(settings):null;
        const shortSide=pixels?Math.min(Number(pixels[1]),Number(pixels[2])):0;
        const vquality=/(?:^|\D)(480|720|1080)p/i.exec(settings)?.[1] || ([480,720,1080].includes(shortSide)?String(shortSide):undefined);
        const title=first.match(heading)?.length?first:"分镜 "+String(i+1).padStart(2,"0");
        return { title, prompt, ...(seconds?{seconds}:{}), ...(size?{size}:{}), ...(vquality?{vquality}:{}) };
    });
}
