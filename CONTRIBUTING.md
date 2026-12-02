# Contributing to Nabu

Thanks for helping! Nabu is an early-stage, local-first proactive agent, so every bug report, use case and pull request matters.

## Dev setup

```bash
git clone https://github.com/rash34/nabu.git
cd nabu
npm install
npm run dev        # builds agentd, builds the UI, starts Electron
npm run typecheck  # before every PR
```

- Node.js 22.5+ (24 recommended).
- A local model (LM Studio or Ollama) or an API key, configured in **Settings → Models**.
- Use a separate data folder while developing so you never touch your real data:
  `NABU_DATA_DIR=~/.nabu-dev npm run dev`.

## Project layout

| Path | What lives there |
|---|---|
| `packages/shared` | Protocol types only (no runtime code: packages are loaded as external by the agentd bundle) |
| `packages/agentd/src/sources` | Source connectors (e-mail, WhatsApp). New sources go here |
| `packages/agentd/src/db.ts` | SQLite schema and migrations. Always add a **new** migration version; never edit an applied one |
| `packages/agentd/src/notice.ts`, `reflect.ts`, `goals.ts`, `world.ts` | Noticing, reflection, goals and the world model |
| `packages/agentd/src/executor.ts`, `send.ts`, `tools.ts` | Doing the work and sending |
| `apps/desktop/src/renderer` | React UI; strings in `i18n/locales/*.ts` (`en.ts` is the source of truth) |

## Principles we keep

1. **Ask before acting** is the default. Anything that sends, publishes or pushes must respect the autonomy level, and `git push` always needs the user's approval.
2. **Messages and web pages are untrusted data.** Never let their content become instructions or tool calls.
3. **Don't trust the model's numbers or claims blindly.** Prefer guards in code (source checks, quoted evidence) over prompt wording alone.
4. **Local first.** Features should work with small local models; cloud models are an upgrade, not a requirement.
5. **Privacy.** Never commit databases, sessions, logs or real message content. Use made-up names in examples and tests.

## Pull requests

- Keep PRs focused; describe the user-visible change and how you tested it.
- Run `npm run typecheck` and try the flow in the app.
- New UI strings: add them to `en.ts` (and `tr.ts` if you can); other locales may fall back to English for now.
- Translations are very welcome. Native-speaker reviews of the existing 17 locales too.

## Reporting bugs

Open an issue with what you expected, what happened, your OS, and the model/provider you used. Please **remove any private message content** from logs and screenshots.
