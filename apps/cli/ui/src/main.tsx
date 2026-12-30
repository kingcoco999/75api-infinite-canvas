import { startLocal } from "@infinite-canvas/workbench/startup/local";

if (import.meta.env.DEV && import.meta.env.VITE_CANVAS75_DEV === "1") {
    document.title = "【开发版】无限画布";
}

async function startDesktop() {
    if (import.meta.env.VITE_CANVAS75_DESKTOP === "1" && !await window.canvas75?.ready()) throw Error("DESKTOP_LOCKED");
    return startLocal();
}
void startDesktop().then(() => import("./bootstrap")).catch((error) => {
    console.error("[workbench] startup failed", error);
    const root = document.getElementById("root")!;
    root.textContent = "暂时无法打开工作台。请确认本地程序仍在运行，并从启动命令显示的地址重新打开。";
    const button = document.createElement("button");
    button.textContent = "重试";
    button.onclick = () => location.reload();
    root.append(button);
});
