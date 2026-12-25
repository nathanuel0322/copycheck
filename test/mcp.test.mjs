// Runs the real MCP server against a stub LanguageTool.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import readline from "node:readline";
import test from "node:test";

function start(url) {
    const child = spawn(process.execPath, [new URL("../bin/copycheck.mjs", import.meta.url).pathname, "mcp"], {
        env: { ...process.env, LANGUAGETOOL_URL: url },
        stdio: ["pipe", "pipe", "inherit"],
    });
    const replies = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    const ask = async (msg) => (send(msg), JSON.parse((await replies.next()).value));
    return { child, send, ask };
}

test("mcp: handshake, suggestions, and bad input", async (t) => {
    let sent;
    const lt = http.createServer(async (req, res) => {
        if (req.url === "/v2/check") {
            let body = "";
            for await (const chunk of req) body += chunk;
            sent = new URLSearchParams(body);
        }
        res.end(JSON.stringify({ matches: [{ offset: 9, length: 1, message: "Use an.", replacements: [{ value: "an" }], rule: { id: "EN_A_VS_AN" } }] }));
    });
    await new Promise((r) => lt.listen(0, "127.0.0.1", r));
    const { child, send, ask } = start(`http://127.0.0.1:${lt.address().port}`);
    t.after(() => (child.kill(), lt.close()));

    const init = await ask({ id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.result.serverInfo.name, "copycheck");
    send({ method: "notifications/initialized" }); // must get no reply
    assert.equal((await ask({ id: 1, method: "tools/list" })).result.tools[0].name, "check_text");

    const text = "Fine.\nIs a error & more";
    const bad = await ask({ id: 2, method: "tools/call", params: { name: "check_text", arguments: { text } } });
    assert.match(bad.result.content[0].text, /^1 suggestion:\nline 2: "a": Use an\. → "an"/);
    assert.equal(sent.get("text"), text);
    assert.equal(sent.get("disabledRules"), "");

    assert.equal((await ask({ id: 3, method: "tools/call", params: { name: "check_text", arguments: {} } })).result.isError, true);
    assert.equal((await ask({ id: 4, method: "nope" })).error.code, -32601);
});

test("mcp: says the text wasn't checked when LanguageTool is down", async (t) => {
    const { child, ask } = start("http://127.0.0.1:1");
    t.after(() => child.kill());
    const r = await ask({ id: 1, method: "tools/call", params: { name: "check_text", arguments: { text: "Hi." } } });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /^Not checked: no LanguageTool server/);
});
