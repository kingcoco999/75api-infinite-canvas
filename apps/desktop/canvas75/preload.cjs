const { contextBridge, ipcRenderer } = require("electron");
if (location.protocol === "file:" && location.pathname.endsWith("/welcome.html")) {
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
