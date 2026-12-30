import { app, BrowserWindow, dialog, Menu } from "electron";
import { mkdirSync } from "node:fs";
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
            webviewTag: false, partition: "canvas75-admin",
        },
    });
    const page = window.webContents;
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
