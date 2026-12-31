import { app, BrowserWindow, dialog, ipcMain, Menu, net, shell, Tray } from "electron";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fork, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startChannel } from "./channel.mjs";
import { desktopUpdates } from "./updates.mjs";
import { desktopPaths } from "./storage-paths.mjs";

const dir = app.getAppPath();
const home = join(process.env.LOCALAPPDATA, "Canvas75Desktop");
const state = join(home, "state");
const icon = join(dir, "canvas.ico");
const origin = "http://127.0.0.1:17571";
const preload = join(dir, "preload.cjs");
const webPreferences = { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false, preload };
mkdirSync(state, { recursive: true });
app.setPath("userData", join(home, "browser"));
app.setAppUserModelId("cn.canvas75.desktop");
app.setName("Canvas 75");
let host, channel, win, tray, download, pendingSetup, paths;
let quitting = false, activated = false, ready = false;
// A local pause takes priority over the managed default for this activation and workspace.
const syncFile=join(state,"personal-workspace.json");
let workspaceScope="",personalSync=false,workspaceMenu,workspaceChoice="auto";
function showWorkspaceStatus(on){
    personalSync=!!workspaceScope&&(workspaceChoice==="on"||(workspaceChoice==="auto"&&on));
    if(workspaceMenu){workspaceMenu.enabled=!!workspaceScope;workspaceMenu.checked=personalSync;}
    tray?.setToolTip(personalSync?"Canvas 75 · 自用设备 · 已开启画布同步、后台编辑和生成":"Canvas 75 · 无限画布");
}
function bindWorkspace(access){
    const scope=access?.mode==="online" && access.id && access.credential && access.certificate ?
        createHash("sha256").update(JSON.stringify([access.id,access.address,access.credential,access.certificate,paths.workspace()])).digest("hex"):"";
    if(scope===workspaceScope)return;
    workspaceScope=scope;
    workspaceChoice="auto";
    if(scope){
        try {
            const saved=JSON.parse(readFileSync(syncFile,"utf8"));
            if(saved.scope===scope)workspaceChoice=saved.paused?"off":"on";
        }catch{}
    }
    showWorkspaceStatus(false);
}
function chooseWorkspaceSync(item){
    if(!activated||!workspaceScope){item.checked=personalSync;return;}
    try {
        writeFileSync(syncFile,JSON.stringify({scope:workspaceScope,paused:!item.checked}),{mode:0o600});
        workspaceChoice=item.checked?"on":"off";
        showWorkspaceStatus(item.checked);
        if(win&&!win.isDestroyed())win.webContents.send("canvas75:changed","profile");
    } catch {
        item.checked=personalSync;
        dialog.showErrorBox("同步设置未保存","无法写入当前设备的设置目录。");
    }
}
const local = url => URL.canParse(url) && new URL(url).origin === origin;
const localSession = randomBytes(32).toString("hex");
const catalogSession = randomBytes(32).toString("hex");
const calls = new Map();
function hostCall(action,value) {
    if (!host?.connected) return Promise.reject(Error("桌面服务未连接。"));
    const requestId = randomUUID();
    return new Promise((resolve,reject)=>{
        calls.set(requestId,{resolve,reject});
        host.send({requestId,action,value},error=>{
            if(error){calls.delete(requestId);reject(Error("桌面服务未连接。"));}
        });
    });
}
function updateAccess(mode) {
    if (quitting) return;
    if (mode!=="locked" && mode!=="readonly") {
        if (activated && !sync) void syncPolicy().catch(()=>{});
        return;
    }
    clearTimeout(profileRetry);
    bindWorkspace(null);
    channel?.lock();
    if (!activated || !win || win.isDestroyed()) return;
    activated=false;
    win.webContents.send("canvas75:locked");
    win.webContents.reload();
}
let sync, profileRetry, sendingUsage, changeTimer;
function policyChanged(){
    // Collapse rapid toggles, but never drop a change arriving during a refresh.
    clearTimeout(changeTimer);
    changeTimer=setTimeout(async()=>{
        if(sync)await sync.catch(()=>{});
        if(!quitting && ready && activated && win && !win.isDestroyed())await syncPolicy().catch(()=>{});
    },65);
}
function sendUsage(owner) {
    if (sendingUsage) return;
    sendingUsage=(async()=>{
        for(let page=0;page<8 && !quitting;page++){
            const entries=await hostCall("usage-pending",owner);
            if(!entries?.length)return;
            const ids=await channel.sendUsage(owner,entries);
            if(!ids.length)return;
            await hostCall("usage-ack",ids);
            if(entries.length<16)return;
        }
    })().catch(()=>{ /* Retry unacknowledged records at the next connection check. */ })
        .finally(()=>{sendingUsage=undefined;});
}
function retryProfile(){
    clearTimeout(profileRetry);
    if(quitting)return;
    profileRetry=setTimeout(async()=>{
        if(quitting || !ready || !activated || !win || win.isDestroyed())return;
        await syncPolicy(true).catch(()=>{});
    },15000);
}
async function syncPolicy(recheck=false) {
    if(sync)return sync;
    sync=(async()=>{
        const access=await hostCall(recheck?"authorize":"access");
        if(!usable(access))return false;
        clearTimeout(profileRetry);
        const previous=JSON.stringify(channel.profile);
        try {
            await channel.connect(access);
            if(!usable(await hostCall("access")))return false;
            bindWorkspace(access);
            if(channel.configured)await hostCall("channel-ready","managed");
            else await hostCall("channel-unavailable");
            if(access.mode==="online" && access.certificate && !channel.profile.unavailable)sendUsage(access.id);
        } catch (error) {
            channel.lock();
            if(error.status===401 || error.status===403){await hostCall("revoke");return false;}
            await hostCall("channel-unavailable").catch(()=>{});
        }
        if(activated && win && !win.isDestroyed() && previous!==JSON.stringify(channel.profile))
            win.webContents.send("canvas75:changed","profile");
        return true;
    })().finally(()=>{sync=undefined;retryProfile();});
    return sync;
}
function usable(state){
    return state?.mode==="online" || (state?.mode==="offline" && !!state.id);
}
async function authorize(){
    return usable(await hostCall("authorize"));
}
function processMessage(message) {
    if(message.type==="studio-result"){
        const call=calls.get(message.requestId);
        calls.delete(message.requestId);
        if(message.error)call?.reject(Error(message.error));else call?.resolve(message.result);
        return true;
    }
    if(message.type==="studio-access"){updateAccess(message.mode);return true;}
    if(message.type==="studio-change"){
        if(activated && win && !win.isDestroyed())win.webContents.send("canvas75:changed","tasks");
        return true;
    }
    return false;
}
function show() {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}
function showManagedChannel() {
    if(!activated)return;
    show();
    const offline=channel.profile.unavailable;
    const detail=offline?"当前无法连接管理后台。重新连接后才能提交生成任务。":
        !channel.profile.configured?"请管理员在「API配置」中填写团队密钥。":
        !channel.configured?"暂时没有可用模型，请联系管理员。":"当前可用模型 "+channel.profile.models.length+" 个。密钥、模型和额度由管理员统一配置。";
    void dialog.showMessageBox(win,{type:"info",message:"团队托管",detail});
}
function fail(message) {
    if (quitting) return;
    dialog.showErrorBox("Canvas 75", message);
    app.quit();
}
function startWorkbench() {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", INFINITE_CANVAS_DESKTOP_HOST: "1",
        USERPROFILE: state, HOME: state, NO_PROXY: "127.0.0.1,localhost", CANVAS75_ACTIVATION_DIR: state,
        CANVAS75_LOCAL_SESSION: localSession, CANVAS75_CATALOG_SESSION: catalogSession, CANVAS75_STUDIO: "1",
        CANVAS75_POLL_LOG: join(state, "video-poll.log") };
    delete env.OPENAI_API_KEY;
    delete env.CANVAS75_DEV_API_KEY;
    const cli = join(dir, "cli");
    host = fork(join(cli, "dist/index.js"), ["serve", "--port", "17571", "--data-dir", paths.workspace()], {
        env, execPath: process.execPath, execArgv: [], cwd: cli, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    host.on("message", async message => {
        if(message?.type==="cloud-auth"){
            const {nonce,body,action}=message;
            if(!["check","claim"].includes(action)||typeof body!=="string")return;
            const child=host;
            const reply={type:"cloud-reply",nonce,status:0};
            try{
                const {origin:cloud}=JSON.parse(readFileSync(join(dir,"cloud-config.json"),"utf8"));
                if(!/^https:\/\/canvas75-license-[a-f0-9]+\.[a-z0-9-]+\.workers\.dev$/.test(cloud))throw Error("CLOUD_ADDRESS");
                const response=await net.fetch(cloud+"/v1/"+action,{method:"POST",redirect:"error",credentials:"omit",
                    signal:AbortSignal.timeout(5000),headers:{"Content-Type":"application/json"},body});
                reply.status=response.status;
                if(response.ok)reply.receipt=await response.json();
            }catch{ /* The signed local receipt governs disconnected use. */ }
            if(child?.connected)child.send(reply,()=>{});
            return;
        }
        if (!message || processMessage(message) || quitting) return;
        if (message.type !== "ready" || message.url !== origin) {
            return fail(message.code === "EADDRINUSE" ? "桌面版端口 17571 已被占用，请关闭占用端口的程序。" :
                message.code === "WORKSPACE_LOCKED" ? "桌面版工作区正被使用，请稍后再试。" : "无法打开工作区，请检查本机存储。");
        }
        try {
            channel = await startChannel(state, origin, async()=>(await hostCall("access"))?.mode==="online", catalogSession, paths.workspace(), policyChanged);
            if (quitting) return channel.close();
            ready = true;
            await win.loadURL(origin + "/canvas");
        } catch (e) {
            fail(e.code === "EADDRINUSE" ? "画布本地端口 17575 已被占用。" : "无法打开画布，请检查本机存储并重新启动。");
        }
    });
    host.once("exit", () => {
        for (const call of calls.values()) call.reject(Error("桌面服务已断开。"));
        calls.clear();
        host = undefined;
        if (quitting) app.quit();
        else fail("桌面版本地服务已停止，请重新打开软件。");
    });
    host.once("error", () => { if (!host?.pid) host = undefined; fail("无法启动本地服务，请检查安装文件。"); });
}

function init() {
    Menu.setApplicationMenu(null);
    const { repository } = JSON.parse(readFileSync(join(dir, "UPDATE_SOURCE.json"), "utf8"));
    const updates = desktopUpdates(state, app.getVersion(), readFileSync(join(dir, "publisher.pem"), "utf8"),
        repository, (url, options) => net.fetch(url, options));
    void updates.cleanCache().catch(() => {});
    const welcomeTitle = "AI内容制作组";
    win = new BrowserWindow({ title: welcomeTitle, icon, width: 1440, height: 910, minWidth: 900, minHeight: 630,
        titleBarStyle: "hidden", titleBarOverlay: { height: 36, color: "#00000000", symbolColor: "#edece8" },
        show: false, backgroundColor: "#0b0b0d", webPreferences });
    const wc = win.webContents;
    ipcMain.on("canvas75:frame-theme", (event, dark) => {
        if (event.sender !== wc || event.senderFrame !== wc.mainFrame || typeof dark !== "boolean" || !win || win.isDestroyed()) return;
        win.setTitleBarOverlay({ symbolColor: dark ? "#edece8" : "#393733" });
    });
    paths.bindDownloads(wc);
    wc.session.webRequest.onBeforeSendHeaders({urls:[origin+"/*"]}, (details,done)=>{
        if(details.webContentsId===wc.id && local(details.url))details.requestHeaders["X-Canvas-Session"]=localSession;
        done({requestHeaders:details.requestHeaders});
    });
    const trusted = event => event.sender === wc && event.senderFrame === wc.mainFrame && local(event.senderFrame.url);
    wc.on("will-navigate", (event, url) => { if (!local(event.url ?? url)) event.preventDefault(); });
    wc.on("will-redirect", (event, url) => { if (event.isMainFrame && !local(event.url ?? url)) event.preventDefault(); });
    wc.on("did-start-navigation", (_, url, sameDocument, mainFrame) => {
        if (mainFrame && !sameDocument) { activated = false; download?.abort(); }
    });
    wc.setWindowOpenHandler(({ url }) => {
        if (local(url)) { if (activated && new URL(url).pathname.startsWith("/canvas")) void win.loadURL(url); }
        else if (URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol)) void shell.openExternal(url).catch(() => {});
        return { action: "deny" };
    });
    wc.session.setPermissionRequestHandler((sender, permission, done, details) => {
        done(sender === wc && details.isMainFrame && local(details.requestingUrl) && win.isFocused() &&
            ["clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(permission));
    });
    wc.on("will-prevent-unload", event => {
        if (pendingSetup) {
            void pendingSetup.discard();
            pendingSetup = undefined;
            dialog.showMessageBoxSync(win, { type: "warning", message: "画布还有未保存的修改，已停止更新。请保存后再试。" });
            return;
        }
        const choice = dialog.showMessageBoxSync(win, { type: "warning", message: "工作台还有修改尚未保存。",
            buttons: ["返回画布", "放弃修改并离开"], defaultId: 0, cancelId: 0 });
        if (choice === 1) event.preventDefault();
    });
    win.on("page-title-updated", (e, title) => {
        e.preventDefault();
        win.setTitle(title === welcomeTitle && wc.getURL().startsWith("file:") ? welcomeTitle : "Canvas 75 · 无限画布");
    });
    win.once("ready-to-show", show);
    win.on("minimize", () => { if (tray) win.hide(); });
    win.on("closed", () => { win = undefined; });
    tray = new Tray(icon);
    tray.setToolTip("Canvas 75 · 无限画布");
    tray.on("click", show);
    const trayMenu=Menu.buildFromTemplate([
        { label: "打开画布", click: show },
        { id:"my-workspace", label:"自用设备 · 同步全部画布、图片与提示词，允许后台编辑和生成", type:"checkbox", enabled:false, click:chooseWorkspaceSync },
        { label: "团队托管状态", click: () => activated ? showManagedChannel() : show() },
        { label: "版本管理与卸载", click: () => {
            const exe=join(app.getPath("exe"),"..","Canvas75Manager.exe");
            void shell.openPath(exe).then(message=>{if(message)dialog.showErrorBox("版本管理","未找到版本管理工具。");});
        } },
        { label: "打开工作区目录", click: () => void shell.openPath(paths.workspace()) },
        { label: "打开数据目录", click: () => void shell.openPath(home) },
        { label: "重新连接管理台", click: () => { show(); if (ready && activated) void syncPolicy(true).catch(()=>{}); else if (ready) wc.reload(); } },
        { type: "separator" }, { label: "退出 Canvas 75", click: () => app.quit() },
    ]);
    workspaceMenu=trayMenu.getMenuItemById("my-workspace");
    tray.setContextMenu(trayMenu);
    ipcMain.handle("canvas75:ready", async event => {
        if(!trusted(event)||!ready||!await syncPolicy())return false;
        activated=true;
        return true;
    });
    ipcMain.handle("canvas75:studio", async (event,action,value)=>{
        if (!trusted(event)||!activated||!ready)throw Error("请先激活桌面版。");
        if(action==="verify")return authorize();
        if(action==="sync"){
            const ok=await syncPolicy(true);
            if(ok)wc.send("canvas75:changed","profile");
            return ok;
        }
        if(action==="profile")return channel.summary();
        if(action==="workspace-sync")return !!workspaceScope && personalSync;
        if(action==="workspace-policy"){showWorkspaceStatus(value===true);return personalSync;}
        if(action==="storage-paths"){
            try { return await paths.settings(win, value); }
            catch(error){
                const reason = error.message === "TARGET_EXISTS" ? "目标下已有 Canvas75Data，请选择其他文件夹，不会覆盖原文件。" :
                    error.message === "CACHE_OCCUPIED" ? "目标下已有其他文件占用 Canvas75Cache，请选择其他文件夹。" :
                    error.message === "INVALID_LOCATION" ? "请选择程序、现有工作区和用户数据目录以外的本机文件夹。" :
                    "无法使用该目录，请确认磁盘已连接并且有读写权限。";
                throw Error(reason);
            }
        }
        if(action==="inspect"){
            const {canceled,filePaths}=await dialog.showOpenDialog(win,{title:"选择旧版画布的工作区文件夹",properties:["openDirectory"]});
            if(canceled||!filePaths[0])return null;
            return hostCall("inspect",filePaths[0]);
        }
        if(["assets","asset","upload"].includes(action)){
            try { return await channel.assets(action,value); }
            catch(error){
                if(error.status===401)await hostCall("revoke");
                throw Error(error.reason||"无法读取团队素材，请检查管理台和办公网络。");
            }
        }
        if(["backup","migrate","history","recover","tasks","cancel","resume"].includes(action)){
            if(action==="resume"){
                const state=await hostCall("authorize-submit");
                if(state?.mode!=="online" || !state.certificate || !channel.configured)throw Error("请确认本机已激活并连接管理主机，再继续查询原任务。");
            }
            if(["migrate","recover"].includes(action) && !await authorize())throw Error("当前设备授权不可用。");
            return hostCall(action,value);
        }
        throw Error("无效的桌面操作。");
    });
    win.on("focus",()=>{if(activated)void authorize().catch(()=>{});});
    wc.on("render-process-gone",(_event,details)=>{
        if(!quitting&&ready&&details.reason!=="clean-exit") {
            activated=false;
            const answer=dialog.showMessageBoxSync(win,{type:"warning",message:"画布窗口意外关闭，是否恢复？",
                detail:"重新打开后可查看已保存的作品和原任务进度。不会重复提交生成。",buttons:["恢复画布","退出"],cancelId:1});
            if(answer===0)void win.loadURL(origin+"/canvas");else app.quit();
        }
    });
    ipcMain.handle("canvas75:settings", event => { if (trusted(event)) showManagedChannel(); });
    ipcMain.handle("canvas75:check", async event => {
        if (!trusted(event) || !activated) throw Error("NOT_ACTIVE");
        const latest = await updates.check();
        return latest && { version: latest.version, notes: latest.notes };
    });
    ipcMain.on("canvas75:cancel-download", event => {
        if (trusted(event) && !pendingSetup) download?.abort();
    });
    ipcMain.handle("canvas75:install", async (event, version) => {
        if (!trusted(event) || !activated || download || pendingSetup) return "暂时无法安装。";
        download = new AbortController();
        const { signal } = download;
        let setup;
        const busy = async () => (await hostCall("tasks")).some(task => task.status === "running");
        const wait = "有生成任务正在进行，请等任务结束后再更新。";
        try {
            if (await busy()) return wait;
            setup = await updates.download(version, signal, (bytes, total) => {
                if (signal.aborted || wc.isDestroyed()) return;
                wc.send("canvas75:download", { bytes, total });
                win.setProgressBar(total ? bytes / total : 2);
            });
            signal.throwIfAborted();
            wc.send("canvas75:download", { backup: true });
            const result = await hostCall("backup");
            if (result.failed.length) return "部分画布未能备份，已暂停更新。请检查素材和磁盘空间。";
            if (await busy()) return wait;
            signal.throwIfAborted();
            if (quitting || !activated || wc.isDestroyed()) return "已停止更新。";
            pendingSetup = setup;
            app.quit();
            return "";
        } catch (error) {
            if (signal.aborted) return "已取消更新。";
            if (error.message === "RELEASE_CHANGED") return "发布版本已变化，请重新检查更新。";
            if (["INVALID_SIGNATURE","INVALID_RELEASE","INVALID_PACKAGE"].includes(error.message))
                return "签名或安装包校验失败，已停止更新。";
            return "更新未完成，请检查 GitHub 连接和本机磁盘空间后重试。";
        } finally {
            if (setup && setup !== pendingSetup) await setup.discard();
            if (win && !win.isDestroyed()) win.setProgressBar(-1);
            download = undefined;
        }
    });
    void win.loadFile(join(dir, "welcome.html")).then(async () => {
        let last = -1;
        await paths.prepare(win, percent => {
            if (percent === last || !win || win.isDestroyed()) return;
            last = percent;
            wc.send("canvas75:migration", percent);
            win.setProgressBar(percent / 100);
        });
        if (!quitting && win) {
            win.setProgressBar(-1);
            startWorkbench();
        }
    }).catch(() => fail("未能打开工作区。请确认原磁盘已连接、文件夹可访问并重新打开软件。\n" + paths.workspace()));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
    app.on("second-instance", show);
    app.on("window-all-closed", () => app.quit());
    app.on("will-quit", event => {
        quitting = true;
        clearTimeout(changeTimer);
        clearTimeout(profileRetry);
        if (host) {
            event.preventDefault();
            if (host.connected) host.disconnect();
            return;
        }
        channel?.close();
        tray?.destroy();
        if (pendingSetup) {
            const setup = spawn(pendingSetup.file, ["--update", String(process.pid)], { detached: true, stdio: "ignore" });
            setup.on("error", () => dialog.showErrorBox("更新失败", "请联系管理员获取新版安装包。"));
            setup.unref();
            pendingSetup = undefined;
        }
    });
    try {
        paths = desktopPaths(home, app, dialog, shell);
        void app.whenReady().then(init).catch(() => fail("启动失败，请检查安装文件。"));
    } catch { fail("无法读取本机存储目录配置，已停止启动以保护现有画布。"); }
}
