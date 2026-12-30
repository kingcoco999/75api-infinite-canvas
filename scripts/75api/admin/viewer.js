let copiedNode;
export function clearNodeClipboard(){copiedNode=undefined;}
const label={image:"图片",video:"视频",text:"文本",group:"分组",audio:"音频",other:"其他"};
const keyOf=node=>node.uid||node.kind+"-"+node.id;
const validImage=data=>typeof data==="string" && /^data:image\/(webp|png|jpeg);base64,[a-zA-Z0-9+/]+=*$/i.test(data);
async function clipboardImage(img){
    await img.decode();
    const w=img.naturalWidth,h=img.naturalHeight;
    if(!w||!h||w*h>48000000)throw Error("IMAGE_SIZE");
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    canvas.getContext("2d").drawImage(img,0,0);
    return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error("PNG")),"image/png"));
}
export function openViewer(snapshot,icon,options={}){
    const modal=document.querySelector("#viewer");
    const tag=(name,parent,value,cls)=>{
        const el=document.createElement(name);
        if(value!=null)el.textContent=String(value);
        if(cls)el.className=cls;
        parent.append(el);
        return el;
    };
    const button=(parent,text,pic,handler,cls="icon-btn")=>{
        const btn=tag("button",parent,null,cls);
        btn.type="button";btn.title=text;btn.setAttribute("aria-label",text);
        if(pic)btn.innerHTML=icon(pic,16);
        if(cls!=="icon-btn")btn.append(text);
        btn.onclick=handler;
        return btn;
    };
    const image=(node,parent)=>{
        if(!validImage(node.preview))return;
        const img=tag("img",parent);
        img.alt=node.title||"节点预览";
        img.draggable=false;
        img.src=node.preview;
        return img;
    };
    const svg=name=>document.createElementNS("http://www.w3.org/2000/svg",name);
    modal.replaceChildren();
    const bar=tag("div",modal,null,"bar");
    const heading=tag("h2",bar);
    const actions=tag("div",bar,null,"actions");
    const status=tag("span",actions,null,"board-status");
    const scene=tag("div",modal,null,"scene");
    const board=tag("div",scene);
    board.id="board";
    const world=tag("div",board);
    world.id="world";
    const detail=tag("aside",scene);
    detail.id="detail";
    const tools=tag("div",detail,null,"node-tools");
    const filter=tag("select",tools);
    filter.setAttribute("aria-label","筛选节点");
    for(const [v,t] of [["all","全部节点"],["image","图片"],["video","视频"],["prompt","含提示词"],["text","文本"]])tag("option",filter,t).value=v;
    const count=tag("small",tools);
    const prev=button(tools,"上一个节点","right",()=>step(-1));
    prev.classList.add("back-node");
    const next=button(tools,"下一个节点","right",()=>step(1));
    const pick=tag("select",detail,null,"node-pick");
    pick.setAttribute("aria-label","定位节点");
    const panel=tag("div",detail,null,"node-inspector");
    let data,selected,visible=[],elements=new Map(),x=0,y=0,k=1,extent,drag,manual=false,closed=false;
    const hasPrompt=n=>data.summary.prompts===true&&typeof n.prompt==="string"&&n.prompt.trim().length>0;
    let allowed=!!options.editable,opened=!!options.opened,sending=false,waiting,focusUid,draft,dragNode;
    const commands=tag("div",detail,null,"board-commands");
    const notice=tag("div",detail,null,"board-message");
    notice.setAttribute("role","status");
    const editor=tag("div",detail,null,"board-editor");
    editor.hidden=true;
    detail.prepend(commands,notice,editor);
    const canEdit=()=>allowed && !!options.submit && data?.summary.personal===true && !!data.summary.revision;
    const locked=()=>!canEdit()||sending||!!draft||waiting===data.summary.revision;
    const tell=(value,warning=false)=>{notice.textContent=value;notice.classList.toggle("problem",warning);};
    const tool=(row,name,fn,style="")=>button(row,name,null,fn,"board-act "+style);
    function chrome(){
        if(closed)return;
        const editable=canEdit();
        heading.textContent=data.author+" / "+data.summary.title+(editable?" · 远程编辑":" · 只读");
        board.classList.toggle("can-edit",editable&&!locked());
        commands.replaceChildren();
        if(editable){
            const row=tag("div",commands,null,"board-ready");
            tag("b",row,opened?"设备正在显示此画布":"设备在线");
            if(!opened)tool(row,"在设备打开",()=>send({op:"open"}),"focus");
            const add=tag("div",commands,null,"board-add");
            for(const kind of ["text","image","video"])tool(add,"＋ "+label[kind],()=>editForm(kind));
            if(copiedNode)tool(add,"粘贴节点",()=>editForm(copiedNode.kind,null,copiedNode),"mint");
            for(const btn of commands.querySelectorAll("button"))btn.disabled=locked();
        }
        if(draft){
            const stale=!editable||draft.revision!==data.summary.revision;
            draft.submit.disabled=stale||sending;
            draft.problem.textContent=stale?"画布已更新或暂时只读。草稿已保留，请复制后返回查看最新版本。":"";
            draft.cancel.disabled=sending;
        }
        for(const el of panel.querySelectorAll("[data-write]"))el.disabled=locked();
    }
    function access(editable,shown){
        if(allowed===!!editable&&opened===!!shown)return;
        allowed=!!editable;opened=!!shown;
        if(data){inspect(selected,false,true);chrome();}
    }
    function endForm(){
        draft=undefined;editor.hidden=true;editor.replaceChildren();
        tools.hidden=pick.hidden=panel.hidden=false;
        chrome();
    }
    async function send(action,revision=data.summary.revision){
        if(closed||!canEdit()||sending||waiting===revision||data.summary.revision!==revision){
            tell("画布已更新或设备忙，本次未提交。",true);return;
        }
        sending=true;tell("正在等待设备确认…");chrome();
        try{
            const reply=await options.submit(action,revision);
            if(closed)return;
            if(draft)endForm();
            if(action.op!=="open"&&action.op!=="generate")waiting=revision;
            if(reply.uid){
                focusUid=reply.uid;
                if(elements.has(focusUid)){filter.value="all";setOptions();inspect(focusUid,true);focusUid=undefined;}
            }
            tell(reply.message);
        }catch(err){
            const message=err instanceof TypeError?"连接中断，未能确认结果，请检查画布后再操作。":err.message;
            tell(message,true);
        }finally{
            sending=false;
            if(!closed)chrome();
        }
    }
    function editForm(kind,node,copy){
        if(locked())return;
        const src=node||copy,creating=!node;
        editor.replaceChildren();editor.hidden=false;
        tools.hidden=pick.hidden=panel.hidden=true;
        tag("h2",editor,creating?(copy?"粘贴":"新建")+label[kind]:"编辑节点");
        const field=(name,value,multi=false)=>{
            const caption=tag("label",editor,name);
            const field=tag(multi?"textarea":"input",caption);
            field.value=value||"";
            field.maxLength=multi?64000:256;
            if(multi)field.rows=7;
            return field;
        };
        const title=field("节点名称",src?.title||label[kind]);
        const content=kind==="text"?field("正文",src?.text,true):["image","video"].includes(kind)?field("提示词",src?.prompt,true):null;
        let picture=copy?.kind==="image"?copy.preview:undefined,reading=false;
        if(creating && kind==="image"){
            const area=tag("label",editor,"图片文件（可选，最大 4 MB）");
            const input=tag("input",area);input.type="file";input.accept="image/jpeg,image/png,image/webp";
            const preview=tag("img",editor);preview.hidden=!picture;if(picture)preview.src=picture;
            input.onchange=()=>{
                const file=input.files[0];if(!file)return;
                picture=undefined;preview.hidden=true;
                if(file.size>4194304||!["image/jpeg","image/png","image/webp"].includes(file.type)){
                    input.value="";tell("请选择 4 MB 以内的 PNG、JPEG 或 WebP 图片。",true);return;
                }
                const reader=new FileReader();reading=true;input.disabled=true;
                reader.onload=()=>{picture=reader.result;preview.src=picture;preview.hidden=false;};
                reader.onerror=()=>tell("无法读取图片，请重新选择。",true);
                reader.onloadend=()=>{reading=false;input.disabled=false;};
                reader.readAsDataURL(file);
            };
            if(copy&&!copy.original)tag("small",editor,picture?"此节点只有预览图，将使用预览图。":"原图不可用，仅粘贴提示词。");
        }
        if(creating&&kind==="video")tag("small",editor,"创建视频节点并保留提示词，不会复制视频文件或自动生成。");
        const problem=tag("small",editor,"","problem");
        const footer=tag("div",editor,null,"board-buttons");
        const cancel=tool(footer,"取消",()=>{endForm();tell("");});
        const submit=tool(footer,creating?"添加到画布":"保存到设备",()=>{
            if(reading){tell("图片仍在读取，请稍候。");return;}
            if(!title.value.trim()){title.focus();tell("请填写节点名称。",true);return;}
            const value={title:title.value.trim()};
            if(content)value[kind==="text"?"text":"prompt"]=content.value;
            const n=elements.get(selected)?.node;
            const center=n?{x:n.x+n.width+260,y:n.y+n.height/2}:{x:(board.clientWidth/2-x)/k,y:(board.clientHeight/2-y)/k};
            const action=creating?{op:"create",kind,...value,...center,...(picture?{image:picture}:{})}:{op:"edit",uid:node.uid,...value};
            void send(action,draft.revision);
        },"focus");
        draft={revision:data.summary.revision,submit,cancel,problem};
        tell("");chrome();detail.scrollTop=0;
        (content||title).focus();
    }
    function nodeActions(node){
        const media=["image","video"].includes(node.kind),transfer=media||node.kind==="text";
        if(media){
            const status={loading:"生成中",success:"已完成",error:"生成异常",idle:"待生成"};
            tag("small",panel,[node.model||"设备默认模型",status[node.status]||"",node.kind==="image"&&node.count?node.count+" 张":""].filter(Boolean).join(" · "));
        }
        const row=tag("div",panel,null,"board-buttons");
        const write=(r,title,run,style)=>{
            const b=tool(r,title,run,style);b.dataset.write="1";b.disabled=locked();return b;
        };
        if(canEdit()&&node.uid)write(row,"编辑",()=>editForm(node.kind,node),"focus");
        if(transfer)tool(row,"复制节点",()=>{
            copiedNode={kind:node.kind,title:node.title,text:node.text,prompt:hasPrompt(node)?node.prompt:"",preview:node.kind==="image"?node.preview:undefined,original:node.original};
            tell("节点已复制。在目标画布点「粘贴节点」即可添加。");chrome();
        });
        if(!canEdit()||!node.uid)return;
        write(row,"删除",()=>{
            if(confirm("确定从设备画布删除「"+(node.title||"该节点")+"」及它的连线？"))void send({op:"delete",uid:node.uid});
        },"remove");
        if(media&&opened&&node.status!=="loading")write(row,"生成"+label[node.kind],()=>{
            if(!hasPrompt(node)){editForm(node.kind,node);tell("请先填写并保存提示词。");return;}
            const choice=node.model||"设备当前默认模型";
            if(confirm("在「"+data.author+"」的「"+data.summary.title+"」中生成"+label[node.kind]+"？\n"+choice+(node.count&&node.kind==="image"?" · "+node.count+" 张":"")+"\n将按设备的模型设置计费，并更新当前节点。"))
                void send({op:"generate",uid:node.uid});
        },"mint");
        if(node.kind!=="group"&&data.nodes.length>1){
            const connect=tag("div",panel,null,"board-link");
            const from=tag("select",connect);from.setAttribute("aria-label","选择上游节点");
            const upstream=new Set(data.links.filter(([,to])=>to===node.id).map(([source])=>source));
            tag("option",from,"选择上游节点…").value="";
            for(const v of data.nodes)if(v.uid&&v.uid!==node.uid&&v.kind!=="group"){
                tag("option",from,(upstream.has(v.id)?"已连 · ":"")+(v.title||label[v.kind])+" #"+(v.id+1)).value=v.uid;
            }
            const run=write(connect,"连线",()=>{
                if(!from.value)return;
                const source=elements.get(from.value)?.node;
                if(source)void send({op:upstream.has(source.id)?"unlink":"connect",from:source.uid,uid:node.uid});
            });
            from.onchange=()=>{run.textContent=upstream.has(elements.get(from.value)?.node.id)?"断开":"连线";};
        }
    }
    function report(text,warning=false){
        status.textContent=text;
        status.classList.toggle("warning",warning);
    }
    function paint(){world.style.transform=`translate(${x}px,${y}px) scale(${k})`;}
    function fit(){
        manual=false;
        if(!extent)return;
        const {left,top,right,bottom}=extent;
        k=Math.min(1,board.clientWidth/(right-left+90),board.clientHeight/(bottom-top+90));
        x=(board.clientWidth-(left+right)*k)/2;y=(board.clientHeight-(top+bottom)*k)/2;
        paint();
    }
    function zoom(factor,cx=board.clientWidth/2,cy=board.clientHeight/2){
        const nk=Math.max(Math.min(k,.01),Math.min(5,k*factor));
        x=cx-(cx-x)*nk/k;y=cy-(cy-y)*nk/k;k=nk;manual=true;paint();
    }
    function setOptions(){
        visible=[...elements.values()].map(item=>item.node).filter(n=>filter.value==="all"||
            n.kind===filter.value||(filter.value==="prompt"&&hasPrompt(n)));
        pick.replaceChildren();
        tag("option",pick,visible.length?"定位到节点…":"没有匹配的节点").value="";
        for(const node of visible){
            tag("option",pick,(label[node.kind]||"节点")+" · "+(node.title||"未命名")+" #"+(node.id+1)).value=keyOf(node);
        }
        pick.disabled=prev.disabled=next.disabled=!visible.length;
        count.textContent=visible.length+" 个";
    }
    function copyControl(parent,title,target,isImage=false){
        const action=button(parent,title,"copy",async()=>{
            action.disabled=true;
            try{
                if(isImage)await navigator.clipboard.write([new ClipboardItem({"image/png":clipboardImage(target)})]);
                else await navigator.clipboard.writeText(target.textContent);
                feedback.textContent="已复制";
            }catch{
                if(isImage)feedback.textContent="复制失败，请检查剪贴板权限";
                else {
                    const range=document.createRange();range.selectNodeContents(target);
                    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
                    feedback.textContent="文字已选中，请按 Ctrl+C";
                }
            }finally{action.disabled=false;}
        },"copy-node");
        const feedback=tag("small",parent,null,"node-feedback");
        feedback.setAttribute("aria-live","polite");
    }
    function showText(name,value){
        const section=tag("section",panel,null,"node-section");
        const head=tag("div",section,null,"node-heading");
        tag("b",head,name);
        const content=tag("p",section,value);
        copyControl(head,"复制"+name,content);
    }
    function inspect(key,center=false,keep=false){
        const node=elements.get(key)?.node;
        elements.get(selected)?.button.classList.remove("selected");
        selected=node?key:undefined;
        elements.get(selected)?.button.classList.add("selected");
        pick.value=visible.some(n=>keyOf(n)===key)?key:"";
        const y0=keep?detail.scrollTop:0;
        panel.replaceChildren();
        if(!node){
            tag("h2",panel,data.nodes.length+" 个节点");
            tag("p",panel,"点击节点查看详情，拖动空白处平移，滚轮缩放。");
            if(canEdit())tag("small",panel,"拖动节点可移动，在右侧选择上游节点即可连线。");
            tag("small",panel,data.summary.prompts?"快照包含已同步的提示词":"这份快照没有共享提示词");
            if(data.summary.missing)tag("small",panel,data.summary.missing+" 个节点缺少预览");
        }else{
            tag("h2",panel,node.title||label[node.kind]||"节点详情");
            nodeActions(node);
            const img=image(node,panel);
            if(img){
                const row=tag("div",panel,null,"node-heading");
                const video=node.kind==="video";
                tag("small",row,video?"视频封面":node.original?"主图":"图片预览");
                copyControl(row,video?"复制封面":"复制图片",img,true);
            }else if(["image","video"].includes(node.kind))tag("small",panel,"此节点暂无预览");
            if(hasPrompt(node))showText("提示词",node.prompt);
            else if(["image","video"].includes(node.kind))tag("small",panel,data.summary.prompts?"此节点没有提示词":"此快照没有共享提示词");
            if(node.text)showText("文本",node.text);
            if(center){
                k=Math.min(1.2,board.clientWidth/(node.width+80),board.clientHeight/(node.height+80));
                x=board.clientWidth/2-(node.x+node.width/2)*k;
                y=board.clientHeight/2-(node.y+node.height/2)*k;
                manual=true;paint();
            }
        }
        detail.scrollTop=y0;
    }
    function step(delta){
        if(!visible.length)return;
        const i=visible.findIndex(n=>keyOf(n)===selected);
        const index=i<0?(delta>0?0:visible.length-1):(i+delta+visible.length)%visible.length;
        inspect(keyOf(visible[index]),true);
    }
    function update(graph,updated){
        if(closed)return;
        if(dragNode?.moved)tell("画布发生变化，本次拖动未提交。",true);
        stopDrag();
        data=graph;
        if(waiting!==data.summary.revision)waiting=undefined;
        const {nodes,links,summary}=data;
        chrome();
        report(options.live?"实时查看 · "+new Date(updated||Date.now()).toLocaleTimeString("zh-CN",{hour12:false}):"历史版本");
        const old=elements;
        elements=new Map();
        const wires=svg("svg");
        wires.setAttribute("width","1");wires.setAttribute("height","1");
        for(const [a,b] of links){
            const from=nodes[a],to=nodes[b];
            if(!from||!to)continue;
            const sx=from.x+from.width,sy=from.y+from.height/2,ey=to.y+to.height/2,bend=Math.max(50,Math.abs(to.x-sx)/2);
            const line=svg("path");
            line.setAttribute("fill","none");line.setAttribute("stroke","#909490");
            line.setAttribute("vector-effect","non-scaling-stroke");
            line.setAttribute("d",`M${sx},${sy} C${sx+bend},${sy} ${to.x-bend},${ey} ${to.x},${ey}`);
            wires.append(line);
        }
        let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
        const fragment=document.createDocumentFragment();
        fragment.append(wires);
        for(const node of nodes){
            if(![node.x,node.y,node.width,node.height].every(Number.isFinite)||node.width<=0||node.height<=0)continue;
            left=Math.min(left,node.x);top=Math.min(top,node.y);
            right=Math.max(right,node.x+node.width);bottom=Math.max(bottom,node.y+node.height);
            const key=keyOf(node),before=old.get(key),btn=before?.button||document.createElement("button");
            btn.className=node.kind==="group"?"group":"";
            btn.title=node.title||label[node.kind]||"节点";
            Object.assign(btn.style,{left:node.x+"px",top:node.y+"px",width:node.width+"px",height:node.height+"px",zIndex:node.kind==="group"?0:1});
            if(!before||before.node.preview!==node.preview||!node.preview){
                btn.replaceChildren();
                if(!image(node,btn))btn.textContent=node.text||node.title||"无预览";
            }
            btn.dataset.uid=key;
            btn.onclick=()=>{
                if(draft)return;
                if(filter.value!=="all"&&!visible.some(n=>keyOf(n)===key)){filter.value="all";setOptions();}
                inspect(key);
            };
            elements.set(key,{node,button:btn});fragment.append(btn);
        }
        world.replaceChildren(fragment);
        extent=Number.isFinite(left)?{left,top,right,bottom}:undefined;
        setOptions();
        if(!manual)fit();
        if(focusUid&&elements.has(focusUid)){
            filter.value="all";setOptions();inspect(focusUid,true);focusUid=undefined;
        }else inspect(selected,false,true);
        chrome();
    }
    filter.onchange=()=>{setOptions();inspect(visible.length?keyOf(visible[0]):undefined,true);};
    pick.onchange=()=>inspect(pick.value,true);
    for(const [pic,title,fn] of [["minus","缩小",()=>zoom(.8)],["zoom","适应画布",fit],["add","放大",()=>zoom(1.25)],["close","关闭",()=>{if(!draft||confirm("放弃未提交的草稿并关闭画布？"))modal.close();}]])button(actions,title,pic,fn);
    board.onwheel=e=>{e.preventDefault();const r=board.getBoundingClientRect();zoom(Math.exp(-e.deltaY*.0015),e.clientX-r.left,e.clientY-r.top);};
    board.onpointerdown=e=>{
        if(e.button!==0||draft)return;
        const b=e.target.closest("button");
        const item=b&&elements.get(b.dataset.uid);
        if(item&&!locked()&&!e.altKey&&item.node.uid&&item.node.status!=="loading"){
            dragNode={...item,sx:e.clientX,sy:e.clientY,revision:data.summary.revision,point:e.pointerId};
        }else drag={x:e.clientX,y:e.clientY,left:x,top:y};
    };
    board.onpointermove=e=>{
        if(!(e.buttons&1))return;
        if(dragNode){
            const d=dragNode,dx=e.clientX-d.sx,dy=e.clientY-d.sy;
            if(!d.moved&&Math.hypot(dx,dy)<5)return;
            if(!d.moved)board.setPointerCapture(e.pointerId);
            d.moved=true;d.x=Math.round(d.node.x+dx/k);d.y=Math.round(d.node.y+dy/k);
            Object.assign(d.button.style,{left:d.x+"px",top:d.y+"px",opacity:".76"});
            return;
        }
        if(!drag)return;
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        if(Math.hypot(dx,dy)<4)return;
        board.setPointerCapture(e.pointerId);x=drag.left+dx;y=drag.top+dy;manual=true;paint();
    };
    function stopDrag(e){
        drag=null;
        const d=dragNode;dragNode=undefined;
        if(!d?.moved)return;
        Object.assign(d.button.style,{left:d.node.x+"px",top:d.node.y+"px",opacity:""});
        if(e?.type==="pointerup"&&!locked()&&d.revision===data.summary.revision){
            inspect(d.node.uid);
            void send({op:"move",uid:d.node.uid,x:d.x,y:d.y},d.revision);
        }
    }
    board.onpointerup=board.onpointercancel=board.onlostpointercapture=stopDrag;
    board.onpointerleave=()=>{if(!dragNode?.moved)stopDrag();};
    modal.oncancel=e=>{if(draft){e.preventDefault();if(!sending)endForm();}};
    modal.showModal();
    const resize=new ResizeObserver(()=>{if(!manual)fit();});
    resize.observe(board);
    modal.onclose=()=>{
        closed=true;resize.disconnect();modal.replaceChildren();modal.onclose=modal.oncancel=null;
        options.onClose?.();
    };
    update(snapshot,options.updated);
    return {update,report,access,close:()=>modal.close()};
}
