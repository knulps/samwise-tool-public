# Samwise

A local dashboard for Claude Code sessions and the work around them. See which sessions are waiting for a reply, capture ideas from the terminal, and pick up work that has been sitting idle.

Claude Code 세션 중 어디에 답해야 하는지 확인하고, 흩어진 아이디어와 할 일을 한곳에 모으는 로컬 도구입니다.

![Samwise sample board showing an inbox, overdue tasks, and personal and work entries](docs/board-sample.png)

*The board running locally with fictional work and personal entries.*

<details>
<summary>View the mobile board</summary>

<img src="docs/board-mobile.png" width="390" alt="The sample board in a single column at a 390-pixel viewport width">

</details>

## Try the demo

With Node.js 20 or newer, clone the repository and start the sample board.

```sh
git clone https://github.com/knulps/samwise-tool-public.git
cd samwise-tool-public
npm ci
npm run demo
```

Open [the sample board](http://127.0.0.1:4321/board). Changes are saved to a temporary directory and reset on restart. If port 4321 is in use, run `npm run demo -- --port 4322` and open the URL printed in the terminal.

## What it does

- **See what needs a reply.** The session view groups Claude Code sessions by state so you can find sessions waiting for input and pin the ones that matter.
- **Capture and organize work.** `samwise add` captures a thought from any terminal. `/samwise triage` turns inbox entries into personal or work items with priorities and deadlines.
- **Resume work that has gone quiet.** The board and CLI summary surface overdue and dormant items. Research and prototype results can be opened from their cards.

## Engineering decisions

- **Protect browser edits.** The board defers its five-second refresh while you edit. Revision checks reject stale saves, and file locks coordinate changes from the browser and CLI. [Web client](web/app.js) · [State and writes](src/lib/api.mjs)
- **Review changes in their project context.** Applying a research or prototype result opens a fresh Claude Code session in the target folder. The skill asks for approval of the plan before editing project files. [Session launch](src/commands/serve.mjs) · [Apply workflow](skills/samwise/SKILL.md)
- **Keep the data inspectable.** Markdown and YAML hold the inbox and item records. The CLI and the browser share the same rules for surfacing overdue and dormant work. [Storage](src/lib/store.mjs) · [Classification](src/lib/classify.mjs)

## Use Samwise with Claude Code

Run `npm link` from the repository to install the CLI, then start your own board with `samwise serve --open`. The server binds to loopback and stores data in `~/samwise` by default. Set `SAMWISE_HOME` to use a different data directory.

The CLI and web board run on Windows and macOS. Terminal switching, opening a session copy, applying a result from the board, and scheduled startup are Windows features.

[한국어 사용 가이드](docs/usage.md) covers Claude Code skill setup, the daily SessionStart summary, session controls, and optional Git synchronization.

## Development

Run `npm test`. Samwise uses Node.js and a browser interface built with plain JavaScript and CSS.

The bundled Pretendard font is distributed under the [SIL Open Font License 1.1](web/fonts/OFL.txt).
