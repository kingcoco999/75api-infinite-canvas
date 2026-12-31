const { contextBridge, ipcRenderer } = require("electron");

// Never expose the decrypted password or a generic IPC channel to the page.
if (window.top === window && location.href === "http://127.0.0.1:17479/") {
    contextBridge.exposeInMainWorld("adminLogin", {
        status: () => ipcRenderer.invoke("admin:credentials", "status"),
        forget: () => ipcRenderer.invoke("admin:credentials", "forget"),
        login: fields => ipcRenderer.invoke("admin:credentials", "login", fields),
    });
}
