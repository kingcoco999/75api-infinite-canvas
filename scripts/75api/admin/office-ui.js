const groups = { role:"角色", scene:"场景", product:"商品", other:"其他" };
const units = { call:"次", second:"秒", image:"张" };
const states = { submitting:"正在提交", running:"生成中", completed:"已完成", uncertain:"待确认", refused:"未受理", failed:"生成失败", cancelled:"已取消", interrupted:"已中断" };
const cash = n => n == null ? "待定价" : "$" + Number(n).toLocaleString("zh-CN",{ minimumFractionDigits:2, maximumFractionDigits:6 });
function dumpCsv(rows) {
    const cell = v => {
        let s = String(v ?? "");
        if (/^\s*[=+\-@]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"','""') + '"';
    };
    const blob = new Blob(["\ufeff" + rows.map(row => row.map(cell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
    const a = document.createElement("a");
    a.href=URL.createObjectURL(blob);
    a.download="Canvas75-生成用量.csv";
    a.click();URL.revokeObjectURL(a.href);
}
const dayKey=date=>[String(date.getFullYear()).padStart(4,"0"),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
const abnormal=j=>["failed","refused","uncertain"].includes(j.status);
// Match Ledger.usage, including charges retained after a failure or refusal.
const channelId=j=>j.origin==="local"?"local":j.channel||"75api";
const channelName=j=>j.origin==="local"?"个人记录":j.channelName||"75API";
const matchesChannel=(j,id)=>!id||j.origin===id||channelId(j)===id;
const billable=j=>j.origin==="local" ? j.status==="completed"||j.actual>0 : j.origin==="office"&&(j.status!=="refused"||j.actual>0)&&(j.status!=="failed"||j.actual==null||j.actual>0);
const count=n=>Number(n).toLocaleString("zh-CN");
const compact=n=>n>=10000?(n/10000).toLocaleString("zh-CN",{maximumFractionDigits:2})+"万":count(n);
function recent(days){
    const date=new Date(),end=dayKey(date);
    date.setDate(days==="month"?1:date.getDate()-Number(days)+1);
    return {start:dayKey(date),end};
}
const measures={
    paid:["已知扣费","$"], estimated:["估算","$"], calls:["调用次数","次"],
    seconds:["视频时长","秒"], images:["图片数量","张"],
};
const blank=()=>({paid:0,estimated:0,unknown:0,calls:0,seconds:0,images:0,videos:0,pictures:0,done:0});
const money=row=>row.paid+row.estimated;
const amount=row=>row.calls>0&&row.unknown===row.calls?"待定价":cash(money(row));
function accumulate(row,job){
    row.calls++;
    if(job.status==="completed")row.done++;
    if(job.kind==="video")row.videos++;
    if(job.kind==="image")row.pictures++;
    row.seconds+=job.seconds;
    row.images+=job.images;
    if(job.actual!=null)row.paid+=job.actual;
    else if(job.estimate!=null)row.estimated+=job.estimate;
    else row.unknown++;
}
// Ledger dates are local calendar dates. UTC arithmetic on the date part avoids
// changing bucket widths at a daylight-saving transition.
function buckets(range){
    const begin=Date.parse(range.start);
    const days=1+(Date.parse(range.end)-begin)/86400000;
    const hourly=days===1,step=Math.ceil(days/90);
    const n=hourly?24:Math.ceil(days/step);
    const date=i=>new Date(begin+i*86400000).toISOString().slice(0,10);
    const bins=Array.from({length:n},(_,i)=>{
        const first=i*step,last=Math.min(days-1,first+step-1);
        const time=String(i).padStart(2,"0")+":00";
        const label=hourly?time:date(first).slice(days>365?2:5).replaceAll("-","/");
        const title=hourly?range.start+" "+time:date(first)+(last>first?" 至 "+date(last):"");
        return {...blank(),title,label};
    });
    return {bins,begin,hourly,step};
}
function aggregate(jobs,range){
    const {bins,begin,hourly,step}=buckets(range);
    const records=[],totals=blank();
    for(const job of jobs){
        if((!matchesChannel(job,range.origin))||job.day<range.start||job.day>range.end||(range.owner&&job.owner!==range.owner)||!billable(job))continue;
        const slot=hourly?new Date(job.started).getHours():Math.floor((Date.parse(job.day)-begin)/86400000/step);
        records.push(job);
        accumulate(totals,job);
        if(bins[slot])accumulate(bins[slot],job);
    }
    return {bins,totals,records,period:hourly?"每小时":step===1?"每天":"每 "+step+" 天"};
}
const bySpend=(a,b)=>money(b)-money(a)||b.calls-a.calls;
function scaleCeiling(peak,currency){
    if(!peak)return 4;
    const rough=Math.max(currency ? 0.000001 : 1,peak/4);
    const power=10**Math.floor(Math.log10(rough));
    return 4*power*([1,2,2.5,5,10].find(n=>n*power>=rough&&(currency||Number.isInteger(n*power)))||10);
}
function curve(rows,key,limit){
    const x=i=>i*1000/(rows.length-1),y=i=>200-rows[i][key]*200/limit;
    let path="M0 "+y(0);
    for(let i=1;i<rows.length;i++){
        const mid=(x(i-1)+x(i))/2;
        path+=` C${mid} ${y(i-1)} ${mid} ${y(i)} ${x(i)} ${y(i)}`;
    }
    return path;
}
function chart(name,rows,keys,description,emptyMessage=""){
    const currency=name==="fees";
    const top=scaleCeiling(Math.max(...rows.flatMap(row=>keys.map(key=>row[key]))),currency);
    const ticks=Array.from({length:5},(_,i)=>{
        const value=top*i/4;
        const number=value>=10000?compact(value):value.toLocaleString("zh-CN",{maximumFractionDigits:6});
        return `<span class="grid-line" style="bottom:${i*25}%"><small>${currency?"$":""}${number}</small></span>`;
    }).join("");
    const countTicks=Math.min(rows.length,5);
    const labels=Array.from({length:countTicks},(_,i)=>{
        const index=Math.round((rows.length-1)*i/(countTicks-1));
        return `<span style="left:${index*100/(rows.length-1)}%">${rows[index].label}</span>`;
    }).join("");
    const lines=keys.map((key,index)=>{
        const path=curve(rows,key,top);
        return `<path class="area" d="${path}L1000 200H0Z" fill="url(#${name}-${index})"/>
            <path d="${path}" class="stroke line-${index}" fill="none" vector-effect="non-scaling-stroke"/>`;
    }).join("");
    const gradients=keys.map((_,i)=>`<linearGradient id="${name}-${i}" x2="0" y2="1">
        <stop stop-color="${i?"#1a211c":"#4af484"}" stop-opacity="${i ? 0.12 : 0.31}"/>
        <stop stop-color="${i?"#1a211c":"#4af484"}" offset="1" stop-opacity=".015"/></linearGradient>`).join("");
    const empty=!rows.some(row=>row.calls);
    const unknown=currency&&!empty&&rows.every(row=>row.calls===row.unknown);
    return `<div class="plot${empty||unknown?" quiet":""}" id="${name}" tabindex="${empty||unknown?-1:0}" role="${empty||unknown?"group":"slider"}" aria-label="${description}" aria-valuemin="0" aria-valuemax="${rows.length-1}" aria-valuenow="0" data-top="${top}" data-keys="${keys.join(",")}">
        ${ticks}
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
            <defs>${gradients}</defs>${empty||unknown?"":lines}
        </svg>
        <div class="x-axis">${labels}</div>
        ${empty||unknown?`<div class="no-values">${unknown?"本期费用待定价":emptyMessage||"所选范围暂无消耗"}</div>`:""}
        <div class="guide" hidden>${keys.map((_,i)=>`<i class="line-${i}"></i>`).join("")}</div>
        <output hidden></output>
    </div>`;
}
function enableChart(plot,rows){
    if(plot.classList.contains("quiet"))return;
    const guide=plot.querySelector(".guide"),tooltip=plot.querySelector("output");
    const keys=plot.dataset.keys.split(","),top=Number(plot.dataset.top);
    let current=rows.length-1;
    const hide=()=>{guide.hidden=tooltip.hidden=true;};
    function show(index){
        current=Math.max(0,Math.min(rows.length-1,index));
        const row=rows[current],position=current/(rows.length-1);
        const details=keys.map(key=>{
            const [label,unit]=measures[key];
            const value=unit==="$"?cash(row[key]):count(row[key])+" "+unit;
            return label+"  "+value;
        });
        if(keys.includes("paid")&&row.unknown)details.push("待定价  "+row.unknown+" 笔");
        tooltip.textContent=[row.title,...details].join("\n");
        tooltip.hidden=false;
        guide.hidden=false;
        guide.style.left=position*100+"%";
        Array.from(guide.children).forEach((dot,i)=>dot.style.bottom=row[keys[i]]/top*100+"%");
        tooltip.style.left=Math.max(0,Math.min(plot.clientWidth-tooltip.offsetWidth,
            position*plot.clientWidth+(position>.5?-tooltip.offsetWidth-10:10)))+"px";
        plot.setAttribute("aria-valuenow",String(current));
        plot.setAttribute("aria-valuetext",tooltip.textContent);
    }
    plot.onpointermove=e=>{
        const box=plot.getBoundingClientRect();
        show(Math.round((e.clientX-box.left)/box.width*(rows.length-1)));
    };
    plot.onpointerleave=hide;
    plot.onfocus=()=>show(current);
    plot.onblur=hide;
    plot.onkeydown=e=>{
        if(e.key==="Escape")return hide();
        const next={ArrowRight:current+1,ArrowLeft:current-1,Home:0,End:rows.length-1};
        if(Object.hasOwn(next,e.key)){e.preventDefault();show(next[e.key]);}
    };
}
export function officeUI({$,api,form,toast,button,tag,table,empty,card,esc,when,icon,attempt,refresh,go,select,has,listing,resetList,state,session,current,seq}) {
    let data, error="",group="",owner="",phase="",kind="",start="",end="",origin="",exactModel="";
    let range={...recent(30),owner:""},metric="calls",homePeriod=recent(30),modelView="member",series;
    const media=new Map();
    let observer;
    const btn=(action,label,id="",style="link",picture="")=>button("office-"+action,label,id,style,picture);
    const supports=page=>["home","fees","budget","costs","models","library"].includes(page);
    function clear(reset=false,filters={}){
        observer?.disconnect();
        for(const url of media.values())URL.revokeObjectURL(url);
        media.clear();data=undefined;error="";group="";
        ({owner="",phase="",kind="",start="",end="",origin="",exactModel=""}=filters);
        if(!reset&&current()==="models")chooseChannel(selectedChannel);
        if(reset){
            chooseChannel("");priceSource=priceIndex=undefined;
            range={...recent(30),owner:""};metric="calls";homePeriod=recent(30);modelView="member";series=undefined;
        }
    }
    const picker=(id,values,value,label)=>select(id,Object.entries(values),value,label);
    const moneyField=(id,title,value,money=false)=>'<label>'+title+'<input name="'+id+'" type="number" min="0" step="'+(money?"0.000001":"1")+'" placeholder="不限" value="'+esc(value)+'"></label>';
    const change=async(body, hint="已保存")=>{await api("/office",body);toast(hint);};
    async function load(page,number){
        try{
            const result=await api(page==="library"?"/office/assets":"/office");
            if(session()&&seq()===number&&current()===page){data=result;error="";}
        }catch(e){
            if(!session())throw e;
            if(seq()===number&&current()===page){data=undefined;error=e instanceof TypeError?"请检查本机管理服务是否运行。":e.message;}
        }
    }
    async function asset(id,file,meta){
        const headers={Authorization:"Session "+session()};
        if(file){
            headers["Content-Type"]=file.type;
            headers["x-canvas-meta"]=btoa(Array.from(new TextEncoder().encode(JSON.stringify(meta)),b=>String.fromCharCode(b)).join(""));
        }
        const res=await fetch("/manage/office/assets"+(id?"/"+id:""),{headers,method:file?"POST":"GET",body:file,cache:"no-store",redirect:"error"});
        if(!res.ok)throw Error((await res.json().catch(()=>({}))).message||"素材无法读取。");
        if(!file)return res.blob();
    }
    function previews(){
        observer?.disconnect();
        observer=new IntersectionObserver(entries=>{
            for(const entry of entries)if(entry.isIntersecting){
                const el=entry.target;observer.unobserve(el);
                void attempt(async()=>{
                    const id=el.dataset.media;
                    if(!media.has(id)){
                        const blob=await asset(id);
                        if(!el.isConnected)return;
                        if(!media.has(id))media.set(id,URL.createObjectURL(blob));
                    }
                    el.src=media.get(id);
                });
            }
        });
        document.querySelectorAll("[data-media]").forEach(el=>observer.observe(el));
    }
    function library(){
        $("actions").innerHTML=btn("upload","添加素材","","primary","add");
        const controls='<div class="filters">'+picker("group",{"":"全部类别",...groups},group,"类别")+'</div>';
        const shown=data.filter(item=>(!group||group===item.group)&&has([item.author,item.name,...item.aliases].join(" ")));
        const tiles=shown.map(item=>{
            const video=item.type.startsWith("video/");
            return '<article class="sample"><div class="frame">'+(video?'<video controls preload="metadata" data-media="'+esc(item.id)+'"></video>':'<img alt="" data-media="'+esc(item.id)+'">')+
                '</div><div class="meta"><b>'+esc(item.name)+'</b><small>'+esc(groups[item.group])+' · '+esc(item.author)+'</small><p>'+esc(item.aliases.join("、")||"未设置别名")+'</p><div><small>'+when(item.created)+'</small>'+btn("remove-asset","删除",item.id,"danger")+'</div></div></article>';
        });
        const gallery=()=>listing(tiles,items=>'<div class="items">'+items.join("")+'</div>',true,previews);
        return card("共享素材 · "+shown.length,tiles.length?gallery():empty("library","暂无匹配的素材","添加素材后，可在分镜中使用 @名称 引用。"),controls);
    }
    function budget(){
        const usage=(row,period)=>{
            const used=row.usage[period],limits=row.policy;
            const cap=(metric,fmt=String)=>limits[period+metric]==null?"":" / "+fmt(limits[period+metric]);
            return '<td><b>'+cash(used.money)+cap("Money",cash)+'</b><small>'+used.calls+cap("Calls")+' 次 · '+used.seconds+cap("Seconds")+' 秒 · '+used.images+' 张</small>'+
                (used.estimated||used.unknown?'<small>'+used.estimated+' 项估算 · '+used.unknown+' 项待定价</small>':'')+'</td>';
        };
        const rows=data.rules.filter(r=>!r.deleted&&has(r.label+" "+r.id)).map(r=>'<tr><td><b>'+esc(r.label)+'</b><small>'+(r.active?"可用":"已停用")+'</small></td><td>'+
            (data.configured?tag("团队托管"):tag("待配置","warn"))+'</td>'+usage(r,"day")+usage(r,"month")+
            '<td>'+btn("policy","设置额度",r.id)+'</td></tr>');
        const totals=data.rules.reduce((a,r)=>{
            const {day,month}=r.combined??r.usage;
            return [a[0]+day.money,a[1]+month.money,a[2]+month.actual,a[3]+month.unknown];
        },[0,0,0,0]);
        return '<div class="summary">'+["今日总消耗","本月总消耗","本月已知扣费","本月待定价"].map((t,i)=>'<div><small>'+t+'</small><strong>'+(i===3?totals[i]+" 笔":cash(totals[i]))+'</strong></div>').join("")+'</div>'+
            card("托管额度",rows.length?table(["成员","当前通道","今日托管 / 额度","本月托管 / 额度","操作"],rows):empty("budget","暂无匹配成员","先生成兑换码，再按成员设置额度。"))+
            '<p class="code-note">全员统一托管。总消耗包含历史个人用量和估算，历史个人用量不占用托管额度。设置金额上限后，未定价请求需先补齐单价。</p>';
    }
    const members=()=>Object.fromEntries([...data.jobs.filter(j=>["office","local"].includes(j.origin)).map(j=>[j.owner,j.label]),...data.rules.filter(r=>!r.deleted).map(r=>[r.id,r.label])]);
    const channelPicker=value=>picker("origin",{"":"全部通道",local:"历史个人通道",office:"全部托管通道",
        ...Object.fromEntries([...data.jobs.filter(j=>j.origin==="office").map(j=>[channelId(j),channelName(j)]),...data.channels.map(c=>[c.id,c.name])])},value,"筛选通道");
    const peoplePicker=value=>picker("owner",{"":"全部成员",...members()},value,"筛选成员");
    const matchesPhase=j=>phase==="problem"?abnormal(j):phase==="billing"?billable(j):(!phase||j.status===phase);
    const jobs=()=>data.jobs.filter(j=>["office","local"].includes(j.origin)&&matchesChannel(j,origin)&&(!exactModel||j.model===exactModel)&&(!owner||j.owner===owner)&&matchesPhase(j)&&(!kind||j.kind===kind)&&
        (!start||j.day>=start)&&(!end||j.day<=end)&&has([j.model,j.label,j.id,j.owner].join(" ")));
    function dates(a,b){
        const today=dayKey(new Date());
        const text=!a?"全部日期":a===b?(a===today?"今天":a.replaceAll("-","/")):
            a.replaceAll("-","/")+" – "+b.slice(a.slice(0,4)===b.slice(0,4)?5:0).replaceAll("-","/");
        return `<button type="button" class="date-button" data-act="office-range" aria-haspopup="dialog" title="选择日期范围">
            ${icon("calendar",16)}<span>${text}</span>${icon("down",15)}</button>`;
    }
    function chooseDates(){
        const page=current(),dlg=$("calendar"),anchor=document.querySelector(".date-button");
        const home=page==="home",tasks=page==="costs";
        const initial=tasks?{start,end}:home?homePeriod:range;
        const today=dayKey(new Date());
        const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);
        const previous=new Date();previous.setDate(0);
        const presets=[
            ["今天",recent(1)],["昨天",{start:dayKey(yesterday),end:dayKey(yesterday)}],
            ["近 7 天",recent(7)],["近 30 天",recent(30)],["本月",recent("month")],
            ["上月",{start:dayKey(previous).slice(0,8)+"01",end:dayKey(previous)}],
        ];
        let a=initial.start,b=initial.end,selecting=false;
        const monthOf=key=>Number(key.slice(0,4))*12+Number(key.slice(5,7))-1;
        const firstOf=index=>String(Math.floor(index/12)).padStart(4,"0")+"-"+String(index%12+1).padStart(2,"0")+"-01";
        const limit=monthOf(today)-1;
        let month=Math.max(12,Math.min(limit,monthOf(b||today)-1));
        const local=day=>new Date(day+"T12:00:00");
        function monthView(index){
            const first=firstOf(index),d=local(first);
            const offset=(d.getDay()+6)%7;
            const cells=Array.from({length:42},(_,i)=>{
                const date=local(first);date.setDate(i+1-offset);
                if(date.getMonth()!==d.getMonth())return '<span></span>';
                const key=dayKey(date);
                return `<button type="button" class="day${key===today?" today":""}" data-day="${key}" aria-label="${key}" ${key>today?"disabled":""} tabindex="-1">${date.getDate()}</button>`;
            }).join("");
            return `<section class="month"><h3>${d.getFullYear()} 年 ${d.getMonth()+1} 月</h3>
                <div class="week">${[..."一二三四五六日"].map(v=>"<span>"+v+"</span>").join("")}</div>
                <div class="days">${cells}</div></section>`;
        }
        dlg.innerHTML=`<form class="calendar-form">
            <div class="quick-ranges">${presets.map(([name],i)=>`<button type="button" data-preset="${i}">${name}</button>`).join("")}</div>
            <div class="months">
                <button type="button" class="calendar-nav" data-shift="-1" aria-label="上个月">${icon("right",16)}</button>
                <div class="panes"></div>
                <button type="button" class="calendar-nav" data-shift="1" aria-label="下个月">${icon("right",16)}</button>
            </div>
            <div class="date-fields">
                <input name="fromDay" aria-label="开始日期" placeholder="开始日期" title="年-月-日" maxlength="10" autocomplete="off">
                <span>至</span>
                <input name="toDay" aria-label="结束日期" placeholder="结束日期" title="年-月-日" maxlength="10" autocomplete="off">
                <button type="button" class="link" data-reset>${tasks?"清空":"重置"}</button>
                <button type="button" class="secondary" data-cancel>取消</button>
                <button type="submit" class="primary">确定</button>
            </div>
            <p role="status" class="calendar-hint"></p>
        </form>`;
        const form=dlg.querySelector("form"),panes=dlg.querySelector(".panes");
        const {fromDay,toDay}=form.elements;
        const hint=dlg.querySelector(".calendar-hint");
        function shade(hover){
            const from=hover&&hover<a?hover:a,to=hover&&hover>a?hover:(b||a);
            for(const button of panes.querySelectorAll("[data-day]")){
                const key=button.dataset.day;
                const edge=key===from||key===to;
                button.classList.toggle("edge",edge);
                button.classList.toggle("between",key>from&&key<to);
                button.setAttribute("aria-pressed",String(key===a||key===b));
            }
        }
        function paint(focus,editing=false){
            panes.innerHTML=monthView(month)+monthView(month+1);
            dlg.querySelector('[data-shift="-1"]').disabled=month<=12;
            dlg.querySelector('[data-shift="1"]').disabled=month>=limit;
            for(const button of dlg.querySelectorAll("[data-preset]")){
                const preset=presets[button.dataset.preset][1];
                button.setAttribute("aria-pressed",String(a===preset.start&&b===preset.end));
            }
            if(!editing){fromDay.value=a;toDay.value=b;}
            hint.textContent=selecting?"再选一天作为结束日期，或直接确定查看当天。":"";
            shade();
            const target=panes.querySelector('[data-day="'+(focus||b||a||today)+'"]')||panes.querySelector(".day:not(:disabled)");
            if(target){target.tabIndex=0;if(focus)target.focus({preventScroll:true});}
        }
        function setPeriod(next){
            a=next.start;b=next.end;selecting=false;
            month=Math.max(12,Math.min(limit,monthOf(b||today)-1));
            paint();
        }
        panes.onpointerover=e=>{
            if(selecting&&e.target.dataset.day&&!e.target.disabled)shade(e.target.dataset.day);
        };
        panes.onpointerleave=()=>{if(selecting)shade();};
        panes.onkeydown=e=>{
            const day=e.target.dataset.day;
            const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];
            if(!day||!step)return;
            e.preventDefault();
            const d=local(day);d.setDate(d.getDate()+step);
            const key=dayKey(d);
            if(key>today||key<"0001-01-01")return;
            month=Math.max(12,Math.min(month,monthOf(key)));
            month=Math.max(month,monthOf(key)-1);
            paint(key);
            if(selecting)shade(key);
        };
        dlg.onclick=e=>{
            if(e.target===dlg){dlg.close();return;}
            const target=e.target.closest("button");
            if(!target)return;
            const {day,shift,preset,cancel,reset}=target.dataset;
            if(cancel!==undefined)return dlg.close();
            if(reset!==undefined)return setPeriod(tasks?{start:"",end:""}:recent(30));
            if(preset!==undefined)return setPeriod(presets[Number(preset)][1]);
            if(shift){month+=Number(shift);paint();return;}
            if(!day)return;
            if(!selecting){a=day;b="";selecting=true;}
            else{[a,b]=[a,day].sort();selecting=false;}
            paint(day);
        };
        function parse(field){
            const value=field.value.trim().replace(/[./]/g,"-");
            if(!value)return "";
            const m=value.match(/^(\d{4})-?(\d{1,2})-?(\d{1,2})$/);
            if(!m)return null;
            const key=m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
            return key>="0001-01-01"&&key<=today&&dayKey(local(key))===key?key:null;
        }
        for(const field of [fromDay,toDay]){
            field.onfocus=()=>field.select();
            field.oninput=()=>{
                const from=parse(fromDay),to=parse(toDay);
                if(!from||!to)return;
                [a,b]=[from,to].sort();selecting=false;
                const target=monthOf(field===fromDay?from:to);
                if(target<month||target>month+1)month=Math.max(12,Math.min(limit,target-(field===fromDay?0:1)));
                paint(null,true);
            };
        }
        form.onsubmit=e=>{
            e.preventDefault();
            const from=parse(fromDay),to=parse(toDay);
            if(from===null||to===null||(!tasks&&!from&&!to)){
                hint.textContent="请填写有效日期，例如 2026-12-01，最晚可选今天。";
                (from===null||!from?fromDay:toDay).focus();return;
            }
            [a,b]=[from||to,to||from].sort();
            if(tasks){start=a;end=b;}
            else if(home)homePeriod={...homePeriod,start:a,end:b};
            else range={...range,start:a,end:b};
            dlg.close();
            resetList();render(page);
            document.querySelector(".date-button")?.focus({preventScroll:true});
        };
        function position(){
            const box=anchor.isConnected?anchor.getBoundingClientRect():document.querySelector(".date-button")?.getBoundingClientRect();
            if(!box)return;
            const top=box.bottom+8+dlg.offsetHeight<innerHeight-10?box.bottom+8:innerHeight-10-dlg.offsetHeight;
            dlg.style.top=Math.max(63,top)+"px";
            dlg.style.left=Math.max(10,Math.min(box.right-dlg.offsetWidth,innerWidth-dlg.offsetWidth-10))+"px";
        }
        paint();dlg.showModal();position();
        window.addEventListener("resize",position);
        dlg.onclose=()=>{
            window.removeEventListener("resize",position);
            dlg.onclick=dlg.onclose=null;dlg.replaceChildren();
        };
    }
    function costs(){
        if($("search").value!==exactModel)exactModel="";
        const filtered=origin||owner||phase||kind||start||end||$("search").value;
        $("actions").innerHTML=btn("csv","导出 CSV","","primary","download");
        const filters='<div class="filters office-filter">'+peoplePicker(owner)+channelPicker(origin)+
            picker("phase",{"":"全部状态",...states,problem:"异常任务",billing:"计入消耗"},phase,"状态")+
            picker("kind",{"":"全部类型",video:"视频",image:"图片",text:"文本"},kind,"任务类型")+
            dates(start,end)+(filtered?btn("reset","重置"):"")+'</div>';
        const rows=jobs().map(job=>{
            const basis=job.basis==="manual"?"人工核对":job.basis==="provider"?"平台实扣":job.basis==="reported"?"个人通道回报":job.status==="refused"?"未受理":job.status==="failed"?"退款待核对":job.estimate==null?"缺少单价":"估算";
            return '<tr><td title="'+esc(job.id)+'">'+when(job.started)+'<small>'+esc(job.label)+' · '+esc(channelName(job))+'</small></td><td><b class="cut">'+esc(job.model)+'</b><small>'+esc(job.resolution)+' '+(job.seconds?job.seconds+" 秒":job.images?job.images+" 张":"1 次")+(job.refSeconds?" · 参考 "+job.refSeconds.toFixed(2)+" 秒":"")+'</small></td><td>'+
                tag(esc(states[job.status]),["failed","uncertain"].includes(job.status)?"warn":job.status==="refused"?"mute":"")+
                (job.status==="running"&&job.progress!=null?" "+job.progress+"%":"")+'</td>'+
                '<td><b>'+cash(job.actual??(job.status==="refused"?0:job.estimate))+'</b><small>'+basis+'</small></td><td>'+btn("adjust","核账",job.id)+'</td></tr>';
        });
        return card((exactModel?"模型明细 · ":"生成明细 · ")+rows.length,rows.length?table(["时间 / 成员 · 通道","模型 / 用量","任务状态","费用","操作"],rows):empty("costs","暂无匹配记录","托管任务和历史个人记录会显示在这里。"),filters);
    }
    let selectedChannel="", modelFilter="live", catalogType="all", bulkScope="", scopeContext="";
    let priceSource,priceIndex;
    const categoryNames={all:"全部",text:"对话",image:"图文",video:"视频",audio:"音频"};
    const checked=new Set();
    function chooseChannel(id) {
        selectedChannel=id; modelFilter="live"; catalogType="all"; bulkScope=""; checked.clear();resetList();
    }
    function catalogView(c){
        const counts={all:0,text:0,image:0,video:0,audio:0};
        const items=[];
        for(const item of c.items){
            if(!has([item.model,item.channelName,item.collection].join(" ")))continue;
            const rates=pricesFor(item),disabled=data.disabled.includes(item.model);
            if(modelFilter==="new"&&item.added||modelFilter==="live"&&(!item.channelEnabled||!item.added||disabled)||
                modelFilter==="off"&&(!item.added||!disabled)||modelFilter==="unknown"&&rates.length)continue;
            const type=item.type;
            counts.all++;
            if(Object.hasOwn(counts,type))counts[type]++;
            if(catalogType==="all"||catalogType===type)items.push({...item,type,rates,disabled});
        }
        items.sort((a,b)=>a.rank-b.rank);
        return {items,counts,scoped:catalogType!=="all"||!!modelFilter||!!$("search").value.trim()};
    }
    const activeChannel=()=>data.channels.find(c=>c.id===selectedChannel)||
        (data.channels.length?{id:"",name:"全部",enabled:data.channels.some(c=>c.enabled),items:data.channels.flatMap(c=>c.items)}:null);
    function priceText(rate) {
        if(!rate || rate.price==null)return "待定价";
        const label=rate.resolution?rate.resolution+" · ":"";
        const val=n=>cash(n/1e6);
        if(rate.unit==="tokens")return label+"输入 "+cash(rate.price)+" / 输出 "+val(rate.terms.c)+" 每百万";
        return label+cash(rate.price)+" / "+units[rate.unit]+(rate.withVideo!=null?"，带视频 "+val(rate.withVideo)+" / "+units[rate.unit]:"")+
            (rate.refPrice?"，参考视频另计 "+val(rate.refPrice)+" / 秒":"");
    }
    function variantPrice(variants){
        const rates=variants.map(x=>x.rules[0]);
        if(!rates.length)return "待定价";
        const range=values=>{
            const min=Math.min(...values),max=Math.max(...values);
            return min===max?cash(min):cash(min)+"–"+cash(max);
        };
        if(rates.every(r=>r.unit==="tokens"))
            return "入 "+range(rates.map(r=>r.price))+" / 出 "+range(rates.map(r=>r.terms.c/1e6))+" · 每百万";
        if(rates[0].unit!=="tokens"&&rates.every(r=>r.unit===rates[0].unit))
            return range(rates.map(r=>r.price))+" / "+units[rates[0].unit];
        return "多档计费";
    }
    function pricesFor(item){
        if(priceSource!==data.rates){
            priceSource=data.rates;
            priceIndex=new Map();
            for(const entry of Object.entries(priceSource)){
                const model=entry[0].split("|")[0];
                if(!priceIndex.has(model))priceIndex.set(model,[]);
                priceIndex.get(model).push(entry);
            }
            for(const list of priceIndex.values())list.sort(([,a],[,b])=>(a.resolution||"").localeCompare(b.resolution||"","zh",{numeric:true}));
        }
        return priceIndex.get(item.model)||[];
    }
    function bulkItems(scope,c,view){
        const items=scope==="all"?data.channels.flatMap(channel=>channel.items):scope==="channel"?c.items:view.items;
        return items.filter(item=>item.added);
    }
    function bulkControls(c,view){
        if(!data.channels.some(channel=>channel.items.some(item=>item.added)))return "";
        const choices=[];
        if(view.scoped&&view.items.some(i=>i.added))choices.push(["view","当前结果"]);
        if(c.id)choices.push(["channel","本通道"]);
        if(!c.id||data.channels.length>1)choices.push(["all","所有通道"]);
        const scopes=choices.map(([id,label])=>[id,label+" · "+bulkItems(id,c,view).length+" 个"]);
        const context=JSON.stringify([c.id,catalogType,modelFilter,$("search").value.trim()]);
        if(scopeContext!==context||!choices.some(([id])=>id===bulkScope))bulkScope=scopes[0][0];
        scopeContext=context;
        const note=modelFilter==="new"?(c.id&&catalogType==="all"&&!$("search").value.trim()?"添加全部后，新模型也会自动添加。":"批量添加包含当前筛选结果的全部分页。"):
            "点击模型查看价格详情 · 对话价格按每百万 Token 或每次显示";
        return `<div class="catalog-bulk"><span>批量管理</span>${select("bulk-scope",scopes,bulkScope,"批量启停范围，仅限已添加模型")}
            ${btn("enableMany","全部启用",c.id,"bulk-on")}${btn("disableMany","全部停用",c.id,"bulk-off")}
            <span class="bulk-note">${note}批量启停不改变通道开关。</span></div>`;
    }
    function modelCell(item){
        const {model,name,type,rates,disabled,added,variants=[]}=item;
        const rule=(rates.find(([,r])=>r.resolution==="720p")||rates[0])?.[1];
        const family=categoryNames[type]||"音频";
        const detail=rule?rates.map(([,r])=>priceText(r)).join("\n"):
            variants.map(v=>v.group+" · "+priceText(v.rules[0])).join("\n");
        const byToken=rule?.unit==="tokens"||(!rule&&variants[0]?.rules[0]?.unit==="tokens");
        const price=rule?(byToken?`入 ${cash(rule.price)}　出 ${cash(rule.terms.c/1e6)}`:
            (rule.resolution?rule.resolution+" · ":"")+cash(rule.price)+" / "+units[rule.unit]):
            variantPrice(variants).replace(" · 每百万","").replaceAll(" / 出 ","　出 ");
        const note=!rule?(variants.length?"待选组":""):rule.source==="custom"?"手动":
            rates.length>1?rates.length+" 档":rule.refPrice||rule.withVideo!=null?"含参考价":"";
        const hint=[item.channelName,family,item.collection,name].filter(Boolean).join(" · ")+"\n"+(detail||price)+"\n点击查看价格详情";
        const pick=added?"":`<input type="checkbox" data-pick-model="${esc(model)}" ${checked.has(model)?"checked":""} aria-label="选择 ${esc(model)}">`;
        const toggle=added?`<button type="button" class="model-switch" role="switch" aria-checked="${!disabled}" aria-label="启用 ${esc(name)}" title="${disabled?"启用":"停用"}此模型" data-act="office-toggle" data-id="${esc(model)}"><span></span></button>`:
            btn("addOne","添加",model,"model-add");
        const meta=[!selectedChannel&&item.channelName,!item.channelEnabled&&"通道暂停",catalogType==="all"&&family,item.collection].filter(Boolean).join(" · ");
        const label=meta?`<span class="model-family" title="${esc(meta)}">${esc(meta)}</span>`:"";
        return `<div class="model-cell${added&&(disabled||!item.channelEnabled)?" stopped":""}${checked.has(model)?" picked":""}">
            ${pick}<button type="button" class="model-summary" data-act="office-tariff" data-id="${esc(model)}" title="${esc(hint)}" aria-label="${esc(name)} 价格详情，${esc(price)}">
                <span class="model-heading"><b>${esc(name)}</b>${label}</span>
                <span class="model-money"><span>${esc(price)}</span>${note?'<em>'+esc(note)+'</em>':""}</span>
            </button>${toggle}</div>`;
    }
    function modelBlank(c){
        if(modelFilter==="live"&&!c.enabled&&!c.id)return empty("models","所有通道已暂停","请在上方选择具体通道后恢复。");
        if(modelFilter==="live"&&!c.enabled)
            return empty("models","通道已暂停","恢复通道后，已启用的模型会重新可用。",btn("channel","启用通道",c.id,"primary"));
        if($("search").value.trim())return empty("models","没有匹配的模型","尝试其他名称，或扩大搜索范围。",modelFilter||catalogType!=="all"?btn("showAll","搜索所有状态与分类","","secondary"):btn("clearSearch","清空搜索","","secondary"));
        const matches=c.items.filter(i=>catalogType==="all"||i.type===catalogType);
        if(modelFilter==="live"&&matches.length){
            const stopped=matches.filter(i=>i.added&&data.disabled.includes(i.model)).length;
            return empty("models","当前没有已启用的模型",stopped?"可以从已停用列表重新启用模型。":"添加后，模型就会显示在这里。",
                stopped?btn("showFilter","查看已停用模型","off","secondary"):btn("showFilter","选择要添加的模型","new","primary"));
        }
        return empty("models","当前没有匹配的模型","调整分类或状态筛选，查看其他模型。",btn("showAll","查看全部模型","","secondary"));
    }
    function models(){
        const c=activeChannel();
        $("actions").innerHTML=c?(c.id?btn("sync","同步模型与价格",c.id,"secondary","refresh"):"")+btn("key","新增通道","","primary","add"):"";
        if(!c)return card("团队通道",empty("models","接入 75API 或恐龙","填写接口地址和密钥即可获取授权模型及价格。密钥仅在管理主机上加密保存。",btn("key","新增通道","","primary","add")));
        if(c.id!==selectedChannel)chooseChannel(c.id);
        const live=c.items.filter(item=>item.channelEnabled&&item.added&&!data.disabled.includes(item.model)).length;
        const pickerHTML=select("catalog-channel",[["","全部"],...data.channels.map(x=>[x.id,x.name+(x.enabled?"":" · 暂停")])],c.id,"选择要管理的通道");
        const organize=live?btn("organize","排序、分类与时长","","secondary"):"";
        const activeNames=data.channels.filter(x=>x.enabled).map(x=>x.name);
        const concurrent=activeNames.length>1?`<span class="active-channels" title="${esc(activeNames.join(" / "))}">${activeNames.length} 个通道同时启用</span>`:"";
        const priced=c.priced?"价格同步于 "+when(c.priced):"价格待同步";
        const group=c.groupSets?.length||c.ambiguous?btn("group",c.ambiguous?"分组待确认 · "+c.ambiguous:"计费分组",c.id,c.ambiguous?"resolve-group":"link"):"";
        const warning=c.error||(c.skipped?"已忽略 "+c.skipped+" 个重复或不兼容的模型 ID。":"");
        const channel=`<section class="card provider-strip"><div class="bar">
            <div class="channel-identity">${pickerHTML}${tag(c.enabled?"运行中":"已暂停",c.enabled?"":"mute")}
                <span>已启用 <b>${live}</b> / ${c.items.length}</span>${concurrent}</div>
            <div class="actions">${c.id?`<span class="sync-stamp" title="每 6 小时自动同步">${esc(priced)}</span>${group}${btn("channelOptions","通道设置",c.id,"secondary","settings")}`:""}
                ${organize}</div></div>
            ${warning?'<p class="sync-warning">'+esc(warning)+'</p>':""}</section>`;
        const view=catalogView(c),{items,counts}=view;
        const visibleNames=new Set(items.filter(item=>!item.added).map(item=>item.model));
        for(const name of checked)if(!visibleNames.has(name))checked.delete(name);
        const tabs=`<span class="catalog-title">模型目录</span><span class="segments catalog-tabs" role="group" aria-label="模型分类">${
            Object.entries(categoryNames).map(([id,title])=>`<button type="button" data-act="office-category" data-id="${id}" aria-pressed="${catalogType===id}">${title}<span>${counts[id]}</span></button>`).join("")
        }</span>`;
        const filter=picker("catalog-filter",{live:"已启用",off:"已停用",new:"未添加","":"全部状态",unknown:"待定价"},modelFilter,"模型状态");
        const full=c.id&&catalogType==="all"&&!$("search").value.trim()&&["","new"].includes(modelFilter);
        let add="";
        if(checked.size)add=btn("addSelected","添加所选 · "+checked.size,c.id,"primary");
        else if(visibleNames.size)add=btn(full?"addAll":"addFiltered",full?"一键添加全部":"添加当前结果",c.id,"primary");
        else if(items.length&&modelFilter!=="new"&&c.items.some(i=>!i.added&&has([i.model,i.channelName,i.collection].join(" "))&&(catalogType==="all"||i.type===catalogType)))
            add=btn("showFilter","添加模型","new","secondary","add");
        const body=items.length?listing(items,part=>part.map(modelCell).join(""),"models"):modelBlank(c);
        return channel+card(tabs,body,'<div class="actions catalog-actions">'+filter+add+'</div>')+bulkControls(c,view);
    }
    function organizeModels(){
        const version=data.layoutVersion;
        // Use the same ordered list that all connected canvas clients receive.
        const items=new Map(data.channels.flatMap(c=>c.items).map(i=>[i.model,i]));
        const rows=data.enabledModels.map(model=>items.get(model)).map(i=>({...i,group:i.collection}));
        if(!rows.length)return toast("请先启用模型");
        const types=Object.entries(categoryNames).filter(([id])=>id!=="all");
        const channels=[...new Set(rows.map(r=>r.channelName))].map(name=>[name,name]);
        const initial=data.channels.find(c=>c.id===selectedChannel)?.name||"";
        const initialType=rows.some(r=>(!initial||r.channelName===initial)&&r.type===catalogType)?catalogType:"all";
        form("已启用模型 · 排序、分类与时长",`
            <div id="model-arrange">
                <div class="arrange-help">拖动手柄或点箭头排序，输入名称创建分组。视频模型默认最多 30 秒，可按通道实际支持的时长修改，例如 45 秒。</div>
                <div class="arrange-tools">
                    <input type="search" id="arrange-query" placeholder="搜索模型或分组" aria-label="搜索模型或分组">
                    ${select("arrange-channel",[["","全部通道"],...channels],initial,"筛选通道")}
                    ${select("arrange-type",[["all","全部类型"],...types],initialType,"筛选类型")}
                </div>
                <datalist id="arrange-suggestions"></datalist>
                <div class="arrange-grid arrange-head"><span>顺序</span><span>模型 / 通道</span><span>模型类型</span><span>画布分组</span><span>最大秒数</span><span>移动</span></div>
                <div id="arrange-list"></div>
                <div class="arrange-foot"><span id="arrange-count"></span>保存后同步分类、顺序和时长上限。更改类型会切换调用方式。</div>
            </div>`,"保存并同步",async()=>{
                const changes=rows.map(({model,override,autoType,group,maxVideoSeconds})=>{
                    const limit=Number(maxVideoSeconds??30);
                    const video=(override||autoType)==="video";
                    if(video&&(!Number.isSafeInteger(limit)||limit<4))throw Error(model+" 的最大秒数须为不小于 4 的整数。");
                    return {model,type:override,group:group.trim(),maxVideoSeconds:video?limit:items.get(model).maxVideoSeconds??30};
                });
                if(changes.some(r=>r.group==="全部"))throw Error("“全部”是画布的默认选项，请换一个分组名。");
                await change({action:"modelLayout",version,rows:changes},"已保存，正在同步到在线画布");
            });
        const list=$("arrange-list");
        let slots=[],dragging=null;
        function draw(){
            const query=$("arrange-query").value.trim().toLowerCase();
            const channel=$("arrange-channel").value,type=$("arrange-type").value;
            slots=[];
            for(const [idx,row] of rows.entries()){
                if(channel&&row.channelName!==channel || type!=="all"&&(row.override||row.autoType)!==type)continue;
                if(![row.model,row.channelName,row.group].join(" ").toLowerCase().includes(query))continue;
                slots.push(idx);
            }
            $("arrange-count").textContent="已启用 "+slots.length+" / "+rows.length;
            list.innerHTML=slots.map((idx,pos)=>{
                const r=rows[idx],name=esc(r.name);
                const options=[["","自动 · "+categoryNames[r.autoType]],...types];
                return `<div class="arrange-grid arrange-item" data-pos="${pos}">
                    <div class="arrange-rank" draggable="true" title="拖动调整顺序"><svg viewBox="0 0 16 20" width="16" height="20" fill="currentColor" aria-hidden="true">${[4,10,16].map(y=>`<circle cx="5" cy="${y}" r="1.4"/><circle cx="11" cy="${y}" r="1.4"/>`).join("")}</svg>${pos+1}</div>
                    <div class="arrange-name"><b title="${name}">${name}</b><small>${esc(r.channelName)}</small></div>
                    ${select("arrange-kind-"+idx,options,r.override,esc(r.model)+" 的模型类型")}
                    <input type="text" autocomplete="off" aria-label="${name} 的画布分组" list="arrange-suggestions" value="${esc(r.group)}" placeholder="未分组">
                    <input type="number" min="4" step="1" required data-max-seconds aria-label="${name} 的最大秒数" value="${esc(String(r.maxVideoSeconds??30))}" ${(r.override||r.autoType)==="video"?"":"disabled"}>
                    <div class="arrange-move">${[["up","上移"],["down","下移"]].map(([dir,label],i)=>
                        `<button type="button" data-move="${dir}" aria-label="${label} ${name}" title="${label}" ${pos===(i?slots.length-1:0)?"disabled":""}><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${i?"M3 6l5 5 5-5":"M3 10l5-5 5 5"}"/></svg></button>`).join("")}</div>
                </div>`;
            }).join("")||'<div class="arrange-none">没有匹配的已启用模型，请更换筛选条件。</div>';
        }
        // A filtered reorder only rearranges the slots belonging to the visible subset.
        function move(from,to,button){
            if(from===to||!rows[slots[from]]||!rows[slots[to]])return;
            const subset=slots.map(idx=>rows[idx]);
            subset.splice(to,0,...subset.splice(from,1));
            slots.forEach((idx,i)=>{rows[idx]=subset[i];});
            draw();
            const item=list.children[slots.indexOf(rows.indexOf(subset[to]))];
            if(!item)return;
            item.scrollIntoView({block:"nearest"});
            if(button)(item.querySelector('[data-move="'+button+'"]:enabled')||item.querySelector("button:enabled"))?.focus({preventScroll:true});
        }
        $("model-arrange").onkeydown=e=>{
            if(e.key==="Enter"&&!e.isComposing&&e.target.tagName==="INPUT")e.preventDefault();
        };
        $("arrange-query").oninput=draw;
        $("arrange-channel").onchange=$("arrange-type").onchange=draw;
        list.onfocusin=e=>{
            if(e.target.type!=="text")return;
            const names=new Set(rows.map(r=>r.group.trim()).filter(Boolean));
            $("arrange-suggestions").innerHTML=[...names].map(name=>`<option value="${esc(name)}"></option>`).join("");
        };
        list.oninput=e=>{
            const row=rows[slots[Number(e.target.closest("[data-pos]").dataset.pos)]];
            if(e.target.tagName==="SELECT"){
                row.override=e.target.value;
                e.target.closest("[data-pos]").querySelector("[data-max-seconds]").disabled=(row.override||row.autoType)!=="video";
            }else if(e.target.hasAttribute("data-max-seconds"))row.maxVideoSeconds=e.target.value;
            else row.group=e.target.value;
        };
        list.onclick=e=>{
            const b=e.target.closest("[data-move]");
            if(!b)return;
            const pos=Number(b.closest("[data-pos]").dataset.pos);
            move(pos,pos+(b.dataset.move==="up"?-1:1),b.dataset.move);
        };
        list.ondragstart=e=>{
            if(!e.target.closest(".arrange-rank"))return e.preventDefault();
            dragging=Number(e.target.closest("[data-pos]").dataset.pos);
            e.dataTransfer.effectAllowed="move";
            e.dataTransfer.setData("text/plain",String(dragging));
        };
        function clearDrop(){list.querySelector(".arrange-target")?.classList.remove("arrange-target");}
        list.ondragover=e=>{
            const item=e.target.closest("[data-pos]");
            if(dragging===null||!item)return;
            e.preventDefault();
            clearDrop();
            item.classList.toggle("arrange-after",Number(item.dataset.pos)>dragging);
            item.classList.add("arrange-target");
        };
        list.ondragend=()=>{dragging=null;clearDrop();};
        list.ondrop=e=>{
            const item=e.target.closest("[data-pos]");
            if(dragging===null||!item)return;
            e.preventDefault();
            clearDrop();
            move(dragging,Number(item.dataset.pos));
            dragging=null;
        };
        draw();
    }
    function channelOptions(c){
        const saved=c.enabled?"启用":"暂停";
        const body=`<p>${esc(c.url)}</p>
            <label>通道状态<select name="enabled">
                <option value="1" ${c.enabled?"selected":""}>启用通道</option>
                <option value="0" ${!c.enabled?"selected":""}>暂停通道</option>
            </select></label>
            <p>当前状态为${saved}。暂停只影响这个通道的新请求，保留原有模型设置。启用后每 6 小时同步一次模型和价格。</p>
            <div class="channel-maintenance">${btn("key","更换密钥",c.id,"secondary")}${btn("removeChannel","移除通道",c.id,"danger")}</div>`;
        form("通道设置 · "+esc(c.name),body,"保存",async f=>{
            const enabled=f.get("enabled")==="1";
            if(enabled!==c.enabled)await change({action:"channel",id:c.id,enabled});
        });
    }
    function channelForm(id) {
        const c=data.channels.find(x=>x.id===id);
        form(c?"更换 "+esc(c.name)+" 密钥":"新增团队通道",
            `<label>接口地址<input type="url" required name="url" id="channel-url" value="${esc(c?.url||"https://www.75api.com/v1")}" ${c?"readonly":""} autocomplete="off" spellcheck="false"></label>
            ${c?"":'<div class="endpoint-choices"><button type="button" data-base="https://www.75api.com/v1">75API</button><button type="button" data-base="https://api.klong.lat/v1">恐龙</button></div>'}
            <label>API 密钥<input type="password" name="key" required autocomplete="new-password" placeholder="粘贴此接口的团队密钥" spellcheck="false"></label>
            <p>${c?"更换密钥会沿用当前模型选择。请先等待已提交的任务结束。":"只读取此密钥有权使用的模型。恐龙的视频模型请使用视频分组密钥。"}密钥在本机加密保存，不发送给员工。</p>`,
            "获取模型",async f=>{
                const result=await api("/office",{action:"connect",id,url:f.get("url"),key:f.get("key")});
                chooseChannel(result.id);
                go("models");
                toast(result.warning||"已获取 "+result.count+" 个模型");
            });
        for(const b of $("modal").querySelectorAll("[data-base]"))b.onclick=()=>{$("channel-url").value=b.dataset.base;};
    }
    function inspectTariff(model) {
        const rows=pricesFor({model});
        const c=data.channels.find(channel=>channel.items.some(item=>item.model===model));
        if(!c)return toast("模型已移除，请刷新后重试。");
        const variants=c.items.find(item=>item.model===model)?.variants||[];
        function breakdown(r){
            if(r.unit!=="tokens")return "";
            const names={p:"输入",c:"输出",cr:"缓存命中",cc:"写入缓存",cc1h:"1h 缓存",cc12h:"12h 缓存",ai:"音频",img:"图片",img_cr:"图片缓存"};
            return [r.terms,r.long].filter(Boolean).map((terms,i)=>
                '<small>'+(i?"输入超过 "+r.maxInput+" 时 · ":"")+Object.entries(terms).map(([k,v])=>names[k]+" "+cash(v/1e6)).join(" · ")+'</small>'
            ).join("");
        }
        const html=rows.map(([key,r])=>'<div class="tariff-item"><b>'+esc(priceText(r))+'</b>'+breakdown(r)+'<div class="actions">'+
            (r.source==="custom"?tag("手动设置")+btn("delete-rate","恢复同步",key,"danger"):tag(r.source==="sample"?"历史参考":"自动同步"))+
            btn("rate","手动设置",key)+'</div></div>').join("");
        const alternatives=variants.length?'<p>平台分组报价 · '+btn("group","选择计费分组",c.id)+'</p>'+
            variants.map(v=>'<div class="tariff-item"><b>'+esc(v.group)+'</b>'+v.rules.map(r=>'<p>'+esc(priceText(r))+'</p>'+breakdown(r)).join("")+'</div>').join(""):"";
        const pending=variants.length?'<p>分组尚未确认，以下价格仅供对照，暂不作为费用估算。</p>':'<p>暂无匹配的自动价格。</p>';
        form("价格详情",'<p>'+esc(model)+'</p>'+(html||pending+btn("rate","补充单价",model))+alternatives+
            '<p>单价变动仅影响新任务。平台回传扣费或人工核账优先。</p>',"完成",async()=>{});
    }
    function options(items,selected,action,label){
        return `<div class="segments" role="group" aria-label="${label}">${items.map(([id,title])=>
            `<button type="button" data-act="office-${action}" data-id="${id}" aria-pressed="${selected===id}">${title}</button>`).join("")}</div>`;
    }
    function dateControls(){
        return `<div class="range">${dates(range.start,range.end)}${peoplePicker(range.owner)}${channelPicker(range.origin)}</div>`;
    }
    function metricCard(key,pic,title,value,unit,note){
        return `<button class="metric ${key}" type="button" data-act="office-drill" data-id="${key}" title="${title} · ${value}${unit}，查看明细">
            <span class="metric-title">${icon(pic,16)}${title}${icon("arrow",15)}</span>
            <span class="figure"><strong class="${value.length>11?"dense":""}">${value}</strong>${unit?`<span>${unit}</span>`:""}</span>
            <small title="${note}">${note}</small>
        </button>`;
    }
    function metrics(t){
        const note=t.unknown?count(t.unknown)+" 笔待定价 · 已知扣费 "+cash(t.paid):"已知扣费 "+cash(t.paid)+" · 估算 "+cash(t.estimated);
        return `<div class="metrics">
            ${metricCard("fees","bolt","费用消耗",amount(t),"",note)}
            ${metricCard("calls","pulse","调用次数",compact(t.calls),"次","已完成 "+count(t.done)+" 次")}
            ${metricCard("video","video","视频时长",compact(t.seconds),"秒","视频请求 "+count(t.videos)+" 次")}
            ${metricCard("image","boards","图片数量",compact(t.images),"张","图片请求 "+count(t.pictures)+" 次")}
        </div>`;
    }
    function usageChart(){
        const key=measures[metric];
        return `<div class="chart-bar"><h2>${icon("pulse",17)}用量趋势</h2>
            ${options([["calls","次数"],["seconds","秒数"],["images","张数"]],metric,"metric","选择统计用量")}</div>
            <div class="chart-sub">${series.period} · ${key[0]}（${key[1]}）</div>
            ${chart("usage",series.bins,[metric],key[0]+"趋势")}`;
    }
    function memberCosts(records){
        const byMember=new Map();
        for(const member of state().members){
            if(!range.owner||member.codeId===range.owner)byMember.set(member.codeId,{...blank(),id:member.codeId,name:member.name,member});
        }
        for(const job of records){
            if(!byMember.has(job.owner))byMember.set(job.owner,{...blank(),id:job.owner,name:job.label});
            accumulate(byMember.get(job.owner),job);
        }
        const people=[...byMember.values()].sort(bySpend);
        const online=new Set(state().devices.map(device=>device.id));
        const rows=people.map(r=>{
            const name=`<span class="member-name" title="${esc(r.name)}">${esc(r.name)}</span>`;
            const status=!r.member?"已解绑":!r.member.active?"停用":online.has(r.member.id)?"在线":"离线";
            return `<tr><td>${btn("person",name,r.id,"member-link","person")}</td><td>${tag(status,status==="在线"?"":"mute")}</td>
                <td>${count(r.done)} / ${count(r.calls)}</td><td>${count(r.seconds)} 秒</td><td>${count(r.images)} 张</td>
                <td>${cash(r.paid)}</td><td>${cash(r.estimated)}</td>
                <td><b>${amount(r)}</b>${r.unknown&&r.calls!==r.unknown?`<span class="pending" title="另有 ${r.unknown} 笔待定价">+${r.unknown} 待定</span>`:""}</td></tr>`;
        });
        const hostInfo=people.filter(r=>r.member&&online.has(r.member.id)).length+" / "+people.filter(r=>r.member).length+" 台在线";
        const info=`<div class="member-menu"><small>${hostInfo}</small>${button("page","成员管理","team","link","arrow")}</div>`;
        return card("成员消耗",rows.length?table(["成员","设备","成功 / 调用","视频时长","图片","已知扣费","估算","费用合计"],rows):
            '<p class="no-people">还没有已绑定设备或生成记录。</p>',info);
    }
    function homeTile(target,pic,label,value,unit,detail){
        return `<button type="button" class="metric" data-act="page" data-id="${target}" title="${esc(label+" · "+detail)}">
            <span class="metric-title">${icon(pic,17)}${esc(label)}${icon("arrow",15)}</span>
            <span class="figure"><strong class="${value.length>10?"dense":""}">${esc(value)}</strong><span>${esc(unit)}</span></span>
            <small>${esc(detail)}</small></button>`;
    }
    function feeChart(home=false){
        const {bins,totals,period}=series;
        const hint=error?"费用数据暂时无法读取":!data.jobs.length?"暂无消耗，托管生成后将在这里显示":"";
        const legend='<div class="legend"><span>已知扣费</span><span>估算</span></div>';
        const pending=totals.unknown?" · "+count(totals.unknown)+" 笔待定价":"";
        const summary=error?"":(home?"合计 "+amount(totals)+" · "+period:period+" · 金额（美元）")+pending;
        return `<section class="chart">
            <div class="chart-bar"><h2>${icon("trend",17)}${home?"费用消耗":"费用消耗趋势"}</h2>
                ${home?dates(homePeriod.start,homePeriod.end):legend}</div>
            <div class="chart-sub">${home?legend:""}<span title="${summary}">${summary}</span></div>
            ${chart("fees",bins,["paid","estimated"],"已知扣费与估算费用",hint)}
        </section>`;
    }
    function modelLink(model){
        const text=`<span class="member-name" title="${esc(model)}">${esc(model)}</span>`;
        return btn("model-detail",text,model,"member-link model-link","models");
    }
    function modelUsage(records){
        const groups=new Map();
        for(const job of records){
            let row=groups.get(job.model);
            if(!row){
                row={...blank(),name:job.model,owners:new Set()};
                groups.set(job.model,row);
            }
            row.owners.add(job.owner);
            accumulate(row,job);
        }
        return [...groups.values()].sort(bySpend).map(r=>{
            const other=r.calls-r.videos-r.pictures;
            const units=[r.videos&&count(r.seconds)+" 秒",r.pictures&&count(r.images)+" 张",other&&count(other)+" 次"].filter(Boolean).join(" / ");
            const unpriced=r.unknown&&r.unknown<r.calls?`<span class="pending" title="另有 ${r.unknown} 笔待定价">+${r.unknown} 待定</span>`:"";
            return `<tr><td>${modelLink(r.name)}</td><td>${count(r.owners.size)} 人</td>
                <td>${count(r.calls)} 次</td><td>${units}</td>
                <td>${r.unknown===r.calls?"—":cash(r.paid)}</td><td>${r.unknown===r.calls?"—":cash(r.estimated)}</td>
                <td><b>${amount(r)}</b>${unpriced}</td></tr>`;
        });
    }
    function modelHistory(records){
        return records.map(j=>{
            const basis=j.actual!=null?(j.basis==="manual"?"人工核对":j.basis==="reported"?"个人通道回报":"平台实扣"):j.estimate!=null?"估算":"待定价";
            const usage=j.seconds?count(j.seconds)+" 秒":j.images?count(j.images)+" 张":"1 次";
            return `<tr><td>${modelLink(j.model)}</td><td title="${esc(new Date(j.started).toLocaleString("zh-CN"))}">${when(j.started)}</td>
                <td>${esc(j.label)} · ${esc(channelName(j))}</td><td>${esc(j.resolution)} ${usage}</td>
                <td>${esc(states[j.status]||j.status)}</td><td>${basis}</td>
                <td><b>${cash(j.actual??j.estimate)}</b></td></tr>`;
        });
    }
    function memberModels(records){
        const groups=new Map(),names=members();
        for(const job of records){
            const key=JSON.stringify([job.owner,job.model,channelId(job)]);
            if(!groups.has(key))groups.set(key,{...blank(),key,name:names[job.owner]||job.label,model:job.model,owner:job.owner,origin:job.origin,channelName:channelName(job)});
            accumulate(groups.get(key),job);
        }
        const rows=[...groups.values()].sort((a,b)=>a.name.localeCompare(b.name,"zh-CN")||a.owner.localeCompare(b.owner)||bySpend(a,b));
        return rows.map(r=>{
            const name='<span class="member-name" title="'+esc(r.name)+'">'+esc(r.name)+'</span>';
            const model='<span class="member-name" title="'+esc(r.model)+'">'+esc(r.model)+'</span>';
            const pending=r.unknown&&r.unknown<r.calls?'<span class="pending" title="另有 '+r.unknown+' 笔待定价">+'+r.unknown+' 待定</span>':"";
            return `<tr><td>${btn("pair",model,r.key,"member-link model-link","models")}</td>
                <td>${btn("select-member",name,r.owner,"member-link","person")}</td>
                <td>${tag(esc(channelName(r)),r.origin==="local"?"":"mute")}</td>
                <td title="成功生成 ${r.done} 次，共计入 ${r.calls} 次调用">${count(r.done)} / ${count(r.calls)}</td>
                <td>${r.unknown===r.calls?"—":cash(r.paid)}</td><td>${r.unknown===r.calls?"—":cash(r.estimated)}</td>
                <td><b>${amount(r)}</b>${pending}</td></tr>`;
        });
    }
    function modelTable(){
        const detail=modelView==="history",personal=modelView==="member";
        const headings=personal?["模型","成员","通道","成功 / 调用","已知扣费","估算","消耗合计"]:
            detail?["模型","提交时间","成员 · 通道","画质 / 用量","任务状态","计费依据","消耗金额"]:
            ["模型","使用人数","调用次数","请求用量","已知扣费","估算","消耗合计"];
        const rows=personal&&!error?memberModels(series.records):detail?modelHistory(series.records):modelUsage(series.records);
        const controls=`<div class="model-tools">${options([["member","按成员"],["summary","按模型"],["history","按次"]],modelView,"model-view","查看模型记录")}
            ${btn("all-records","任务明细","","link","right")}</div>`;
        const emptyRow=`<tr><td class="no-models" colspan="7">${error?"使用记录暂时无法读取":"所选范围暂无模型使用记录"}</td></tr>`;
        return card("模型使用记录",table(headings,rows.length?rows:[emptyRow]),controls);
    }
    function shared(){
        const {snapshots}=state();
        const items=snapshots.slice(0,3).map(b=>`<button class="latest" type="button" data-act="${b.damaged?"page":"view"}" data-id="${b.damaged?"boards":esc(b.id)}" title="${esc(b.title)}">
            <span class="thumb">${icon("boards",19)}</span>
            <span class="board-title"><b>${esc(b.title)}</b><small>${esc(b.author)} · ${b.damaged?"快照异常":count(b.count||0)+" 个节点"}</small></span>
            <time>${when(b.updated)}</time>${icon("arrow",14)}</button>`).join("");
        return `<section class="recent-files"><div class="chart-bar"><h2>${icon("library",17)}最近共享</h2>
            ${button("page","查看全部","boards","link","right")}</div>
            <div class="recent-list">${items||'<p class="no-people">成员共享画布后会显示在这里</p>'}</div></section>`;
    }
    function teamOverview(){
        const {members,devices,snapshots,address,events,codes}=state();
        const live=new Map(devices.map(d=>[d.id,d]));
        const today=dayKey(new Date());
        const active=members.filter(m=>live.has(m.id)).length;
        const pending=codes.filter(c=>c.active&&!c.bound).length;
        const logins=events.filter(e=>e.action==="设备上线"&&dayKey(new Date(e.time))===today).length;
        series=aggregate(data?.jobs||[],homePeriod);
        const usage=data?.rules.map(r=>(r.combined??r.usage).month)||[];
        const known=usage.reduce((sum,r)=>sum+r.money,0);
        const unknown=usage.reduce((sum,r)=>sum+r.unknown,0);
        const calls=usage.reduce((sum,r)=>sum+r.calls,0);
        const spending=homeTile("fees","budget","本月总消耗",error?"暂不可用":unknown&&unknown===calls?"待定价":cash(known),"",
            unknown?unknown+" 笔待定价":"全员 "+count(calls)+" 次 · 含估算");
        if(data)$("actions").innerHTML=(!data.configured?btn("key","新增通道","","primary"):"")+'<div class="range">'+peoplePicker(homePeriod.owner)+channelPicker(homePeriod.origin)+'</div>'+button("issue","生成兑换码","",data.configured?"primary":"secondary","add");
        $("caption").textContent=address?"办公网络 · "+address:"仅本机运行";
        return `<div class="metrics">
            ${homeTile("team","devices","在线设备",count(active),"/ "+count(members.length)+" 台",pending?pending+" 个兑换码待激活":count(members.filter(m=>m.active).length)+" 台授权有效")}
            ${homeTile("boards","boards","共享画布",count(snapshots.length),"张",snapshots.reduce((n,item)=>n+(item.count||0),0)+" 个画布节点")}
            ${homeTile("logs","pulse","今日上线",count(logins),"次","查看操作日志")}
            ${spending}
        </div>
        <div class="charts team-charts">${feeChart(true)}${shared()}</div>
        ${modelTable()}`;
    }
    function overview(){
        series=aggregate(data.jobs,range);
        $("caption").textContent="全员托管 · 含历史个人记录";
        $("actions").innerHTML=dateControls();
        return metrics(series.totals)+`<div class="charts">${feeChart()}
            <section class="chart" id="usage-panel">${usageChart()}</section>
        </div>`+memberCosts(series.records);
    }
    function render(page){
        if(!data&&!(page==="home"&&error)){
            $("content").innerHTML=error?empty("alert","暂时无法读取数据",esc(error),button("refresh","重试","","secondary","refresh")):
                '<div class="loading" role="status">正在读取数据…</div>';
            return;
        }
        $("content").innerHTML=({home:teamOverview,fees:overview,library,costs,budget,models})[page]();
        if(page==="home"||page==="fees")enableChart($("fees"),series.bins);
        if(page==="fees")enableChart($("usage"),series.bins);
        if(page==="models" && $("catalog-channel")){
            $("catalog-channel").onchange=e=>{chooseChannel(e.target.value);render(page);};
            $("catalog-filter").onchange=e=>{modelFilter=e.target.value;checked.clear();resetList();render(page);};
            const updateBulk=()=>{
                const c=activeChannel(),items=bulkItems($("bulk-scope").value,c,catalogView(c));
                for(const [action,enabled] of [["enableMany",true],["disableMany",false]]){
                    const button=document.querySelector('[data-act="office-'+action+'"]');
                    const count=items.filter(item=>data.disabled.includes(item.model)===enabled).length;
                    button.disabled=!count;
                    button.hidden=!count;
                    button.title=(enabled?"启用":"停用")+" "+count+" 个已添加模型，保留通道开关状态";
                }
            };
            if($("bulk-scope")){
                $("bulk-scope").onchange=e=>{bulkScope=e.target.value;updateBulk();};
                updateBulk();
            }
            if($("listing"))$("listing").onchange=e=>{
                const item=e.target.dataset.pickModel;
                if(!item)return;
                if(e.target.checked)checked.add(item);else checked.delete(item);
                render(page);
            };
        }
        for(const id of ["phase","kind","owner","group","origin"]){
            const control=$(id);
            if(!control)continue;
            control.onchange=()=>{
                const value=control.value;
                if(!control.validity.valid){control.reportValidity();return;}
                if(page==="home"){
                    homePeriod[id]=value;
                }else if(page==="fees"){
                    range[id]=value;
                }else{
                    if(id==="phase")phase=value;
                    if(id==="kind")kind=value;
                    if(id==="group")group=value;
                    if(id==="owner")owner=value;
                    if(id==="origin")origin=value;
                }
                resetList();
                render(page);
            };
        }
    }
    async function action(k,id){
        if(k==="reset")return go("costs");
        if(k==="range")return chooseDates();
        if(k==="organize")return organizeModels();
        if(k==="channelOptions")return channelOptions(activeChannel());
        if(k==="clearSearch"){
            $("search").value="";$("search").dispatchEvent(new Event("input"));
            return;
        }
        if(k==="showAll"||k==="showFilter"){
            if(k==="showAll")catalogType="all";
            modelFilter=k==="showFilter"?id:"";
            checked.clear();resetList();render("models");
            return;
        }
        if(k==="category"&&Object.hasOwn(categoryNames,id)){
            catalogType=id;
            checked.clear();
            resetList();
            render("models");
            document.querySelector('[data-act="office-category"][aria-pressed="true"]')?.focus({preventScroll:true});
            return;
        }
        if(k==="model-view"){
            modelView=id;resetList();
            render("home");
            document.querySelector('[data-act="office-model-view"][aria-pressed="true"]')?.focus({preventScroll:true});
            return;
        }
        if(k==="select-member"){
            homePeriod.owner=id;resetList();render("home");return;
        }
        if(k==="pair"){
            const [owner,model,origin]=JSON.parse(id);
            return go("costs","",model,{...homePeriod,owner,origin,phase:"billing",exactModel:model});
        }
        if(k==="model-detail"||k==="all-records"){
            const model=k==="model-detail"?id:"";
            return go("costs","",model,{...homePeriod,phase:"billing",exactModel:model});
        }
        if(k==="metric"){
            metric=id;
            $("usage-panel").innerHTML=usageChart();
            enableChart($("usage"),series.bins);
            $("usage-panel").querySelector('[aria-pressed="true"]').focus({preventScroll:true});
            return;
        }
        if(k==="drill"||k==="person"){
            const kind=k==="drill"&&["video","image"].includes(id)?id:"";
            return go("costs","","",{...range,owner:k==="person"?id:range.owner,phase:"billing",kind});
        }
        if(k==="history"){
            const records=await api("/snapshots/"+id+"/history");
            form("画布历史",records.length?'<div class="revisions">'+records.map(r=>btn("revision",esc(new Date(r.saved).toLocaleString("zh-CN"))+"　查看",id+"/"+r.key)).join("")+'</div>':"<p>尚无更早的共享记录。</p>","完成",async()=>{});
        }
        if(k==="revision"){
            const graph=await api("/snapshots/"+id);
            $("modal").close();
            const {openViewer}=await import("./viewer.js");
            openViewer(graph,icon);
        }
        if(k==="key")return channelForm(id);
        if(k==="tariff")return inspectTariff(id);
        if(k==="group"){
            const c=data.channels.find(channel=>channel.id===id);
            if(!c)return toast("请选择具体通道");
            if(c.groupSets?.length){
                const fields=c.groupSets.map((set,i)=>`<label>${esc(set.example)} 等 ${set.count} 个模型
                    <select name="choice-${i}"><option value="">自动识别</option>
                    ${set.options.map(g=>`<option value="${esc(g)}" ${g===set.selected?"selected":""}>${esc(g)}</option>`).join("")}
                    </select></label>`).join("");
                return form("计费分组 · "+esc(c.name),fields+
                    '<p>请按平台实际分组分别选择。自动识别仍有多个报价时会显示范围，暂不计入估算。单一报价模型自动匹配。</p>',
                    "同步价格",f=>change({action:"group",id,choices:c.groupSets.map((set,i)=>({id:set.id,group:f.get("choice-"+i)}))}));
            }
            return form("计费分组 · "+esc(c.name),'<label>令牌分组<select name="group">'+
                ["",...c.groups].map(g=>'<option value="'+esc(g)+'" '+(g===c.group?"selected":"")+'>'+esc(g||"自动识别")+'</option>').join("")+
                '</select></label><p>价格有多个分组倍率时，请按平台令牌的实际分组选择。分组只用于估算，不会改变令牌的权限。</p>',
                "同步价格",f=>change({action:"group",id,group:f.get("group")}));
        }
        if(k==="removeChannel")return form("移除 "+esc(activeChannel().name),"密钥和可用模型将被移除，历史账单保留。未完成的任务将无法继续查询。","确认移除",async()=>{
            await change({action:k,id});chooseChannel("");
        });
        if(k==="enableMany"||k==="disableMany"){
            const c=activeChannel(),enabled=k==="enableMany";
            const models=bulkItems($("bulk-scope").value,c,catalogView(c))
                .filter(item=>data.disabled.includes(item.model)===enabled).map(item=>item.model);
            if(!models.length)return;
            const result=await api("/office",{action:"bulkModels",enabled,models});
            toast("已"+(enabled?"启用":"停用")+result.count+" 个模型");
            return refresh();
        }
        if(["sync","channel","toggle","addAll","addFiltered","addSelected","addOne"].includes(k)){
            const c=activeChannel();
            if(k==="addSelected"&&!checked.size)return toast("请先勾选模型");
            const names=k==="addFiltered"?catalogView(c).items.filter(m=>!m.added).map(m=>m.model):[...checked];
            if(k==="addFiltered"&&!names.length)return toast("当前筛选结果中没有待添加的模型");
            const body=k==="toggle"?{action:"model",model:id,enabled:data.disabled.includes(id)}:
                k==="sync"?{action:"sync",id}:k==="channel"?{action:k,id,enabled:!c.enabled}:
                k==="addAll"?{action:"addModels",id:c.id,all:true}:
                {action:"addListed",models:k==="addOne"?[id]:names};
            const result=await api("/office",body);
            if(k.startsWith("add")){
                checked.clear();
                if(k!=="addOne"||catalogView(c).items.filter(item=>!item.added).length===1){
                    modelFilter=c.enabled?"live":"";
                    resetList();
                }
            }
            toast(result.warning||(k==="sync"?"已同步 "+result.count+" 个模型":k.startsWith("add")?"已添加模型":"已保存"));
            return refresh();
        }
        if(k==="rate"){
            const rate=data.rates[id]||{};
            const model=id.split("|")[0];
            form("编辑参考单价",'<label>模型 ID<input required name="model" value="'+esc(model)+'" '+(rate.unit?"readonly":"")+'></label><div class="pair"><label>请求画质<input name="resolution" value="'+esc(rate.resolution)+'" placeholder="留空适用全部" '+(rate.unit?"readonly":"")+'></label><label>计费单位<select name="unit">'+
                Object.entries(units).map(([key,title])=>'<option '+(key===rate.unit?"selected":"")+' value="'+key+'">按'+title+'</option>').join("")+'</select></label></div><label>单价（美元）<input type="number" min="0" step="0.000001" required name="price" value="'+esc(rate.unit==="tokens"?"":rate.price)+'"></label><p>同一模型优先匹配具体画质，再使用适用全部画质的价格。保存只影响新任务。</p>',"保存",f=>change({action:"rate",...Object.fromEntries(f)}));
        }
        if(k==="delete-rate")form("恢复自动同步","<p>"+esc(id)+" 将改用平台费率。已有账单保持不变。平台无报价时标记为待定价。</p>","恢复同步",()=>change({action:"removeRate",model:id.split("|")[0],...data.rates[id]}));
        if(k==="policy"){
            const row=data.rules.find(r=>r.id===id&&!r.deleted);
            if(!row)throw Error("该成员已不存在，请刷新列表。");
            const p=row.policy;
            form("托管额度 · "+esc(row.label),
                ["Calls","Seconds","Money"].map((field,i)=>'<div class="pair">'+["day","month"].map((period,j)=>moneyField(period+field,(j?"每月":"每日")+["次数","视频秒数","金额（美元）"][i],p[period+field],i===2)).join("")+'</div>').join("")+
                "<p>空白为不限，0 为禁止新增相应用量。按管理主机本地时间结算。</p>","保存并同步",f=>change({action:"policy",id,...Object.fromEntries(f),managed:true}));
        }
        if(k==="adjust"){
            const job=data.jobs.find(j=>j.id===id);
            form("核对账单",'<p>'+esc(job.label)+" · "+esc(job.model)+" · "+when(job.started)+'</p><p>原估算 '+cash(job.estimate)+'</p><label>实际净扣费（美元）<input name="cost" type="number" step="0.000001" min="0" required value="'+esc(job.actual)+'"></label><p>请对照平台账单。未扣款或已全额退款时输入 0。手动核对值会保留。</p>',"确认金额",f=>change({action:"reconcile",id,cost:f.get("cost")}));
        }
        if(k==="csv")dumpCsv([["任务编号","提交时间","成员","成员编号","通道","模型","画质","秒数","张数","状态","估算 $","已知扣费 $","计费依据","计入金额 $"],...jobs().map(j=>[j.id,new Date(j.started).toLocaleString("zh-CN"),j.label,j.owner,channelName(j),j.rawModel||j.model,j.resolution,j.seconds,j.images,states[j.status],j.estimate,j.actual,({manual:"人工核对",provider:"平台实扣",reported:"个人通道回报"})[j.basis]??(j.estimate!=null?"估算":"待定价"),billable(j)?j.actual??j.estimate:0])]);
        if(k==="upload")form("添加共享素材",'<label>图片或视频<input type="file" required name="file" accept="image/*,video/*"></label><label>素材名称<input name="name" placeholder="默认使用文件名"></label><label>分类<select name="group">'+Object.entries(groups).map(([key,v])=>'<option value="'+key+'">'+v+'</option>').join("")+'</select></label><label>别名<input name="aliases" placeholder="例如 C01，分面姑娘，姑娘双手"></label><p>已激活的团队成员可以下载和引用原文件。</p>',"上传",async f=>{
            const file=f.get("file");await asset(null,file,{name:f.get("name")||file.name,group:f.get("group"),aliases:f.get("aliases")});toast("已添加共享素材");
        });
        if(k==="remove-asset")form("删除共享素材","<p>将从管理主机删除原件，已导入成员画布的副本会保留。</p>","删除",async()=>{
            await api("/office/assets/"+id,null,"DELETE");
            if(media.has(id))URL.revokeObjectURL(media.get(id));media.delete(id);
        });
    }
    return {supports,load,clear,render,action};
}
