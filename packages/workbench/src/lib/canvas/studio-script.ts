export type Shot = { title:string; prompt:string; seconds?:string; size?:string; vquality?:string };
const heading = /^[ \t]*(?:#{1,6}[ \t]+)?[【\[]?[ \t]*(?:(?:第[ \t]*[0-9〇零一二三四五六七八九十百千两]+[ \t]*(?:段|镜头?|场|幕))|(?:分镜|镜头|段落|shot|scene|场景)[ \t]*[：:#-]?[ \t]*[0-9〇零一二三四五六七八九十百千两]+)[ \t]*[】\]]?(?=[ \t：:、.，,|｜\-—]|$|[^\d])/gim;
const numeric = /^[ \t]*(?:\d{1,4})[.、）)]\s+/gm;
export function parseShots(text:string,split:"headings"|"paragraphs"|"lines"="headings"):Shot[] {
    const input=text.replace(/\r\n?/g,"\n").trim();
    if(!input)return [];
    let parts:string[];
    if(split==="paragraphs")parts=input.split(/\n\s*\n/);
    else if(split==="lines")parts=input.split(/\n/);
    else {
        let breaks=[...input.matchAll(heading)].map(m=>m.index!);
        if(!breaks.length)breaks=[...input.matchAll(numeric)].map(m=>m.index!);
        if(!breaks.length)parts=input.split(/^[ \t]*(?:-{3,}|={3,})[ \t]*$/m);
        else {
            const intro=input.slice(0,breaks[0]).trim();
            parts=breaks.map((start,i)=>{
                const body=input.slice(start,breaks[i+1]??input.length).trim();
                return intro?body+"\n\n"+intro:body;
            });
        }
    }
    return parts.map(s=>s.trim()).filter(Boolean).map((prompt,i)=>{
        const first=prompt.split("\n")[0].replace(/^#+\s*/,"").trim();
        const seconds=(/(?:时长|生成|片长|长度|持续)[ \t：:]*(\d+)[ \t]*(?:秒|s\b)/i.exec(prompt)??/(?:^|[（(【[\s|｜])(\d+)\s*(?:秒|s\b)/i.exec(first))?.[1];
        const ratio=/(?:^|[^\d:：])(16[:：]9|9[:：]16|1[:：]1|4[:：]3|3[:：]4|21[:：]9)(?![\d:：])/.exec(prompt)?.[1]?.replace("：",":");
        const size=ratio && ({"16:9":"1280x720","9:16":"720x1280","1:1":"1024x1024","4:3":"1024x768","3:4":"768x1024","21:9":"1680x720"} as Record<string,string>)[ratio];
        const vquality=/(?:^|\D)(480|720|1080)p/i.exec(prompt)?.[1];
        const title=first.match(heading)?.length?first:"分镜 "+String(i+1).padStart(2,"0");
        return { title, prompt, ...(Number(seconds)>0?{seconds}:{}), ...(size?{size}:{}), ...(vquality?{vquality}:{}) };
    });
}
