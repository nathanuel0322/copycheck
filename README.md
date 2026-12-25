# copycheck

A command-line tool that spellchecks and grammar-checks the user-facing text in a git repo. It uses
[cspell](https://cspell.org) for spelling and a local [LanguageTool](https://languagetool.org) server for grammar,
and it ships a pre-commit hook that catches mistakes before they land.

## Why

Typos in page copy, button labels and emails ship easily because code review focuses on logic. Plain spellcheckers
flag every identifier and class name in a codebase, so people turn them off. copycheck pulls out only the text a
person will read (JSX text, prose strings, visible HTML, Markdown paragraphs) and checks that. Grammar runs against
a LanguageTool server on your own machine, so your text never leaves it and there are no rate limits.

## Example

Given a component with a few mistakes:

<!-- cspell:disable -->
```jsx
<h1>Their is a error in your form</h1>
<p>We will never share your adress with anyone.</p>
<button className="btn-primary">Recieve updates</button>
```

`copycheck` prints:

```text
src/Signup.jsx:5:35  Unknown word "adress" → "address"  [spelling]
src/Signup.jsx:6:39  Unknown word "Recieve" → "Receive"  [spelling]
src/Signup.jsx:4  Did you mean “there”? → "There"  [THEIR_IS]
    …Their is a error in your form…
src/Signup.jsx:4  Use “an” instead of ‘a’ if the following word starts with a vowel sound, e.g. ‘an article’, ‘an hour’. → "an"  [EN_A_VS_AN]
    …Their is a error in your form…
copycheck: 4 suggestions in 1 files.
```
<!-- cspell:enable -->

`btn-primary` isn't flagged, because `className` holds code rather than copy.

## Install

You need git and Node.js 22.18 or newer.

```bash
git clone https://github.com/nathanuel0322/copycheck.git
cd copycheck
npm install
npm link
```

Spelling works right away. Grammar needs a LanguageTool server. Pick one:

```bash
# Docker (copycheck also starts this container on its own when Docker is running)
docker run -d --name languagetool -p 8010:8010 erikvl87/languagetool

# Or natively, with Homebrew
brew install languagetool
languagetool-server --port 8010
```

copycheck looks for the server at `http://localhost:8010`. Set `LANGUAGETOOL_URL` to use a different one. The
server takes about 700 MB of RAM with a 512 MB Java heap. On macOS, `org.languagetool.server.plist` is a LaunchAgent
template that keeps it running. Edit its binary and log paths for your machine before you load it.

## Usage

Run it from anywhere inside a repo:

| Command | What it checks |
| --- | --- |
| `copycheck` | every tracked file |
| `copycheck src/screens` | just those paths |
| `copycheck --since origin/main` | only lines changed on this branch |
| `copycheck --staged` | only lines staged for commit |
| `copycheck --spelling` / `--grammar` | one check only |
| `copycheck --list` | the text grammar would check, without checking it |

Output is `file:line  message → suggestion  [rule]`. It exits 1 when there are suggestions, and `--warn` makes it
exit 0.

### Set up a repo

- `copycheck init` adds a `cspell.json` word list at the repo root. Put project names and other real words there.
  Every `cspell.json` in the repo is used, plus `cspell.base.json` in this repo for words common to all projects.
  The Code Spell Checker extension for VS Code reads the same file.
- `copycheck hook` adds a pre-commit hook that prints suggestions for the staged lines but never blocks the commit.
  `copycheck hook --block` makes it block, and `git commit --no-verify` skips it once. It works alongside husky. On
  machines without copycheck, the hook does nothing.

### Use it from the Claude app

`copycheck mcp` runs a local MCP server with one tool, `check_text`, which checks a draft that isn't in a file. It
uses LanguageTool for both spelling and grammar, so the word lists don't apply. Add it to
`claude_desktop_config.json`, with full paths because the app doesn't read your shell's `PATH`, then restart the app:

```json
{
  "mcpServers": {
    "copycheck": {
      "command": "/full/path/to/node",
      "args": ["/full/path/to/copycheck/bin/copycheck.mjs", "mcp"]
    }
  }
}
```

## How it works

1. It lists the files git tracks, minus generated and vendored ones. With `--staged` or `--since`, it reads
   `git diff` and keeps only the changed lines.
2. cspell checks spelling in JS, TS, Vue, Svelte, HTML, Markdown, Python and text files, using the repo's word lists.
3. For grammar, `lib/extract.mjs` parses JS and TS with the TypeScript compiler and keeps JSX text and string literals
   that read like sentences. It also takes visible text from HTML and paragraphs from Markdown. `{expressions}`
   inside text become a placeholder, which keeps the sentence readable as one piece.
4. Each piece goes to LanguageTool. Its own spelling rules are off since cspell covers spelling, and so are rules that
   misfire on short UI labels (listed in `DISABLED_RULES` in `bin/copycheck.mjs`).

## What it skips

- `node_modules`, `dist`, `build`, virtualenvs, `ios` and `android`, minified files, lock files, files over 300 KB,
  and anything git doesn't track.
- For grammar only: test files and fixtures, plus strings that are code rather than copy, such as class names, URLs,
  CSS values, SQL, `console.*` messages, object keys and attributes like `className` and `href`.

## Limits

- English (en-US) only.
- Grammar output is suggestions, not errors. Comma rules in particular flag optional commas.
- LanguageTool misses many subject-verb agreement errors and comma splices, so a clean result isn't proof.
- If LanguageTool isn't running, the pre-commit hook checks spelling only.
- `{expressions}` show up as `Z` in grammar output.
- Tested on macOS. It should run anywhere Node and git do, but Linux and Windows haven't been tried.
