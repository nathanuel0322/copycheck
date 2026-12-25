#!/usr/bin/env node
// Spelling (cspell) and grammar (a local LanguageTool server) for the human-readable text in a repo.
// Run `copycheck --help` for usage; README.md has the details.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extract, GRAMMAR_EXTENSIONS } from "../lib/extract.mjs";
import { serve } from "../lib/mcp.mjs";

const toolDir = path.resolve(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))), "..");
const server = (process.env.LANGUAGETOOL_URL ?? "http://localhost:8010").replace(/\/$/, "");
const CONTAINER = "languagetool";
const IMAGE = "erikvl87/languagetool";

const HELP = `copycheck: spelling and grammar for the text in this repo

  copycheck [paths...]        check every tracked file (or just these paths)
  copycheck --staged          only the lines staged for commit (what the pre-commit hook runs)
  copycheck --since <ref>     only lines changed since a branch or commit, e.g. --since origin/main
  copycheck init              add a cspell.json word list at the repo root
  copycheck hook [--block]    add a pre-commit hook (warns only, unless --block)
  copycheck mcp               run as a local MCP server, so the Claude app can check drafts

  --spelling | --grammar      run just one of the two checks
  --list                      print the text the grammar check would send, without checking it
  --warn                      exit 0 even when there are issues

Grammar needs a LanguageTool server at $LANGUAGETOOL_URL (default http://localhost:8010). On this Mac a
LaunchAgent keeps one up (brew languagetool, ~/Library/LaunchAgents/org.languagetool.server.plist). If none
is running and Docker is, copycheck starts the "${CONTAINER}" container (docker run -d --name ${CONTAINER} -p 8010:8010 ${IMAGE}).`;

// Spelling rules are cspell's job; the rest misfire on UI labels and text pulled out of markup.
const DISABLED_RULES = [
    "MORFOLOGIK_RULE_EN_US",
    "WHITESPACE_RULE",
    "UPPERCASE_SENTENCE_START",
    "PUNCTUATION_PARAGRAPH_END",
    "DASH_RULE",
    "EN_QUOTES",
    "CONFUSION_DUE_DO",
    "COMMA_PARENTHESIS_WHITESPACE",
    "SENTENCE_WHITESPACE",
    "NOW", // "No past charges found."
];

const SPELL_EXTENSIONS = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|html?|mdx?|py|txt)$/i;
// Generated, vendored and third-party files.
const SKIP_PATH =
    /(^|\/)(node_modules|dist|build|out|\.next|\.nuxt|\.expo|\.vercel|\.wrangler|coverage|vendor|[\w.-]*venv|site-packages|__pycache__|Pods|ios|android|public\/static|LICENSE)(\/|$)|\.min\.|\.d\.ts$|(^|\/)(package-lock|yarn\.lock|pnpm-lock|CHANGELOG)|\.(map|lock)$/i;
// Test inputs and fixtures are spell-checked but not grammar-checked.
const TEST_PATH = /(^|\/)(__tests__|__mocks__|tests?|fixtures?|e2e|cypress)\/|\.(test|spec|stories)\.[jt]sx?$/i;
const MAX_BYTES = 300_000;

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });

function repoRoot() {
    try {
        return git(["rev-parse", "--show-toplevel"], process.cwd()).trim();
    } catch {
        return process.cwd();
    }
}

function trackedFiles(root, paths) {
    let files;
    try {
        files = git(["ls-files", "-z", "--", ...(paths.length ? paths : ["."])], root).split("\0").filter(Boolean);
    } catch {
        files = paths;
    }
    return files.filter((f) => !SKIP_PATH.test(f) && fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).size <= MAX_BYTES);
}

// { file: Set(lines) } for the added/changed lines in a diff. Files with only deletions are left out.
function changedLines(root, diffArgs) {
    const out = {};
    let file = null;
    for (const l of git(["diff", "-U0", "--no-color", "--no-ext-diff", "--diff-filter=ACMR", ...diffArgs], root).split("\n")) {
        if (l.startsWith("+++ ")) file = l === "+++ /dev/null" ? null : l.slice(6);
        const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
        if (m && file) {
            const start = +m[1];
            const count = m[2] === undefined ? 1 : +m[2];
            for (let i = 0; i < count; i++) (out[file] ??= new Set()).add(start + i);
        }
    }
    return out;
}

const inRange = (lines, from, to) => {
    if (!lines) return true;
    for (let i = from; i <= to; i++) if (lines.has(i)) return true;
    return false;
};

