import { officeUI } from "./office-ui.js";
import { clearNodeClipboard, openViewer } from "./viewer.js";
const $ = id => document.getElementById(id);
if(navigator.windowControlsOverlay?.visible || /\bElectron\//.test(navigator.userAgent))document.documentElement.classList.add("native");
const icons = {
    budget:"M3 5h15v14H3z M18 10h3v5h-7a2.5 2.5 0 0 1 0-5z M3 5l12-3v3",
    costs:"M4 3h16v18l-4-2-4 2-4-2-4 2z M8 8h8M8 12h5",
    models:"M5 4v16M12 4v16M19 4v16 M3 8h4v3H3zM10 14h4v3h-4zM17 6h4v3h-4z",
    library:"M2 7h8l2-3h10v16H2z M2 10h20",
    boards:"M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 15l5-5 6 6 3-3 4 4 M17 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    devices:"M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2 M12 17v4 M8 21h8",
    logs:"M3 12a9 9 0 1 0 2-5.5L3 9 M3 4v5h5 M12 7v5l3 2",
    key:"M21 8a6 6 0 1 1-12 0 6 6 0 1 1 12 0 M10 12l-8 8h5v-3h3v-2l2-2 M16 7h.01",
    add:"M12 5v14M5 12h14", close:"M6 6l12 12M18 6 6 18", right:"m9 6 6 6-6 6",
    logout:"M10 4H4v16h6 M9 12h12m-5-5 5 5-5 5",
    refresh:"M3 11a9 9 0 0 1 15-6l3 4 M21 4v5h-5 M21 13a9 9 0 0 1-15 6l-3-4 M3 20v-5h5",
    copy:"M9 9h12v12H9z M15 6V3H3v12h3", zoom:"M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6",
    minus:"M5 12h14",
    find:"M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0M16.5 16.5 21 21",
    inbox:"M4 16c2-3 2-4 2-7a6 6 0 0 1 12 0c0 3 0 4 2 7q1 1.5-8 1.5T4 16M10 20q2 2 4 0M12 2v2",
    settings:"m9 3 1-1h4l1 3 2 1 3-.4 2 4-2 2v2l1.5 1.5-2 3.7-2.6-.3-2 1.1-1 2h-4l-.9-2-2-1.1-2.5.3-2-3.7L4 13v-2L2 9.6l2-4 3 .4 2-1Zm6.5 9a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0",
    person:"M15.6 6.8a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 1 1 7.2 0M5.7 19c0-6.8 12.6-6.8 12.6 0q0 2-6.3 2t-6.3-2",
    arrow:"M6 18 18 6M9 6h9v9Z",
    bolt:"m14 2-9 11h6l-1 9 9-11h-6Z",
    calendar:"M3 5h18v16H3ZM7 3v4m10-4v4M3 10h18M7 14h.2m4.8 0h.2m4.8 0h.2M7 17.5h.2m4.8 0h.2",
    done:"m10 3 9 2a2 2 0 0 1 1.5 2.5L18 17a2 2 0 0 1-2.5 1.5l-8-2A2 2 0 0 1 6 14l2-9a2 2 0 0 1 2-2M3 10v8a3 3 0 0 0 3 3h7",
    alert:"M15 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0M8 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M22 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M6 9l-2 3m14-3 2 3m-10 7h4",
    video:"M3 6q0-2 2-2h8q2 0 2 2v9H3ZM18 9l4-3v9l-4-3zM3 19h17",
    down:"M6 9l6 6 6-6", download:"M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    pulse:"M2 12h5l3-9 4 18 3-9h5",
    trend:"M3 18l6-7 4 3 8-9m-7 0h7v7",
    network:"M2 8a15 15 0 0 1 20 0M5 12a11 11 0 0 1 14 0m-11 4a6 6 0 0 1 8 0m-4 4h.01",
};
const solid = new Set(["find","inbox","settings","arrow","bolt","done","alert","person","video"]);
const icon = (k,size=18) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${solid.has(k)?"currentColor":"none"}" fill-rule="evenodd" stroke="currentColor" stroke-width="${k==="find"?1.4:1.9}" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[k]}"/></svg>`;
const avatar = '<svg viewBox="0 0 32 32" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M10 6h12l2 4H8zM6 14h20l2 4H4zm3 8h14l-2 4H11z"/></svg>';
const esc = s => String(s ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const button = (action,label,id="",style="link",picture="") => `<button class="${style}" data-act="${action}" data-id="${esc(id)}" type="button">${picture ? icon(picture,16) : ""}${label}</button>`;
const when = t => t ? new Date(t).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}) : "—";
const pages = {
    home: ["团队概览","","搜索成员或设备"],
    costs: ["生成任务","按成员、模型和通道核对费用","搜索任务、模型或成员"],
    team: ["成员与授权","每台设备使用一个激活码，按成员管理激活和连接状态","搜索成员、设备或尾号"],
    boards: ["团队文件","管理自用设备上的画布，查看团队共享内容","搜索画布或成员"],
    library: ["团队文件","为图片和视频设置别名，成员可在画布中引用原件","搜索素材名称或别名"],
    fees: ["费用","团队托管与历史记录"],
    budget: ["费用","","搜索成员名称"],
    settings: ["系统设置","管理主机与团队服务"],
    models: ["API配置","管理 API 通道、团队模型和价格同步","搜索模型 ID"],
    updates: ["桌面版更新","v1.3.2 起从 GitHub 检查更新。下方局域网发布供旧版首次升级使用。","搜索成员或版本"],
    logs: ["操作日志","查看主机管理操作与设备共享活动","搜索操作或姓名"],
};
const sections = {home:"首页",team:"团队",boards:"文件",costs:"任务",fees:"费用",models:"API配置"};
const preferences = {settings:"主机设置", updates:"桌面版更新", logs:"操作日志"};
let state, page="home", filter="", search="", session=sessionStorage.getItem("canvas-admin") || "";
let setup=false,lastUpdate="", disconnected=false;
const modal=$("modal");
const navItems = items => Object.entries(items).map(([key,title])=>button("page",title,key,"nav-link")).join("");
for (const el of document.querySelectorAll(".brand")) el.append($("brand").content.cloneNode(true));
document.querySelector("nav").innerHTML=navItems(sections);
for(const k of ["find","settings"])document.querySelector('[data-act="'+k+'"]').innerHTML=icon(k);
document.querySelector(".profile .avatar").innerHTML=avatar;
document.querySelector(".login-art .sheet-icons").innerHTML=icon("bolt")+icon("arrow");
const toast = text => { const bar=$("toast"); bar.textContent=text;bar.hidden=false;bar.getAnimations().forEach(a=>a.cancel());bar.animate([{opacity:1},{opacity:1,offset:.88},{opacity:0}],{duration:3600}).onfinish=()=>bar.hidden=true; };
const nativeLogin=window.adminLogin;
let rememberedUser="",loginView=0;
function signedOut(message=""){
    clearNodeClipboard();office.clear(true);refreshNumber++;closeMenus();disconnected=false;
    listObserver.disconnect();visibleList=undefined;resetList();
    $("search").value="";$("notice").replaceChildren();$("actions").replaceChildren();$("subnav").replaceChildren();
    watcher?.controller.abort();watcher=undefined;
    clearTimeout(reconnectTimer);clearTimeout(liveBoard?.retry);liveBoard=undefined;
    sessionStorage.removeItem("canvas-admin");session="";
    if(modal.open) modal.close();
    if($("calendar").open)$("calendar").close();
    if($("viewer").open) $("viewer").close();
    $("content").replaceChildren();$("login").hidden=false;$("app").hidden=true;$("login-error").textContent=message;
    state=undefined;page="home";filter=search="";$("signin").reset();
    $("username").textContent="";void showLogin(false);
}
function setMode(first) {
    loginView++;
    rememberedUser="";
    $("remember-label").hidden=true;
    $("remember-login").checked=false;
    $("show-password").disabled=false;
    setup = first;
    $("credentials").hidden=false;
    $("login-heading").textContent=first?"创建管理员账号":"登录团队管理后台";
    $("login-help").textContent=first?"首次使用，请设置本机管理后台的账号和密码。":"请输入你设置的管理员账号和密码。";
    $("submit").textContent=first?"创建账号并进入后台":"登录管理后台";
    $("submit").disabled=false;
    $("repeat-label").hidden=!first;
    const elements=$("signin").elements;
    elements.confirm.disabled=!first;
    elements.confirm.required=first;
    elements.password.autocomplete=first?"new-password":"current-password";
    elements.password.required=true;
    elements.password.placeholder=first?"设置登录密码":"输入登录密码";
    $("show-password").checked=false;
    elements.confirm.type=elements.password.type="password";
    elements.username.focus();
}
function syncSavedPassword(){
    const fields=$("signin").elements;
    const reuse=!setup&&!!rememberedUser&&$("remember-login").checked&&
        fields.username.value.trim()===rememberedUser&&!fields.password.value;
    fields.password.required=!reuse;
    fields.password.placeholder=setup?"设置登录密码":reuse?"已保存密码，点击登录即可":"输入登录密码";
    $("show-password").disabled=reuse;
    if(reuse){
        $("show-password").checked=false;
        fields.password.type="password";
    }
    if(rememberedUser)$("login-help").textContent=reuse?"取消勾选即可清除本机保存的账号和密码。":"请输入你设置的管理员账号和密码。";
    return reuse;
}
async function showLogin(first){
    setMode(first);
    if(!nativeLogin)return;
    const view=loginView;
    const saved=await nativeLogin.status().catch(()=>null);
    if(view!==loginView||session||$("login").hidden||!saved?.available)return;
    $("remember-label").hidden=false;
    if(first||!saved.username)return;
    const fields=$("signin").elements;
    rememberedUser=saved.username;
    if(!fields.username.value&&!fields.password.value)fields.username.value=rememberedUser;
    $("remember-login").checked=true;
    if(syncSavedPassword())$("submit").focus();
}
async function api(path="",body,method=body?"POST":"GET"){
    const r=await fetch("/manage"+path,{method,headers:{Authorization:"Session "+session,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,cache:"no-store",redirect:"error"});
    const data=await r.json().catch(()=>({}));
    if(r.status===401&&path!=="/login"){signedOut();throw new Error("登录已失效，请重新登录。");}
    if(r.status===409&&path==="/setup")setMode(false);
    if(!r.ok)throw new Error(data.message||data.error?.message||data.error||"操作未完成，请刷新后重试。");
    return data;
}
async function attempt(fn){
    try{await fn();}catch(e){
        const message=e instanceof TypeError?"无法连接本机后台，请重新启动管理后台。":e.message;
        if(modal.open&&$("form-error"))$("form-error").textContent=message;
        else if(!$("login").hidden)$("login-error").textContent=message;else toast(message);
    }
}
function saveSession(result){
    session=result.session;sessionStorage.setItem("canvas-admin",session);
}
async function login(auth){
    $("login-error").textContent="";
    if(setup&&auth.password!==auth.confirm)throw new Error("两次输入的密码不一致。");
    const result=nativeLogin?await nativeLogin.login({...auth,first:setup,
        saved:syncSavedPassword(),remember:$("remember-login").checked}):await api(setup?"/setup":"/login",auth);
    if(result.error){
        if(result.expired||result.conflict){$("signin").reset();await showLogin(false);}
        throw new Error(result.error);
    }
    saveSession(result);$("signin").reset();setMode(false);await refresh();
    if(result.warning)toast(result.warning);
}
let watcher, reconnectTimer, liveBoard, refreshNumber=0;
function reportLive(live){
    const when=new Date(live.updated||Date.now()).toLocaleTimeString("zh-CN",{hour12:false});
    live.view.report(disconnected?"连接中断 · 正在重连":"实时查看 · "+when,disconnected);
}
async function openLiveViewer(id){
    const active=session, entry=state.snapshots.find(b=>b.id===id);
    if(!entry || entry.damaged)return;
    const graph=await api("/snapshots/"+id);
    if(!session || session!==active || $("viewer").open)return;
    const live={id,updated:entry.updated};
    live.view=openViewer(graph,icon,{live:true,updated:entry.updated,editable:entry.editable&&!disconnected,opened:entry.opened,
        submit:async(action,revision)=>{
            if(session!==active||liveBoard!==live||disconnected)throw Error("连接已中断，请等待重新连接。");
            try{
                return await api("/board-edit/"+id,{action,revision});
            }finally{
                if(session===active&&!disconnected)void attempt(refresh);
            }
        },onClose(){
        clearTimeout(live.retry);
        if(liveBoard===live)liveBoard=undefined;
    }});
    liveBoard=live;
    void syncLiveViewer();
}
async function syncLiveViewer(){
    const live=liveBoard;
    if(!live||live.busy||!$("viewer").open)return;
    live.busy=true;
    clearTimeout(live.retry);
    try{
        while(liveBoard===live && session && $("viewer").open){
            const entry=state.snapshots.find(b=>b.id===live.id);
            if(!entry){live.view.close();break;}
            live.view.access(entry.editable&&!disconnected&&!entry.damaged,entry.opened);
            if(entry.damaged){live.view.report("最新版本无法读取",true);break;}
            if(entry.updated===live.updated){reportLive(live);break;}
            const graph=await api("/snapshots/"+live.id);
            if(liveBoard!==live || !$("viewer").open || !session)return;
            if(entry.updated!==state.snapshots.find(b=>b.id===live.id)?.updated)continue;
            live.view.update(graph,entry.updated);
            live.updated=entry.updated;
        }
    }catch{
        if(liveBoard===live && $("viewer").open && session){
            live.view.report("更新失败 · 正在重试",true);
            live.retry=setTimeout(()=>void syncLiveViewer(),3000);
        }
    }finally{live.busy=false;}
}
function watchDashboard(){
    if(watcher?.session===session)return;
    clearTimeout(reconnectTimer);
    watcher?.controller.abort();
    const controller=new AbortController();
    watcher={session,controller};
    void (async()=>{
        const reply=await fetch("/manage/changes",{signal:controller.signal,headers:{Authorization:"Session "+session},cache:"no-store"});
        if(controller.signal.aborted)return;
        if(reply.status===401){signedOut("登录已失效，请重新登录。");return;}
        if(!reply.ok)return;
        const reader=reply.body.getReader();
        const decoder=new TextDecoder();
        while(!controller.signal.aborted){
            const part=await reader.read();
            if(part.done)break;
            // A new stream starts with 0. Catch changes made between the last read and subscription.
            if(!controller.signal.aborted && /[01]/.test(decoder.decode(part.value)))await refresh();
        }
    })().catch(()=>{}).finally(()=>{
        if(watcher?.controller!==controller)return;
        watcher=undefined;
        if(!controller.signal.aborted&&session&&state){
            controller.abort();
            disconnected=true;
            showNotice();
            if(liveBoard){liveBoard.view.access(false,false);reportLive(liveBoard);}
            clearTimeout(reconnectTimer);
            reconnectTimer=setTimeout(()=>{if(session&&state)watchDashboard();},3000);
        }
    });
}
function showNotice(){
    const message = disconnected?"实时连接已断开":state.logError?"操作日志写入失败，请检查主机磁盘":state.notice||"";
    $("notice").hidden=!message;
    $("notice").innerHTML=esc(message)+(disconnected?button("refresh","重新连接"):state.logError?"":button("network","网络设置"));
}
async function refresh(){
    const seq=++refreshNumber, target=page;
    const [data]=await Promise.all([api(),office.supports(target)?office.load(target,seq):null]);
    if(!session||seq!==refreshNumber||page!==target)return;
    state=data;
    disconnected=false;
    watchDashboard();
    void syncLiveViewer();
    $("username").textContent=state.username;
    document.querySelector(".profile").title=state.username+" · 管理员";
    $("login").hidden=true;$("app").hidden=false;
    lastUpdate=new Date().toLocaleTimeString("zh-CN",{hour12:false});
    showNotice();
    render();
}
function go(target,selected="",query="",filters={}){
    if(!Object.hasOwn(pages,target))return;
    refreshNumber++;
    closeMenus();
    listObserver.disconnect();visibleList=undefined;resetList();
    page=target;filter=selected;search=query;
    $("search").value=search;
    office.clear(false,filters);
    render();
    window.scrollTo(0,0);
    void attempt(refresh);
}
// Keep the current page across live updates. New filters start at the first row.
let offset=0;
let visibleList;
const listObserver=new ResizeObserver(()=>paintList());
function listing(items,template,grid=false,after){
    listObserver.disconnect();
    const collection={items,template,grid,after};
    visibleList=collection;
    queueMicrotask(()=>{
        if(collection!==visibleList||!$("listing"))return;
        listObserver.observe($("listing"));
        paintList();
    });
    return `<div class="listing${grid==="models"?" model-grid":grid?" gallery":""}" id="listing">
        <div id="records"></div>
        <div class="paging" id="paging" hidden>
            <small id="counter" aria-live="polite"></small>
            <button type="button" data-act="prev" aria-label="上一页">${icon("right",15)}</button>
            <button type="button" data-act="next" aria-label="下一页">${icon("right",15)}</button>
        </div>
    </div>`;
}
function paintList(){
    const box=$("listing");
    if(!box||!visibleList)return;
    const {items,template,grid,after}=visibleList;
    const css=getComputedStyle(box);
    const height=box.clientHeight;
    if(!height)return;
    const row=parseFloat(css.getPropertyValue("--row-height"));
    const head=grid?0:parseFloat(css.getPropertyValue("--head-height"));
    // Give model names a wider cell than a file thumbnail. The CSS grid and the
    // pager share a column count, so changing the window size never clips a row.
    const columns=grid==="models"
        ? Math.max(1,Math.min(6,Math.floor((box.clientWidth-16)/parseFloat(css.getPropertyValue("--model-width")))))
        : grid?Math.max(1,Math.floor((box.clientWidth-20)/206)):1;
    const footer=parseFloat(css.getPropertyValue("--footer-height"));
    const capacity=available=>columns*Math.max(1,Math.floor((available-head-1)/row));
    const paged=items.length>capacity(height);
    const size=capacity(height-(paged?footer:0));
    offset=Math.floor(Math.min(offset,items.length-1)/size)*size;
    if(visibleList.size===size&&visibleList.start===offset&&visibleList.columns===columns)return;
    Object.assign(visibleList,{size,start:offset,columns});
    const records=$("records");
    if(grid)box.style.setProperty("--cols",columns);
    records.innerHTML=template(items.slice(offset,offset+size));
    $("paging").hidden=!paged;
    $("counter").textContent=(offset+1)+" – "+Math.min(offset+size,items.length)+" / "+items.length;
    $("paging").querySelector('[data-act="prev"]').disabled=offset===0;
    $("paging").querySelector('[data-act="next"]').disabled=offset+size>=items.length;
    for(const el of records.querySelectorAll(".inline-copy"))el.title="复制激活码";
    for(const el of records.querySelectorAll("td"))if(!el.title&&el.scrollWidth>el.clientWidth)el.title=el.innerText;
    after?.();
}
function resetList(){offset=0;}
function table(head,rows){
    return listing(rows,items=>`<table><thead><tr>${head.map(v=>"<th>"+v+"</th>").join("")}</tr></thead><tbody>${items.join("")}</tbody></table>`);
}
const empty=(pic,title,note,action="")=>`<div class="empty"><span class="badge">${icon(pic,28)}</span><b>${title}</b><p>${note}</p>${action}</div>`;
const tag=(title,style="")=>`<span class="tag ${style}">${title}</span>`;
function card(title,body,action=""){
    return `<section class="card"><div class="bar"><h2>${title}</h2>${action}</div>${body}</section>`;
}
const has = value=>String(value).toLowerCase().includes(search.trim().toLowerCase());
const select = (id,entries,selected,label)=>`<select id="${id}" aria-label="${label}">${entries.map(([key,name])=>`<option value="${esc(key)}" ${key===selected?"selected":""}>${esc(name)}</option>`).join("")}</select>`;
const refreshButton=()=>button("refresh","刷新","","secondary","refresh");
function boardList(){
    const all=new Map([...state.members.map(m=>[m.id,m.name+" · "+m.device]),...state.snapshots.map(s=>[s.owner,s.author])]);
    const picker=select("filter",[["","全部成员"],...all],filter,"按成员筛选画布");
    const items=state.snapshots.filter(s=>(!filter||s.owner===filter)&&has([s.title,s.author,s.id].join(" ")));
    const rows=items.map(b=>`<tr>
        <td><b class="cut" title="${esc(b.title)}">${esc(b.title)}</b></td><td>${esc(b.author)}</td>
        <td>${b.damaged?tag("无法读取","warn"):esc(b.count??0)+" 个节点"+(b.editable?(b.opened?" · 当前打开":" · 可编辑"):b.personal?" · 设备同步":b.prompts?" · 含提示词":"")}</td>
        <td>${when(b.updated)}</td><td>${b.damaged?"":button("view",b.editable?"编辑":"查看",b.id)}
        ${button("office-history","历史",b.id)+button("withdraw","撤回",b.id,"danger")}</td></tr>`);
    return card("共享画布 · "+items.length,rows.length?table(["画布名称","成员","内容","更新时间","操作"],rows):
        empty("boards",filter||search?"没有匹配的画布":"还没有共享画布","设备激活后，打开并共享的画布会显示在这里。"),picker);
}
function teamList(){
    const bound=new Map(state.members.map(m=>[m.codeId,m]));
    const online=new Map(state.devices.map(d=>[d.id,d]));
    const status={pending:"待兑换",off:"已停用",expired:"已过期",online:"在线",offline:"离线"};
    const selected=state.codes.find(c=>c.id===filter);
    const rows=[];
    for(const c of state.codes){
        const m=bound.get(c.id), live=m&&online.get(m.id);
        const type=!c.active?"off":c.expires && c.expires<=Date.now()?"expired":!c.bound?"pending":live?"online":"offline";
        if((selected?c.id!==filter:filter&&type!==filter)||!has([c.label,c.device,c.suffix,c.id,m?.id,m?.name].join(" ")))continue;
        const n=m?state.snapshots.filter(s=>s.owner===m.id).length:0;
        rows.push(`<tr><td><b class="cut" title="${esc(c.label)}">${esc(c.label)}</b><small>${c.device?"设备码 "+esc(c.device.toUpperCase()):"未绑定设备"}</small></td>
            <td>${tag(status[type],type==="online"?"":type==="pending"?"warn":"mute")}</td>
            <td>${c.cloud?"C75":"75"}-••••-${esc(c.suffix)}${c.active&&type!=="expired"?button("copy-code",'<span class="sr-only">复制激活码</span>',c.id,"inline-copy","copy"):""}
                <small>${c.cloud?"云端 · "+(c.expires?new Date(c.expires).toLocaleDateString("zh-CN")+" 到期":"长期"):"局域网"}</small></td>
            <td>${esc(live?.version||m?.version||"—")}</td><td>${m?button("by-member",n+" 张",m.id):"—"}${m?.active?button("personal-device",m.personal?"自用中":"设为自用",m.id,m.personal?"personal-on":""):""}</td>
            <td>${when(c.redeemed)}${c.seen?"<small>验证 "+when(c.seen)+"</small>":""}</td>
            <td class="member-actions">${button(c.active?"disable":"enable",c.active?"停用":"启用",c.id)}${c.cloud?button("cloud-edit","编辑",c.id):""}${c.bound?button("unbind","解绑",c.id):""}${button("member-delete","删除",c.id,"danger")}</td></tr>`);
    }
    const picker=select("filter",[["","全部状态"],...(selected?[[selected.id,selected.label]]:[]),...Object.entries(status)],filter,"授权状态");
    return card("成员列表 · "+rows.length,rows.length?table(["成员 / 设备","状态","激活码","版本","共享画布","激活时间","操作"],rows):
        empty("key",search||filter?"未找到匹配成员":"还没有成员","生成激活码，复制给成员在画布启动页激活。"),picker)+
        '<p class="code-note">在线状态表示已连接管理主机。云端设备每 5 分钟验证，超过 72 小时无法验证时只能查看和导出。停用或删除在设备下次成功验证时生效。</p>';
}
function settingRow(pic,name,detail,action){
    return `<div class="setting-row"><span class="tile">${icon(pic)}</span><div><b>${name}</b><small>${detail}</small></div>${action}</div>`;
}
function host(){
    return card("主机信息",
        settingRow("network","办公网络",esc(state.address||"仅本机使用"),button("network","设置网卡","","secondary"))+
        settingRow("devices","Canvas 75 · "+esc(state.version),"上次刷新 "+esc(lastUpdate),refreshButton()));
}
function updates(){
    const {ready,active}=state.desktop||{};
    const publish=ready&&(!active||ready.localeCompare(active,"en",{numeric:true})>0);
    const online=new Map(state.devices.map(d=>[d.id,d]));
    const rows=state.members.flatMap(m=>{
        const live=online.get(m.id), v=live?.version||m.version||"";
        if(!has([m.name,m.device,v].join(" ")))return [];
        return [`<tr><td>${esc(m.name)}<small>${esc(m.device)}</small></td><td>${esc(v||"待上报")}</td>
            <td>${!m.active?tag("停用","mute"):live?tag("在线"):tag("离线","mute")}</td>
            <td>${live?button("notify","提醒更新",m.id):"—"}</td></tr>`];
    });
    const controls=state.devices.length?button("notify","提醒所有在线设备","","secondary","inbox"):"";
    return card("局域网发布 · 供旧版升级",settingRow("devices","局域网已发布 "+esc(active||"暂无"),"本机安装包 "+esc(ready||"暂无"),
        publish?button("publish","发布 "+esc(ready),ready,"primary"):""))+
        card("设备版本",rows.length?table(["成员 / 设备","客户端版本","状态","操作"],rows):empty("devices","没有匹配的设备","激活后的设备将在这里上报版本。"),controls);
}
function logs(){
    const rows=state.events.filter(e=>has(e.action+" "+e.actor)).map(e=>
        `<tr><td>${new Date(e.time).toLocaleString("zh-CN")}</td><td>${esc(e.actor)}</td><td>${esc(e.action)}</td></tr>`);
    return card("团队活动 · "+rows.length,rows.length?table(["时间","操作人","操作内容"],rows):empty("logs","暂无匹配记录","管理操作和设备活动会显示在这里。"),refreshButton());
}
function renderContent(){
    if(office.supports(page))return office.render(page);
    $("content").innerHTML=({boards:boardList,team:teamList,settings:host,updates,logs})[page]();
    if($("filter"))$("filter").onchange=e=>{filter=e.target.value;resetList();renderContent();};
}
function render(){
    const [title,description,placeholder]=pages[page];
    const home=page==="home", prefs=Object.hasOwn(preferences,page);
    $("app").dataset.page=page;
    $("title").textContent=title;$("caption").textContent=description;
    $("title").title=description;
    $("finder").hidden=!placeholder;
    $("search").placeholder=placeholder||"";
    $("search").setAttribute("aria-label",placeholder||"搜索");
    $("actions").innerHTML=["team","home"].includes(page)?button("issue","生成激活码","","primary","add"):"";
    if(page==="team" && state.cloud)$("actions").insertAdjacentHTML("afterbegin",button("cloud-sync","同步授权","","secondary"));
    const tabs=prefs?preferences:["boards","library"].includes(page)?{boards:"共享画布",library:"团队素材"}:
        ["fees","budget"].includes(page)?{fees:"消耗分析",budget:"成员额度"}:null;
    $("subnav").innerHTML=tabs?navItems(tabs):"";
    for(const b of document.querySelectorAll(".nav-link")){
        const target=b.closest("nav")?({library:"boards",budget:"fees"}[page]||page):page;
        if(b.dataset.id===target)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");
    }
    document.querySelector('[data-act="settings"]').classList.toggle("active",prefs);
    if(home&&search&&$("finder").contains(document.activeElement))showResults();
    renderContent();
}
function closeMenus(){
    for(const id of ["popover","matches"]){$(id).hidden=true;$(id).replaceChildren();}
    for(const b of document.querySelectorAll(".tools [aria-expanded]"))b.setAttribute("aria-expanded","false");
}
function showResults(){
    $("matches").hidden=true;
    if(!state||page!=="home"||!search.trim())return;
    const matches=state.codes.filter(c=>has([c.id,c.label,c.suffix,c.device].join(" ")));
    const list=matches.slice(0,8).map(c=>button("lookup",`<b>${esc(c.label)}</b><small>${esc(c.device||"未激活")} · ${esc(c.suffix)}</small>`,c.id,"menu-item","person"));
    $("matches").innerHTML=list.length?list.join(""):'<p>未找到匹配的成员</p>';
    $("matches").hidden=false;
}
function menu(k){
    const pop=$("popover"),trigger=document.querySelector('[data-act="'+k+'"]');
    const open=trigger.getAttribute("aria-expanded")==="true";
    closeMenus();
    if(open)return;
    trigger.setAttribute("aria-expanded","true");
    pop.innerHTML=button("account","修改账号和密码","","menu-item","key")+button("logout","退出登录","","menu-item","logout");
    pop.className="popover";
    pop.hidden=false;
}
$("search").oninput=e=>{
    search=e.target.value;resetList();
    if(page==="home")showResults();
    else renderContent();
};
$("search").onfocus=showResults;
$("search").onkeydown=e=>{
    if(e.isComposing||page!=="home")return;
    if(e.key==="Enter"&&search.trim())go("team","",search);
    if(e.key==="ArrowDown"){$("matches").querySelector("button")?.focus();e.preventDefault();}
};
document.addEventListener("keydown",event=>{
    if(event.key==="Escape")closeMenus();
});
document.addEventListener("focusin",event=>{
    if(!event.target.closest("#finder,.tools"))closeMenus();
    else if(event.target.closest("#finder"))$("popover").hidden=true;
    else $("matches").hidden=true;
});
function form(title,html,confirm,save){
    modal.innerHTML=`<form><div class="bar"><h2 id="modal-title">${title}</h2>${button("close",'<span aria-label="关闭">'+icon("close")+"</span>","","icon-btn")}</div>
        <div class="body">${html}<p id="form-error" class="danger" role="alert"></p><div class="actions">${button("close","取消","","secondary")}<button class="primary">${confirm}</button></div></div></form>`;
    modal.querySelector("form").onsubmit=e=>{
        e.preventDefault();const data=new FormData(e.target);const submit=e.submitter;
        if(submit)submit.disabled=true;
        void attempt(async()=>{await save(data);if(e.target.isConnected)modal.close();if(session)await refresh();}).finally(()=>{if(submit)submit.disabled=false;});
    };
    modal.showModal();
}
function network(){
    form("办公网络设置",`<label>主机网卡<select name="address"><option value="">仅本机使用</option>${state.networks.map(n=>`<option ${state.address===n.address?"selected":""} value="${esc(n.address)}">${esc(n.label)} · ${esc(n.address)}</option>`).join("")}</select></label>
        <p>只选择可信办公网络。更换 IP 后请重新复制激活码给使用者，原网卡上的连接会断开。管理员页面始终只在本机开放。</p>`,
        "保存设置",async data=>{await api("/network",{address:data.get("address")});toast("网络设置已更新");});
}
const office=officeUI({ $,api,form,toast,button,tag,table,empty,card,esc,when,icon,attempt,refresh,go,select,has,listing,resetList,
    state:()=>state, session:()=>session, current:()=>page, seq:()=>refreshNumber });
async function action(k,id){
    if(k==="profile")return menu(k);
    if(k==="prev"||k==="next"){
        if(!visibleList?.size)return;
        offset=Math.max(0,offset+visibleList.size*(k==="prev"?-1:1));
        return paintList();
    }
    closeMenus();
    if(k==="settings")return go("settings");
    if(k==="find"){$("search").focus();showResults();return;}
    if(k==="lookup")return go("team",id);
    if(k.startsWith("office-"))return office.action(k.slice(7),id);
    if(k==="page")go(id);
    if(k==="by-member")go("boards",id);
    if(k==="refresh"){await refresh();toast("已刷新");}
    if(k==="logout"){await api("/logout",{});signedOut();}
    if(k==="account")form("修改管理员账号和密码",`
        <label>管理员账号<input name="username" value="${esc(state.username)}" autocomplete="username" required lang="en" autocapitalize="none" autocorrect="off" spellcheck="false" pattern="[A-Za-z]+" title="账号仅支持英文字母 A–Z 和 a–z" placeholder="仅限英文字母"></label>
        <label>当前密码<input name="current" autocomplete="current-password" type="password" required></label>
        <label>新密码<input name="password" autocomplete="new-password" type="password" required></label>
        <label>确认新密码<input name="confirm" autocomplete="new-password" type="password" required></label>
        <p>保存后，其他已登录的后台页面需要重新登录。</p>`,"保存修改",async data=>{
            if(data.get("password")!==data.get("confirm"))throw new Error("两次输入的密码不一致。");
            saveSession(await api("/account",Object.fromEntries(data)));
            const cleared=await nativeLogin?.forget().catch(()=>null);
            toast(nativeLogin&&!cleared?.ok?"管理员账号已更新，旧密码已失效，但本机保存记录未能清除。":"管理员账号已更新");
        });
    if(k==="network")network();
    if(k==="close")modal.close();
    if(k==="cloud-sync"){await api("/codes",{action:"sync"});await refresh();toast("已同步云端授权");}
    if(k==="issue"||k==="cloud-edit"){
        const row=k==="cloud-edit"?state.codes.find(c=>c.id===id):undefined;
        const end=row?.expires?new Date(row.expires-new Date(row.expires).getTimezoneOffset()*60000).toISOString().slice(0,16):"";
        form(row?"编辑云端授权":"生成画布激活码",
            '<label>成员名称或备注<input autofocus name="label" required value="'+esc(row?.label||"")+'" placeholder="例如，剪辑组小陈"></label>'+
            (row?"":'<label>激活方式<select name="source">'+(state.cloud?'<option value="cloud">云端激活 · 可以异地兑换</option>':"")+'<option value="lan">局域网激活 · 在办公室兑换</option></select></label>')+
            '<div id="cloud-fields"><label>到期时间（留空长期有效）<input type="datetime-local" name="end" value="'+end+'"></label>'+
            '<p>云端保存成员名、授权状态、设备标识、版本和验证时间。异地可以激活和编辑，生成需要连接管理主机。</p></div>'+
            '<p>请将完整激活码发给员工。首次激活会自动绑定设备，设备码可在成员列表核对。</p>', row?"保存":"生成",async data=>{
                const cloud=!!row||data.get("source")==="cloud";
                const expires=cloud&&data.get("end")?new Date(data.get("end")).getTime():null;
                await api("/codes",{action:row?"edit":"create",id:row?.id,label:data.get("label"),cloud,expires});
                if(!row){filter=search=$("search").value="";resetList();if(page!=="team")go("team","pending");}
                toast(row?"授权已更新":"已生成，等待兑换");
            });
        const source=modal.querySelector('[name="source"]');
        if(source){source.onchange=()=>{$("cloud-fields").hidden=source.value!=="cloud";};source.onchange();}
    }
    if(k==="member-delete"){
        const row=state.codes.find(c=>c.id===id);
        if(!row){toast("该成员已不在列表中");return;}
        const expected={label:row.label,device:row.device||"",redeemed:row.redeemed??null};
        const device=row.device?"设备码 "+row.device.toUpperCase():"未绑定设备";
        const scope=row.cloud?"云端":"局域网";
        const effect=row.bound?"关联设备下次验证时将无法继续使用此授权。":"这枚激活码将无法再兑换。";
        form("删除成员",`<div class="member-identity"><b>${esc(row.label)}</b>
            <small>${scope}授权 · ${esc(device)} · 激活码尾号 ${esc(row.suffix)}</small></div>
            <p>删除后将永久撤销该成员的${scope}激活码。${effect}</p>
            <p>保留已有画布、素材和历史费用记录。删除后如需重新加入，须使用新激活码。</p>`,
            "确认删除",async()=>{
                await api("/codes",{action:"delete",id,expected});
                if(filter===id){filter="";resetList();}
                toast("已删除成员并撤销激活码");
            });
        modal.querySelector("button.primary").classList.add("delete-member");
    }
    if(k==="copy-code"){
        const {value}=await api("/codes",{action:"copy",id});
        try{await navigator.clipboard.writeText(value);toast("已复制，请粘贴到画布启动页。");}
        catch{form("手动复制激活码",`<label>完整激活码<input readonly autofocus value="${esc(value)}"></label>`,"完成",async()=>{});modal.querySelector("input").select();}
    }
    if(["unbind","enable","disable"].includes(k)){
        const title={unbind:"解除设备绑定",enable:"启用激活码",disable:"停用激活码"}[k];
        const text={unbind:"原电脑需要重新激活。此码可以重新兑换。",enable:"允许使用此码激活画布。",disable:"新版在线桌面将被停用。离线设备会在重新连接时收到指令。"}[k];
        form(title,"<p>"+esc(state.codes.find(c=>c.id===id).label)+" · "+text+"</p><p>不会删除画布或素材。</p>","确认",async()=>{await api("/codes",{action:k,id});toast("已更新授权状态");});
    }
    if(k==="notify"){const {count}=await api("/notify",{id});toast(count?"已向在线客户端发送检查更新提醒":"当前没有可通知的设备");}
    if(k==="publish")form("发布桌面版 "+esc(id),"<p>将本机已签名的安装包提供给局域网中已激活的设备。不会强制关闭正在工作的画布。</p>","确认发布",async()=>{
        await api("/publish-desktop",{version:id});toast("桌面版已发布");
    });
    if(k==="personal-device"){
        const m=state.members.find(v=>v.id===id);
        if(!m?.active)return;
        const name=esc(m.name)+" · "+esc(m.device);
        form(m.personal?"取消自用设备":"设为自用设备",
            "<p>"+name+"</p><p>"+(m.personal?
                "关闭后台下发的自用模式。设备本地单独开启的同步和已保存的历史版本会保留。":
                "仅为你本人使用的设备开启。联网后将同步当前工作区的全部画布、图片和提示词，并允许后台编辑和提交付费生成。设备会显示状态，可在托盘暂停。")+"</p>",
            m.personal?"取消自用":"确认是我的设备并开启",async()=>{
                await api("/personal-device",{id,on:!m.personal});
                toast(m.personal?"已取消自用设置":"已保存，支持此功能的设备联网后自动生效");
            });
    }
    if(k==="view")return openLiveViewer(id);
    if(k==="withdraw")form("撤回共享快照","<p>确认撤回「"+esc(state.snapshots.find(s=>s.id===id)?.title)+"」？同时清除主机上的历史快照，不影响成员本机作品。下次打开或保存时，若设备开启共享，画布会再次同步。</p>","确认撤回",async()=>{await api("/snapshots/"+id,null,"DELETE");toast("已撤回快照");});
}
modal.addEventListener("close",()=>modal.replaceChildren());
document.addEventListener("click",e=>{
    const btn=e.target.closest("[data-act]");
    if(!btn){if(!e.target.closest("#finder,.popover"))closeMenus();return;}
    void attempt(()=>action(btn.dataset.act,btn.dataset.id||""));
});
// Let IMEs finish composing before filtering, and keep the caret at the edit.
function filterUsername(event){
    const field=event.target;
    if(event.isComposing||!field.matches?.('input[name="username"]'))return;
    const original=field.value;
    const clean=original.replace(/[^A-Za-z]/g,"");
    if(clean===original)return;
    const caret=original.slice(0,field.selectionStart).replace(/[^A-Za-z]/g,"").length;
    field.value=clean;
    field.setSelectionRange(caret,caret);
}
document.addEventListener("input",filterUsername);
document.addEventListener("compositionend",filterUsername);
function onLoginInput(event){
    if(event.target.form===$("signin")&&!event.isComposing)syncSavedPassword();
}
document.addEventListener("input",onLoginInput);
document.addEventListener("compositionend",onLoginInput);
$("remember-login").onchange=async event=>{
    const box=event.target;
    if(!nativeLogin||box.checked||!rememberedUser)return;
    box.disabled=$("submit").disabled=true;
    const result=await nativeLogin.forget().catch(()=>null);
    if(result?.ok){
        rememberedUser="";
        $("login-help").textContent="已清除本机保存的账号和密码。";
        $("signin").elements.password.focus();
    }else{
        box.checked=true;
        $("login-error").textContent="未能清除保存的信息，请重试。";
    }
    syncSavedPassword();
    box.disabled=$("submit").disabled=false;
};
$("show-password").onchange=e=>{
    const type=e.target.checked?"text":"password";
    $("signin").elements.password.type=$("signin").elements.confirm.type=type;
};
$("signin").onsubmit=e=>{
    e.preventDefault();
    if($("submit").disabled)return;
    $("remember-login").disabled=$("submit").disabled=true;
    void attempt(()=>login(Object.fromEntries(new FormData(e.target)))).finally(()=>{
        $("remember-login").disabled=$("submit").disabled=false;
    });
};
if(location.hash)history.replaceState(null,"","/");
void attempt(async()=>{
    const auth=await api("/auth");
    if(auth.authenticated&&session){await refresh();return;}
    sessionStorage.removeItem("canvas-admin");session="";
    await showLogin(auth.setup);
});
