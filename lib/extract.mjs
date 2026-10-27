// Pulls the human-readable text out of source files so it can be grammar-checked: JSX text and prose string
// literals in JS/TS, visible text in HTML, and paragraphs in Markdown. Each piece is { line, endLine, text }.
import ts from "typescript";

// Stands in for {expressions}, so the sentence around them still reads as one. "Z" because "X" makes LanguageTool
// want "an" before it.
const PLACEHOLDER = " Z ";

// Attributes whose strings are never shown as text.
const CODE_ATTRS = new Set([
    "className", "class", "id", "href", "src", "type", "name", "autoComplete", "inputMode", "rel", "target", "d",
    "viewBox", "key", "to", "role", "pattern", "style", "testID", "data-testid", "method", "action", "as", "variant",
]);

export const tidy = (s) =>
    s
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .replace(/\bZ( Z\b)+/g, "Z")
        .replace(/\s+([.,!?;:)]|'s\b)/g, "$1")
        .replace(/([$(])\s+/g, "$1")
        .trim();

// CSS values, SQL column lists, snake_case names and code samples shown on a page.
const looksLikeCode = (text) =>
    /\b(rgba?|hsla?|(linear|radial|conic)-gradient|url|var|calc|translate[XYZ3d]*|cubic-bezier)\(|&lt;|&gt;|<\/?[a-z]+[\s>]|\w_\w/.test(text) ||
    /^[a-z][\w.]*(, ?[a-z][\w.]*)+$/.test(text) ||
    /\b(order|group) by\b|\bselect\b.+\bfrom\b|\binsert into\b/i.test(text);

export function looksLikeProse(text) {
    if (looksLikeCode(text)) return false;
    const words = text.split(" ");
    if (words.length < 3 || !/[a-z]/.test(text)) return false;
    if (/^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|ON CONFLICT|AND|OR|WHERE|FROM)\b/.test(text)) return false;
    // Tailwind class lists, paths, URLs and other code-ish strings.
    if (words.some((w) => /^[a-z0-9-]+:|^https?:\/\/|^[\w-]+\/[\w-]+|^\[|[{};=<>]|=>/.test(w))) return false;
    const classy = words.filter(
        (w) =>
            /^-?[a-z]+(-[\w./[\]%]+)+$/.test(w) ||
            /^(flex|grid|block|hidden|relative|absolute|fixed|inline|uppercase|italic|truncate|rounded|border|shadow|container|row|col)$/.test(w),
    );
    if (classy.length >= words.length / 2) return false;
    return /^[A-Z"'“‘(¿¡]/.test(text) || /[.!?,]/.test(text);
}

function insideCode(node) {
    for (let n = node.parent; n; n = n.parent) {
        if (ts.isJsxAttribute(n)) return CODE_ATTRS.has(n.name.getText());
        if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return true;
        // Object keys, e.g. { "Content-Type": ... }, and switch cases.
        if (ts.isPropertyAssignment(n) && n.name === node) return true;
        if (ts.isElementAccessExpression(n) || ts.isCaseClause(n)) return true;
        if (ts.isBinaryExpression(n) && /^[!=]==?$/.test(n.operatorToken.getText())) return true;
        if (ts.isCallExpression(n)) {
            if (n.expression.getText().startsWith("console.")) return true;
            const callee = n.expression.getText().split(".").pop();
            if (/^(fetch|querySelector(All)?|getElementById|require|cn|clsx|cva|twMerge|classNames|styled|css|query|prepare|exec|get|post|put|patch|delete|on|emit|addEventListener|getItem|setItem|removeItem|split|join|replace|match|test|includes|startsWith|endsWith|format|sql|gql|graphql)$/.test(callee))
                return true;
        }
        if (ts.isTaggedTemplateExpression(n)) return true;
        if (ts.isJsxElement(n) || ts.isBlock(n)) return false;
    }
    return false;
}

function jsxText(node) {
    if (ts.isJsxText(node)) return node.text;
    if (ts.isJsxSelfClosingElement(node)) return " "; // icons, <br />, inputs
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.map(jsxText).join("");
    if (ts.isJsxExpression(node)) {
        const e = node.expression;
        if (!e) return "";
        if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
        return PLACEHOLDER;
    }
    return "";
}

const hasDirectText = (el) => el.children.some((c) => ts.isJsxText(c) && /\w/.test(c.text));

function extractScript(file, code) {
    const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
    const out = [];
    const add = (node, text) => {
        if (/&lt;|&gt;/.test(text)) return;
        text = tidy(text);
        if (!/[a-z]{2}/i.test(text)) return;
        const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
        out.push({ line: line(node.getStart()), endLine: line(node.getEnd()), text });
    };
    const visit = (node) => {
        if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && hasDirectText(node)) {
            // The whole element is one piece of text; attributes are still visited for title/alt/label strings.
            add(node, jsxText(node));
            if (ts.isJsxElement(node)) visit(node.openingElement);
            return;
        }
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            if (looksLikeProse(tidy(node.text)) && !insideCode(node)) add(node, node.text);
        } else if (ts.isTemplateExpression(node)) {
            const raw = node.head.text + node.templateSpans.map((s) => PLACEHOLDER + s.literal.text).join("");
            if (looksLikeProse(tidy(raw)) && !insideCode(node)) add(node, raw);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

// Blanks a match out but keeps its newlines, so line numbers still line up.
const blank = (m) => m.replace(/[^\n]/g, " ");
const lineAt = (code, offset) => code.slice(0, offset).split("\n").length;

const BLOCK_TAG = /<\/?(p|div|h[1-6]|li|ul|ol|dl|dt|dd|section|article|header|footer|nav|main|aside|td|th|tr|table|button|label|title|blockquote|figcaption|option|form|br|hr|body|head|html)\b[^>]*>/gi;

function extractHtml(code) {
    const clean = code.replace(/<!--[\s\S]*?-->|<(script|style|svg|noscript|template)\b[\s\S]*?<\/\1>/gi, blank);
    const out = [];
    let last = 0;
    const push = (start, end) => {
        const text = tidy(clean.slice(start, end));
        if (/[a-z]{2}/i.test(text)) out.push({ line: lineAt(clean, start + clean.slice(start).search(/\S/)), endLine: lineAt(clean, end), text });
    };
    for (const m of clean.matchAll(BLOCK_TAG)) {
        push(last, m.index);
        last = m.index + m[0].length;
    }
    push(last, clean.length);
    // alt and title attributes are read out too.
    for (const m of clean.matchAll(/\b(alt|title|aria-label|placeholder)="([^"]{8,})"/g)) {
        if (looksLikeProse(m[2])) out.push({ line: lineAt(clean, m.index), endLine: lineAt(clean, m.index), text: tidy(m[2]) });
    }
    return out;
}

function extractMarkdown(code) {
    const clean = code
        .replace(/^---\n[\s\S]*?\n---\n/, blank)
        .replace(/^(```|~~~)[\s\S]*?^\1/gm, blank)
        .replace(/<!--[\s\S]*?-->/g, blank);
    const out = [];
    const lines = clean.split("\n");
    let start = -1;
    let buf = [];
    const flush = (end) => {
        const text = tidy(
            buf
                .join(" ")
                .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
                .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
                .replace(/`([^`]*)`/g, (_, c) => (c.length <= 30 ? c : PLACEHOLDER))
                .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1"),
        );
        if (/[a-z]{2}/i.test(text) && text.split(" ").length >= 3) out.push({ line: start + 1, endLine: end, text });
        buf = [];
        start = -1;
    };
    lines.forEach((raw, i) => {
        const l = raw.trim();
        const item = /^([-*+]|\d+[.)])\s+/.test(l);
        if (!l || /^\|/.test(l) || /^ {4}|\t/.test(raw) || /^#{1,6}\s/.test(l) || item) {
            if (buf.length) flush(i);
            if (/^#{1,6}\s/.test(l) || item) {
                start = i;
                buf = [l.replace(/^#{1,6}\s+|^([-*+]|\d+[.)])\s+(\[[ x]\]\s+)?/, "")];
                // Headings stand alone; list items may wrap onto the next lines.
                if (/^#/.test(l)) flush(i + 1);
            }
            return;
        }
        if (start < 0) start = i;
        buf.push(l.replace(/^>\s?/, ""));
    });
    if (buf.length) flush(lines.length);
    return out;
}

export const GRAMMAR_EXTENSIONS = /\.(tsx?|jsx?|mjs|cjs|html?|mdx?)$/i;

export function extract(file, code) {
    if (/\.(html?)$/i.test(file)) return extractHtml(code);
    if (/\.mdx?$/i.test(file)) return extractMarkdown(code);
    return extractScript(file, code);
}