function spelling(root, files, changed) {
    const files_ = files.filter((f) => SPELL_EXTENSIONS.test(f));
    if (!files_.length) return [];
    const repoConfigs = git(["ls-files", "--cached", "--others", "--exclude-standard", "--", "*cspell.json", "*cspell.config.json", "*.cspell.json"], root)
        .split("\n")
        .filter((f) => f && !SKIP_PATH.test(f))
        .map((f) => path.join(root, f));
    const config = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "copycheck-")), "cspell.json");
    fs.writeFileSync(config, JSON.stringify({ version: "0.2", import: [path.join(toolDir, "cspell.base.json"), ...repoConfigs] }));
    const res = spawnSync(
        path.join(toolDir, "node_modules", ".bin", "cspell"),
        ["--no-progress", "--no-summary", "--no-must-find-files", "--no-color", "--config", config, "--file-list", "stdin"],
        { cwd: root, input: files_.join("\n"), encoding: "utf8", maxBuffer: 64 << 20 },
    );
    fs.rmSync(path.dirname(config), { recursive: true, force: true });
    if (res.status !== 0 && res.status !== 1) throw new Error(`cspell failed: ${res.stderr || res.stdout}`);
    const issues = [];
    for (const l of res.stdout.split("\n")) {
        const m = /^(.+?):(\d+):(\d+) - Unknown word \((.+?)\)(?: fix: \((.+)\))?/.exec(l);
        if (!m) continue;
        const file = path.relative(root, path.resolve(root, m[1]));
        const line = +m[2];
        if (changed && !inRange(changed[file], line, line)) continue;
        issues.push({ file, line, col: +m[3], word: m[4], fix: m[5] });
    }
    return issues;
}

async function serverUp() {
    try {
        return (await fetch(`${server}/v2/languages`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
        return false;
    }
}

// Starts the Docker container if the server is down. With wait=false (the commit hook) it doesn't wait for it,
// and returns "starting" when it kicked off a start. Returns true when the server answers, false otherwise.
async function ensureServer(wait) {
    if (await serverUp()) return true;
    if (process.env.LANGUAGETOOL_URL) return false;
    const docker = (args) => spawnSync("docker", args, { encoding: "utf8" });
    if (docker(["info"]).status !== 0) return false;
    const exists = docker(["ps", "-a", "--filter", `name=^${CONTAINER}$`, "--format", "{{.Names}}"]).stdout.trim();
    if (!wait) {
        spawn("docker", exists ? ["start", CONTAINER] : ["run", "-d", "--name", CONTAINER, "-p", "8010:8010", IMAGE], { detached: true, stdio: "ignore" }).unref();
        return "starting";
    }
    console.error(exists ? "Starting LanguageTool…" : `Starting LanguageTool (first run downloads the ${IMAGE} image)…`);
    const r = exists ? docker(["start", CONTAINER]) : docker(["run", "-d", "--name", CONTAINER, "-p", "8010:8010", IMAGE]);
    if (r.status !== 0) return false;
    for (let i = 0; i < 90; i++) {
        if (await serverUp()) return true;
        await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
}

async function check(text, disabledRules = DISABLED_RULES) {
    const res = await fetch(`${server}/v2/check`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ text, language: "en-US", disabledRules: disabledRules.join(",") }),
    });
    if (!res.ok) throw new Error(`LanguageTool returned ${res.status}: ${await res.text()}`);
    return (await res.json()).matches;
}

function pieces(root, files, changed) {
    const out = [];
    for (const file of files.filter((f) => GRAMMAR_EXTENSIONS.test(f) && !TEST_PATH.test(f))) {
        let found;
        try {
            found = extract(file, fs.readFileSync(path.join(root, file), "utf8"));
        } catch {
            continue; // not parseable as what its extension says
        }
        for (const p of found) if (!changed || inRange(changed[file], p.line, p.endLine)) out.push({ file, ...p });
    }
    return out;
}

