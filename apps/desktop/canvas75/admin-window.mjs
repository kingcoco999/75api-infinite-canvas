import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage } from "electron";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { startTeam } from "../../../scripts/75api/team.mjs";

// Keep the admin window independent of the editor's profile and instance lock.
const profile = join(process.env.LOCALAPPDATA, "Canvas75-Team", "window");
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.setAppUserModelId("Canvas75.TeamAdmin");
const title = "Canvas 75 管理后台 · v" + app.getVersion();
let window, service, opening, shutdown, finished = false;

const rememberedFile = join(profile, "remembered-account.bin");
function forgetLogin() {
    try { unlinkSync(rememberedFile); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
}
function storedLogin() {
    if (!safeStorage.isEncryptionAvailable()) return;
    let data;
    try { data = JSON.parse(safeStorage.decryptString(readFileSync(rememberedFile))); }
    catch { return; }
    if (!data?.revision || data.revision !== service.accountRevision()) {
        forgetLogin();
        return;
    }
    if (typeof data.username === "string" && typeof data.password === "string") return data;
}
function rememberLogin(username, password) {
    if (!safeStorage.isEncryptionAvailable()) throw Error("No protected storage");
    const encrypted = safeStorage.encryptString(JSON.stringify({ username, password, revision:service.accountRevision() }));
    const temp = rememberedFile + "." + randomUUID();
    writeFileSync(temp, encrypted, { flag:"wx", mode:0o600 });
    try { renameSync(temp, rememberedFile); }
    catch (error) { try { unlinkSync(temp); } catch {} throw error; }
}
function bindLogin(page) {
    let submitting = false;
    ipcMain.handle("admin:credentials", async (event, action, fields) => {
        if (shutdown || page.isDestroyed() || event.sender !== page || event.senderFrame !== page.mainFrame ||
            page.getURL() !== service.url) return { error:"登录窗口已失效，请重新打开管理后台。" };
        if (submitting) return { error:"正在登录，请稍候。" };
        try {
            if (action === "status") return { available:safeStorage.isEncryptionAvailable(), username:storedLogin()?.username };
            if (action === "forget") { forgetLogin(); return { ok:true }; }
            if (action !== "login" || typeof fields?.username !== "string") return { error:"无效的登录请求。" };
            submitting = true;
            const username = fields.username.trim();
            const first = fields.first === true;
            const useSaved = !first && fields.saved === true && fields.remember === true && !fields.password;
            const saved = useSaved ? storedLogin() : undefined;
            if (useSaved && saved?.username !== username) return { expired:true, error:"已保存的密码失效，请重新输入。" };
            const password = useSaved ? saved.password : fields.password;
            const { status, body } = await service.signIn(first, {username, password, confirm:fields.confirm});
            if (status !== 200) {
                if (useSaved && status === 401) forgetLogin();
                return { error:body.error || "登录失败，请重试。", expired:useSaved && status === 401, conflict:first && status === 409 };
            }
            try {
                if (!fields.remember) forgetLogin();
                else if (!useSaved) rememberLogin(username, password);
            } catch {
                return { session:body.session, warning:"登录成功，未能更新本机保存的账号和密码。" };
            }
            return { session:body.session };
        } catch {
            return { error:action === "login" ? "无法完成登录，请重新输入或检查本机存储。" : "无法更新本机保存的账号和密码。" };
        } finally { submitting = false; }
    });
}

function show() {
    if (!window || window.isDestroyed() || shutdown) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
}

function stop() {
    shutdown ??= (async () => {
        // Also handle a Windows close request while the local services are starting.
        await opening?.catch(() => {});
        await service?.close();
    })().catch(() => {
        dialog.showErrorBox(title, "管理后台未能正常收尾，请在下次打开时检查任务记录。");
    }).finally(() => {
        finished = true;
        app.quit();
    });
}

async function open() {
    Menu.setApplicationMenu(null);
    opening = startTeam({ integrated: true });
    service = await opening;
    if (shutdown) return;
    window = new BrowserWindow({
        title, width: 1280, height: 860, minWidth: 800, minHeight: 570,
        show: false, autoHideMenuBar: true, backgroundColor: "#f6f6f6",
        titleBarStyle: "hidden",
        titleBarOverlay: { color: "#f6f6f6", symbolColor: "#101110", height: 60 },
        icon: join(import.meta.dirname, "canvas.ico"),
        webPreferences: {
            contextIsolation: true, sandbox: true, nodeIntegration: false,
            preload: join(import.meta.dirname, "admin-preload.cjs"),
            webviewTag: false, partition: "canvas75-admin",
        },
    });
    const page = window.webContents;
    bindLogin(page);
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    page.on("will-navigate", (event, url) => { if (url !== service.url) event.preventDefault(); });
    page.on("will-redirect", event => event.preventDefault());
    page.session.setPermissionRequestHandler((source, permission, allow) =>
        allow(source === page && page.getURL() === service.url && permission === "clipboard-sanitized-write"));
    window.on("page-title-updated", event => event.preventDefault());
    window.once("closed", () => { window = null; stop(); });
    page.once("render-process-gone", () => { if (!shutdown) stop(); });
    await window.loadURL(service.url);
    show();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
    app.on("second-instance", show);
    app.on("window-all-closed", stop);
    app.on("before-quit", event => {
        if (!finished) { event.preventDefault(); stop(); }
    });
    app.whenReady().then(open).catch(error => {
        if (shutdown) return;
        const detail = error.code === "EADDRINUSE"
            ? "17479 或 17480 已被其他程序使用。请先退出原管理后台后再试。"
            : /^(管理后台已由|其他版本的管理后台|17479 已被占用|团队密钥文件|成员记录异常)/.test(error.message)
                ? error.message : "管理服务启动失败。请确认发布目录完整，并使用原 Windows 账号启动。";
        dialog.showErrorBox(title, detail);
        stop();
    });
}
