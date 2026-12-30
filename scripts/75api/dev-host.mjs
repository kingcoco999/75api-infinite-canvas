import { fork } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../apps/cli/", import.meta.url));
export const devData = fileURLToPath(new URL("../../../Canvas75-DevData/", import.meta.url));

// A separate profile also keeps CLI discovery and the MCP configuration private to this instance.
export function startDevHost(data, port, testing = false) {
    const profile = path.join(data, "state");
    const args = ["serve", "--port", String(port), "--data-dir", path.join(data, "workspace")];
    if (testing) args.push("--skip-plugins");
    const env = {
        ...process.env,
        USERPROFILE: profile,
        HOME: profile,
        NO_PROXY: "127.0.0.1,localhost",
        INFINITE_CANVAS_DESKTOP_HOST: "1",
        CANVAS75_POLL_LOG: path.join(profile, "video-poll.log"),
        VITE_CANVAS75_DEV: "1",
    };
    delete env.OPENAI_API_KEY;
    delete env.CANVAS75_DEV_API_KEY;
    if (!testing) env.CANVAS75_ACTIVATION_DIR = profile;
    return fork(path.join(cli, "src/dev.ts"), args, {
        cwd: cli,
        execArgv: ["--import", import.meta.resolve("tsx")],
        windowsHide: true,
        env,
        stdio: ["ignore", "ignore", testing ? "inherit" : "ignore", "ipc"],
    });
}