async function grammar(todo) {
    const issues = [];
    let next = 0;
    const worker = async () => {
        while (next < todo.length) {
            const p = todo[next++];
            for (const m of await check(p.text)) issues.push({ ...p, match: m });
        }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return issues;
}

function installHook(root, block) {
    const husky = path.join(root, ".husky");
    const hookFile = fs.existsSync(husky) ? path.join(husky, "pre-commit") : path.resolve(root, git(["rev-parse", "--git-path", "hooks"], root).trim(), "pre-commit");
    const line = `if command -v copycheck >/dev/null 2>&1; then copycheck --staged${block ? "" : " --warn"}; fi`;
    let body = fs.existsSync(hookFile) ? fs.readFileSync(hookFile, "utf8") : "#!/bin/sh\n";
    if (body.includes("copycheck --staged")) body = body.replace(/^.*copycheck --staged.*$/m, line);
    else body = `${body.replace(/\n*$/, "\n")}\n# Spelling and grammar in the staged changes (~/SideWork/copycheck)\n${line}\n`;
    fs.mkdirSync(path.dirname(hookFile), { recursive: true });
    fs.writeFileSync(hookFile, body);
    fs.chmodSync(hookFile, 0o755);
    console.log(`${block ? "Blocking" : "Warning-only"} pre-commit hook: ${path.relative(root, hookFile)}`);
}

function init(root) {
    const existing = ["cspell.json", ".cspell.json", "cspell.config.json"].find((f) => fs.existsSync(path.join(root, f)));
    if (existing) return console.log(`${existing} already exists.`);
    fs.writeFileSync(path.join(root, "cspell.json"), JSON.stringify({ version: "0.2", language: "en", words: [] }, null, 4) + "\n");
    console.log("Created cspell.json. Add names and identifiers cspell doesn't know to its words list.");
}

async function main() {
    const args = process.argv.slice(2);
    const flag = (f) => {
        const i = args.indexOf(f);
        if (i >= 0) args.splice(i, 1);
        return i >= 0;
    };
    const option = (f) => {
        const i = args.indexOf(f);
        return i >= 0 ? args.splice(i, 2)[1] : undefined;
    };
    if (flag("--help") || flag("-h")) return console.log(HELP);
    if (args[0] === "mcp") {
        const { version } = JSON.parse(fs.readFileSync(path.join(toolDir, "package.json"), "utf8"));
        // A draft is plain prose, so every rule stays on, LanguageTool's spelling included.
        return serve(version, async (text) => {
            if ((await ensureServer(true)) !== true) throw new Error(`no LanguageTool server at ${server}. Start it and try again.`);
            return check(text, []);
        });
    }
    const root = repoRoot();
    if (args[0] === "init") return init(root);
    if (args[0] === "hook") return installHook(root, args.includes("--block"));

    const staged = flag("--staged");
    const since = option("--since");
    const list = flag("--list");
    const warn = flag("--warn");
    const onlySpelling = flag("--spelling");
    const onlyGrammar = flag("--grammar");
    const paths = args.map((a) => path.relative(root, path.resolve(a)));

    const changed = staged ? changedLines(root, ["--cached"]) : since ? changedLines(root, [since]) : null;
    const changedFiles = changed && Object.keys(changed).filter((f) => !paths.length || paths.some((p) => f.startsWith(p)));
    // An empty list means "everything" to trackedFiles, so a diff with no changed files stops here.
    if (changedFiles && !changedFiles.length) return;
    const files = trackedFiles(root, changedFiles || paths);
    const rel = (f) => path.relative(process.cwd(), path.join(root, f)) || f;

    if (list) {
        const found = pieces(root, files, changed);
        for (const p of found) console.log(`${rel(p.file)}:${p.line}  ${p.text}`);
        return console.log(`${found.length} pieces of text in ${files.length} files.`);
    }

    let total = 0;
    if (!onlyGrammar) {
        const issues = spelling(root, files, changed);
        for (const i of issues) console.log(`${rel(i.file)}:${i.line}:${i.col}  Unknown word "${i.word}"${i.fix ? ` → "${i.fix}"` : ""}  [spelling]`);
        total += issues.length;
    }
    if (!onlySpelling) {
        const todo = pieces(root, files, changed);
        let up;
        if (!todo.length) {
            // nothing to send
        } else if ((up = await ensureServer(!staged)) !== true) {
            console.error(
                up === "starting"
                    ? "copycheck: LanguageTool isn't running, so grammar was skipped (starting it for next time)."
                    : `copycheck: no LanguageTool server at ${server}, so grammar was skipped. Start it (see copycheck --help), or run:\n  docker run -d --name ${CONTAINER} -p 8010:8010 ${IMAGE}`,
            );
        } else {
            const issues = (await grammar(todo)).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
            for (const { file, line, text, match: m } of issues) {
                const fixes = m.replacements.slice(0, 3).map((r) => `"${r.value}"`).join(", ");
                console.log(`${rel(file)}:${line}  ${m.message}${fixes ? ` → ${fixes}` : ""}  [${m.rule.id}]`);
                console.log(`    …${text.slice(Math.max(0, m.offset - 40), m.offset + m.length + 40)}…`);
            }
            total += issues.length;
        }
    }
    const checked = files.filter((f) => SPELL_EXTENSIONS.test(f) || GRAMMAR_EXTENSIONS.test(f)).length;
    if (total || !staged) console.log(`copycheck: ${total} suggestion${total === 1 ? "" : "s"} in ${checked} files.`);
    if (total && staged && !warn) console.log("Fix them, add words to cspell.json, or commit with --no-verify.");
    process.exitCode = total && !warn ? 1 : 0;
}

main().catch((e) => {
    console.error(`copycheck: ${e.message ?? e}`);
    process.exitCode = 2;
});
