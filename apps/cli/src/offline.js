const $=id=>document.getElementById(id);
const stage=$("stage"), layer=$("canvas");
const get=async path=>{
    const r=await fetch("/__canvas75/offline/"+path, {cache:"no-store"});
    if(!r.ok)throw Error("无法读取完整作品，请检查本地文件和素材。");
    return r;
};
let active, nodes=[], scale=1, x=0, y=0, drag;
function draw(){
    layer.style.transform="translate("+x+"px,"+y+"px) scale("+scale+")";
    $("scale").textContent=Math.round(scale*100)+"%";
}
function fit(){
    if(!nodes.length)return;
    let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
    for(const n of nodes){
        l=Math.min(l,n.position.x);t=Math.min(t,n.position.y-30);
        r=Math.max(r,n.position.x+n.width);b=Math.max(b,n.position.y+n.height);
    }
    scale=Math.min((stage.clientWidth-100)/(r-l),(stage.clientHeight-130)/(b-t),1);
    x=(stage.clientWidth-(l+r)*scale)/2;
    y=(stage.clientHeight-(t+b)*scale)/2-20;
    draw();
}
function zoom(k,cx=stage.clientWidth/2,cy=stage.clientHeight/2){
    const next=scale*k;if(!Number.isFinite(next)||next<=0)return;
    x=cx-(cx-x)*k;y=cy-(cy-y)*k;
    scale=next;draw();
}
stage.onwheel=e=>{
    if(e.target.closest("p,video,audio"))return;
    e.preventDefault();
    const box=stage.getBoundingClientRect();
    zoom(Math.exp(-e.deltaY/600),e.clientX-box.left,e.clientY-box.top);
};
stage.onpointerdown=e=>{
    if(e.target.closest("video,audio,button,p")||e.button!==0)return;
    stage.setPointerCapture(e.pointerId);
    drag={dx:x-e.clientX,dy:y-e.clientY};
};
stage.onpointermove=e=>{if(drag){x=e.clientX+drag.dx;y=e.clientY+drag.dy;draw();}};
stage.onlostpointercapture=()=>{drag=null;};
$("plus").onclick=()=>zoom(1.2);
$("minus").onclick=()=>zoom(1/1.2);
$("fit").onclick=fit;
// 只读页在管理台恢复后回到原 URL。导出中延后切换，避免截断下载。
let exporting=false, checking=false, retryTimer, reloadPending=false, delay=4000;
function reloadWhenIdle(){
    reloadPending=true;
    clearTimeout(retryTimer);
    if(!exporting)location.reload();
}
async function reconnect(){
    if(checking || reloadPending)return;
    clearTimeout(retryTimer);
    checking=true;
    try{
        if(!exporting && (await (await get("reconnect")).json()).reload)reloadWhenIdle();
    }catch{ /* 管理台未启动时保留当前只读画面。 */ }
    finally{
        checking=false;
        if(!reloadPending){
            delay=Math.min(20000,delay*1.5);
            retryTimer=setTimeout(reconnect,delay);
        }
    }
}
$("connect").onclick=reloadWhenIdle;
window.addEventListener("online",reconnect);
retryTimer=setTimeout(reconnect,delay);
$("download").onclick=async()=>{
    const chosen=active;
    exporting=true;
    $("download").disabled=true;
    try{
        const blob=await (await get(chosen.id+".zip")).blob();
        const link=document.createElement("a");
        link.href=URL.createObjectURL(blob);
        link.download=chosen.title.replace(/[\\/:*?"<>|]/g,"_")+".zip";
        link.click();
        URL.revokeObjectURL(link.href);
    }catch(e){$("message").textContent=e.message;}
    finally{exporting=false;$("download").disabled=!active;if(reloadPending)reloadWhenIdle();}
};
function element(tag,text,parent){
    const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;
}
function render(doc){
    layer.replaceChildren();
    nodes=doc.nodes;
    const map=new Map(nodes.map(n=>[n.id,n]));
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    layer.append(svg);
    for(const edge of doc.connections){
        const a=map.get(edge.fromNodeId),b=map.get(edge.toNodeId);
        if(!a||!b)continue;
        const p=document.createElementNS(svg.namespaceURI,"path");
        const l=a.position.x+a.width, t=a.position.y+a.height/2, r=b.position.x, d=b.position.y+b.height/2, m=(r+l)/2;
        p.setAttribute("d","M"+l+","+t+" C"+m+","+t+" "+m+","+d+" "+r+","+d);
        p.setAttribute("fill","none");p.setAttribute("stroke","#aaa6a2");p.setAttribute("stroke-width","2");svg.append(p);
    }
    for(const n of nodes){
        const box=element("section","",layer),m=n.metadata||{};
        Object.assign(box.style,{left:n.position.x+"px",top:n.position.y+"px",width:n.width+"px",height:n.height+"px"});
        element("span",n.title,box);
        if(n.type==="group"){Object.assign(box.style,{background:"transparent",pointerEvents:"none",zIndex:-1});continue;}
        const kind=m.mediaKind||n.type;
        const slot=m.images?.find(i=>i.id===m.primaryImageId)||m.images?.[0];
        const key=slot?.storageKey||m.storageKey;
        const content=slot?.content||m.content||"";
        const url=key?"/api/assets/"+(kind==="image"?"images":"media")+"/"+encodeURIComponent(key):/^data:(image|video|audio)\//i.test(content)?content:null;
        if(["image","video","audio"].includes(kind)&&url){
            const media=element(kind==="image"?"img":kind,"",box);media.src=url;
            media.controls=true;media.preload="metadata";media.draggable=false;
            media.onerror=()=>{media.remove();element("p","本地素材缺失",box);};
        }else element("p",m.texts?.find(t=>t.id===m.primaryTextId)?.content||m.prompt||m.composerContent||content||n.title,box);
    }
    $("message").textContent=nodes.length?"":"这张画布还没有节点。";
    fit();
}
async function show(item,button){
    active=item;$("download").disabled=true;
    document.querySelectorAll("aside button").forEach(b=>b.setAttribute("aria-current",String(b===button)));
    $("message").textContent="正在读取…";
    try{
        const doc=await (await get(item.id)).json();
        if(active!==item)return;
        render(doc);$("download").disabled=false;
    }catch(e){if(active===item){layer.replaceChildren();$("message").textContent=e.message;}}
}
async function start(){
    draw();
    const rows=await (await get("projects")).json();
    if(!rows.length)$("message").textContent="本机暂无保存的画布。";
    for(const item of rows){
        const button=element("button",item.title,$("projects"));
        element("small",item.count+" 个节点 · "+new Date(item.updatedAt).toLocaleDateString(),button);
        button.onclick=()=>show(item,button);
    }
    $("projects").firstChild?.click();
}
void start().catch(()=>{$("message").textContent="未能读取本机画布。";});
