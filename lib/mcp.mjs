// A local MCP server over stdio (newline-delimited JSON-RPC), so the Claude app can check drafts that aren't files.
import readline from "node:readline";

const TOOL = {
    name: "check_text",
    title: "Check spelling and grammar",
    description:
        "Checks a finished draft for spelling and grammar with the LanguageTool server on this computer; the text isn't sent anywhere else. " +
        "Pass the exact final text, and check again after any edit. Results are suggestions and can be wrong. It misses many subject-verb " +
        "agreement errors, comma splices and wrong facts, so proofread the text yourself too, even when it finds nothing.",
    inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "The full draft, as it will be sent or pasted." } },
        required: ["text"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
};

export function report(text, matches) {
    if (!matches.length) return "No suggestions. LanguageTool misses some errors, so proofread it yourself too.";
    const lines = matches.map((m) => {
        const end = m.offset + m.length;
        const line = text.slice(0, m.offset).split("\n").length;
        const fixes = m.replacements.slice(0, 3).map((r) => `"${r.value}"`).join(", ");
        const context = text.slice(Math.max(0, m.offset - 40), end + 40).replace(/\s+/g, " ");
        return `line ${line}: "${text.slice(m.offset, end)}": ${m.message}${fixes ? ` → ${fixes}` : ""}  [${m.rule.id}]\n    …${context}…`;
    });
    return `${matches.length} suggestion${matches.length === 1 ? "" : "s"}:\n${lines.join("\n")}`;
}

// checkText(text) resolves to LanguageTool's matches, or throws.
export async function serve(version, checkText) {
    const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

    const callTool = async ({ name, arguments: args }) => {
        if (name !== TOOL.name) throw new Error(`Unknown tool: ${name}`);
        if (typeof args?.text !== "string" || !args.text.trim()) throw new Error("text must be a non-empty string.");
        return report(args.text, await checkText(args.text));
    };

    const handle = async ({ id, method, params }) => {
        if (id === undefined) return; // a notification
        if (method === "initialize")
            return send({
                id,
                result: {
                    protocolVersion: params?.protocolVersion ?? "2025-06-18",
                    capabilities: { tools: {} },
                    serverInfo: { name: "copycheck", version },
                },
            });
        if (method === "ping") return send({ id, result: {} });
        if (method === "tools/list") return send({ id, result: { tools: [TOOL] } });
        if (method === "tools/call") {
            try {
                return send({ id, result: { content: [{ type: "text", text: await callTool(params ?? {}) }] } });
            } catch (e) {
                // An error result, so Claude reads that the check didn't run.
                return send({ id, result: { content: [{ type: "text", text: `Not checked: ${e.message}` }], isError: true } });
            }
        }
        send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    };

    for await (const line of readline.createInterface({ input: process.stdin })) {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            continue;
        }
        handle(msg ?? {});
    }
}
