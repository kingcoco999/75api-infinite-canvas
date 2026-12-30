// Read-only smoke check. Do not dump private settings or credentials.
import assert from "node:assert/strict";
import { groupId, local, scriptId, videoSource } from "./config.mjs";

const url = "http://127.0.0.1:17471";
const bridge = "http://127.0.0.1:17475";
const status = await local(bridge, "/health");
assert.equal(status.app, "Canvas75Dev");
assert.equal(status.ready, true);
assert.equal(status.url, url);
assert.equal((await fetch(bridge + "/v1/models", { redirect: "error" })).status, 401);
await local(url, "/health");
for (const route of ["/", "/@vite/client", "/src/main.tsx", "/src/bootstrap.tsx", "/src/router.tsx"]) {
    const response = await fetch(url + route, { redirect: "error" });
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("content-type"), route === "/" ? /html/ : /javascript/);
    const code = await response.text();
    if (route === "/src/main.tsx") assert.ok(code.includes("VITE_CANVAS75_DEV"));
    console.log("OK", route);
}
const channel = (await local(url, "/api/channels")).channels.find(c => c.id === "local-75api");
assert.equal(channel.baseUrl, bridge + "/v1");
const group = channel.groups.find(g => g.id === groupId);
assert.ok(group.hasApiKey && !group.apiKey);
assert.equal(group.models.length, status.models);
const scripts = (await local(url, "/api/storage/scripts/state")).value.state.scripts;
assert.ok(scripts.some(s => s.id === scriptId && s.source === videoSource), "75API script differs from source");
console.log("OK", status.app, group.models.length, "models, local credential hidden, script matches source");
