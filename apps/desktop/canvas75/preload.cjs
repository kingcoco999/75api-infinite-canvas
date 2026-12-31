const { contextBridge, ipcRenderer } = require("electron");
const welcome = location.protocol === "file:" && location.pathname.endsWith("/welcome.html");

// Keep the caption outside the React tree. The right edge belongs to Windows.
function mountCaption() {
    const root = document.documentElement;
    const workspace = !!document.getElementById("root");
    const offline = !!document.getElementById("stage");
    const caption = document.createElement("div");
    caption.id = "canvas75-caption";
    caption.setAttribute("aria-hidden", "true");
    const css = document.createElement("style");
    css.textContent = `
        :root { --c75-caption: max(36px, env(titlebar-area-height, 0px)) }
        :root:fullscreen, :root:has(:fullscreen) { --c75-caption: 0px }
        :root[data-c75-surface] body { box-sizing: border-box; padding-top: var(--c75-caption) }
        #canvas75-caption {
            --paper: var(--canvas-node-panel, light-dark(#fbfaf7,#1f1d1a));
            --base: var(--canvas-canvas-background, light-dark(#f4f2ed,#181715));
            --ink: var(--canvas-node-text, light-dark(#292524,#f5f5f4));
            box-sizing: border-box; position: fixed; inset: 0 0 auto; height: var(--c75-caption);
            display: flex; align-items: center; padding-left: 14px; gap: 8px; z-index: 1600;
            overflow: hidden; user-select: none; app-region: drag; color: var(--ink);
            background: linear-gradient(100deg, var(--paper), var(--base) 72%);
            box-shadow: inset 0 -1px color-mix(in srgb, currentColor 11%, transparent);
            font: 600 13px/1 "Segoe UI", "Microsoft YaHei UI", sans-serif;
        }
        #canvas75-caption .c75-label { font-weight: 400; font-size: 12px; letter-spacing: .06em;
            border-left: 1px solid color-mix(in srgb, currentColor 26%, transparent);
            padding-left: 13px; margin-left: 5px; opacity: .66 }
        #canvas75-caption .c75-wire { position: absolute; top: 50%; transform: translateY(-50%);
            left: env(titlebar-area-width, calc(100% - 138px)); margin-left: -276px; opacity: .25 }
        #canvas75-caption[data-quiet] { background: transparent; box-shadow: none }
        #canvas75-caption[data-quiet] > * { display: none }
        :root[data-c75-surface] body::after {
            content: ""; position: fixed; inset: 0; z-index: 1599; pointer-events: none;
            box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 9%, transparent)
        }
        @media (display-mode: fullscreen) { :root { --c75-caption: 0px } }
    `;
    document.head.append(css);
    if (workspace || offline) root.dataset.c75Surface = "";
    if (!workspace) caption.dataset.quiet = "";
    caption.innerHTML = `
        <svg width="21" height="21" viewBox="0 0 64 64" fill="currentColor">
            <path d="M32 8L58 54H46L32 29L18 54H6L32 8ZM32 40L40 54H24L32 40Z"/>
        </svg>
        <span>Canvas 75</span><span class="c75-label">无限画布</span>
        <svg class="c75-wire" width="256" height="36" viewBox="0 0 256 36" fill="none" stroke="currentColor">
            <path opacity=".6" d="M0 37C46 37 55 19 92 19H155C203 19 203 -1 252 -1"/>
            <circle cx="92" cy="19" r="3" fill="var(--base)"/><circle cx="155" cy="19" r="3" fill="var(--base)"/>
        </svg>`;
    document.body.prepend(caption);
    let lastDark;
    const sync = () => {
        const dark = welcome || offline || root.classList.contains("dark");
        if (lastDark === dark) return;
        lastDark = dark;
        caption.style.colorScheme = dark ? "dark" : "light";
        ipcRenderer.send("canvas75:frame-theme", dark);
    };
    sync();
    if (workspace) new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["class"] });
}
if (process.isMainFrame && (welcome || location.origin === "http://127.0.0.1:17571")) {
    window.addEventListener("DOMContentLoaded", mountCaption, { once: true });
}
if (welcome) {
    ipcRenderer.on("canvas75:migration", (_event, percent) => {
        const status = document.querySelector('[role="status"]');
        if (status) status.textContent = percent === 100 ? "正在打开本地工作区" : "正在迁移并校验工作区  " + percent + "%";
    });
}
if (location.origin === "http://127.0.0.1:17571") {
    contextBridge.exposeInMainWorld("canvas75", {
        ready: () => ipcRenderer.invoke("canvas75:ready"),
        studio: (action, value) => ipcRenderer.invoke("canvas75:studio", action, value),
        onChange: listener => {
            const callback = (_event, topic) => listener(topic);
            ipcRenderer.on("canvas75:changed", callback);
            return () => ipcRenderer.removeListener("canvas75:changed",callback);
        },
        check: () => ipcRenderer.invoke("canvas75:check"),
        install: (version, progress) => {
            const listener = (_, value) => progress(value);
            ipcRenderer.on("canvas75:download", listener);
            return ipcRenderer.invoke("canvas75:install", version)
                .finally(() => ipcRenderer.removeListener("canvas75:download", listener));
        },
        cancelDownload: () => ipcRenderer.send("canvas75:cancel-download"),
        settings: () => ipcRenderer.invoke("canvas75:settings"),
    });
    ipcRenderer.on("canvas75:locked",()=>{
        document.body.inert=true;
    });
    window.addEventListener("offline", () => void ipcRenderer.invoke("canvas75:studio","verify").catch(()=>{}));
}
