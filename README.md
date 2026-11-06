# copycheck

Spelling and grammar for the human-readable text in any repo in `~/SideWork`: page copy, JSX text, labels, error
messages, emails, HTML and Markdown. Spelling uses [cspell](https://cspell.org); grammar and commas use a
[LanguageTool](https://languagetool.org) server running on this machine, so text never leaves it and there
are no rate limits. Grew out of the checks in `pgowp` (see its `SPELLCHECK.md`).

## Setup (done once per machine)

```bash
cd ~/SideWork/copycheck && npm install
ln -sf ~/SideWork/copycheck/bin/copycheck.mjs ~/.local/bin/copycheck
```

LanguageTool runs natively and a LaunchAgent keeps it up (about 700 MB of RAM with the 512 MB heap cap):

```bash
brew install languagetool
cp ~/SideWork/copycheck/org.languagetool.server.plist ~/Library/LaunchAgents/   # port 8010, KeepAlive, -Xmx512m
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/org.languagetool.server.plist
```

Log: `~/Library/Logs/languagetool.log`. Stop it with `launchctl bootout gui/$(id -u)/org.languagetool.server`.

Without it, copycheck falls back to Docker: if Docker Desktop is running, it starts the `languagetool` container
(`docker run -d --name languagetool -p 8010:8010 erikvl87/languagetool`). The commit hook doesn't wait for that, and
Docker Desktop doesn't run at login here, so until 2026-11-06 the hook skipped grammar every time.

## Use

From anywhere inside a repo:

| Command | What it checks |
| --- | --- |
| `copycheck` | every tracked file |
| `copycheck src/screens` | just those paths |
| `copycheck --since origin/main` | only lines changed on this branch |
| `copycheck --staged` | only lines staged for commit |
| `copycheck --spelling` / `--grammar` | one check only |
| `copycheck --list` | the text grammar would check, without checking it |

Output is `file:line  message → suggestion  [rule]`. It exits 1 when there are suggestions (`--warn` makes it 0).

## Per-repo setup

- `copycheck init` adds a `cspell.json` word list at the repo root. Add project names and identifiers there. Every
  `cspell.json` in the repo is used, plus `cspell.base.json` here for words common to all repos. The VS Code "Code
  Spell Checker" extension reads the same file.
- `copycheck hook` adds a pre-commit hook that prints suggestions for the staged lines but never blocks the commit.
  `copycheck hook --block` makes it block (skip once with `git commit --no-verify`). It works alongside husky. The
  hook does nothing on machines without copycheck, and if LanguageTool isn't up it checks spelling only (and starts
  the Docker container for next time, if Docker is running).

## What it skips

- Generated and vendored files: `node_modules`, `dist`, `build`, virtualenvs, `ios`/`android`, minified files,
  lock files, files over 300 KB, and anything git doesn't track.
- For grammar, test files and fixtures, plus strings that are code rather than copy: class names, URLs, CSS values,
  SQL, `console.*` messages, object keys and attributes like `className` and `href`.
- LanguageTool's spelling rules (cspell covers spelling) and rules that misfire on UI labels and extracted text
  (listed in `DISABLED_RULES` in `bin/copycheck.mjs`). `{expressions}` inside text show up as `Z`.

Grammar output is suggestions, not errors: comma rules in particular flag optional commas.

## Claude Code

The `copycheck` skill in `~/.claude/skills/copycheck` walks Claude through running this, sorting real mistakes from
names, fixing the copy and committing. Ask for "a spelling and grammar pass" in any repo.
