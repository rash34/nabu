<div align="center">

<img src="assets/brand/nabu-icon.png" alt="Nabu logo" width="120" />

# Nabu

### The proactive AI agent that notices your work before you ask.

**"I noticed this. Shall I do it?"** Nabu doesn't wait for a prompt. It watches your inbox and chats,<br/>
notices what needs attention, proposes the next step and, once you say yes, does the work.

Local-first · Open source · Runs on your own computer with local models (Ollama, LM Studio) or your own API keys

[Why Nabu](#why-nabu) · [Features](#what-it-does-today) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Roadmap](#roadmap) · [Contributing](#contributing)

![status: alpha](https://img.shields.io/badge/status-alpha-orange)
![license: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)
![platform: Windows | macOS | Linux](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![local models](https://img.shields.io/badge/local%20models-Ollama%20%7C%20LM%20Studio-green)

</div>

---

## Why Nabu

Most AI assistants are **reactive**. They sit in a chat box and wait for you to remember to ask. The real work of a small business owner, a freelancer or an operations person lives somewhere else: a customer asking for a price change in a WhatsApp group, a supplier's deadline buried in an e-mail, a promise you made last Tuesday that nobody followed up on.

Nabu is a **proactive (ambient) agent**: it takes ownership of that stream.

- **It notices.** Deadlines, requests, complaints, unanswered questions and promises, across e-mail and WhatsApp.
- **It thinks.** It keeps a running model of who's who, which conversations matter and what's still open.
- **It asks before it acts.** Every action starts as a card: *"Alex asked for the new price in the operations group. Shall I prepare the reply?"*
- **It does the work.** It drafts replies, researches on the web, and makes code changes in your own repo with a commit and a push request.
- **It checks the result.** After a reply goes out, Nabu watches the conversation and only counts the job as done when the other side confirms.

You decide how much it may do alone, per conversation: **observer → advisor → assistant → autonomous**.

> Nabu is named after the Mesopotamian god of scribes and wisdom: the one who keeps the record and writes things down.

## What it does today

| Area | What works now |
|---|---|
| **Sources** | E-mail over IMAP (Gmail, Outlook/Office 365, any IMAP server) and WhatsApp (linked device, QR pairing) |
| **Noticing** | Every message is read by a small local model and turned into structured facts (deadlines, requests, money, people). Code rules and learned weights decide what is worth a card |
| **Mind loop** | Three views: *Noticed*, *Thinking* (open threads Nabu keeps reflecting on) and *Decided* (what it concluded, ready drafts, goals) |
| **Actions** | Draft a reply, remind me before a deadline, follow a conversation, research on the web, work in a project folder or git repo |
| **Sending** | Approved replies are sent through the same channel (SMTP or WhatsApp), only into the conversation they answer. Autonomous mode sends after a cancellable 2-minute delay, with rate limits |
| **Projects** | Register a folder or repo with a short description. When a request matches it (e.g. "update the CRM price"), Nabu reads the code, makes a minimal change, commits, and **asks you before pushing** |
| **Goals** | Give Nabu a goal ("the new price is live and confirmed"). It links the right conversations, reviews progress as messages arrive, and only marks it done when it can quote the confirming message |
| **World model** | People, companies and groups across all sources, with your notes, their conversations and what is still open with them |
| **Standing rules** | "Every time someone in *Ops group* asks for X, do Y": recurring work in plain language |
| **Learning** | Your yes/no/"never again" answers and the edits you make to drafts shape future cards and the writing style of drafts |
| **Phone access** | Optional: open the same UI from your phone through an encrypted tunnel, protected by a long random key |
| **Languages** | UI in 17 languages (English, Turkish, Spanish, Portuguese, French, German, Italian, Dutch, Polish, Russian, Ukrainian, Arabic, Hindi, Indonesian, Japanese, Korean, Chinese) |

## How it works

```
 Sources               Understand               Decide                    Act                   Verify
┌──────────┐      ┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐   ┌──────────────────┐
│ E-mail   │      │ local model →    │    │ notice rules +   │    │ draft reply      │   │ watch the thread │
│ WhatsApp │ ───▶ │ schema-bound     │──▶ │ learned weights, │──▶ │ web research     │──▶│ goal review with │
│ (more    │      │ facts, entities, │    │ reflection over  │    │ code change +    │   │ quoted evidence  │
│  soon)   │      │ world model      │    │ open threads     │    │ commit (push ok?)│   │ follow-up card   │
└──────────┘      └──────────────────┘    └────────┬─────────┘    └──────────────────┘   └──────────────────┘
                                                   │
                                          card: "Shall I do it?"
                                          autonomy level decides who presses yes
```

**Architecture**

```
apps/desktop      Electron shell + React UI (starts agentd as a utility process)
packages/agentd   The background agent: SQLite (node:sqlite), sources, extraction, notice engine,
                  reflection, goals, world model, executor, tools, local JSON-RPC over WebSocket
packages/shared   Protocol types shared by agentd and the UI
```

**Model routing.** Each role picks its own model, so the heavy, always-on work stays local and free and the cloud is used only where it pays off:

| Role | Runs | Typical choice |
|---|---|---|
| Monitoring (every message) | constantly | local: Gemma, Qwen (Ollama / LM Studio) |
| Noticing and reflection | often | local, or a small cloud model |
| Doing the work | on approval | local or cloud (Anthropic, OpenAI) |
| Chat | on demand | any |

Supported providers: **Ollama**, **LM Studio**, **Anthropic**, **OpenAI**. Built on the [Vercel AI SDK](https://ai-sdk.dev) with zod-validated structured output.

## Quick start

**Requirements**

- Node.js **22.5+** (24 recommended; Nabu uses the built-in `node:sqlite`)
- A local model server: [LM Studio](https://lmstudio.ai) or [Ollama](https://ollama.com). Or an Anthropic / OpenAI API key
- Chrome or Edge, for web research (Nabu uses its own separate browser profile)

**Run**

```bash
git clone https://github.com/rash34/nabu.git
cd nabu
npm install
npm run dev
```

Then, in the app:

1. **Settings → Models**: point each role to a model. For a fully local setup, load e.g. Gemma 4 E4B in LM Studio, or run `ollama pull qwen3:4b`.
2. **Sources**: connect an e-mail account (IMAP + app password) and/or WhatsApp (scan the QR code with *Linked devices*).
3. Wait for the first sync. Cards start appearing on the home screen.

Headless agent only (no UI): `npm run agentd`. Connection info is written to `~/.nabu/agentd.json`.

**Where your data lives.** Everything stays in `~/.nabu` (override with `NABU_DATA_DIR`). API keys and e-mail passwords go to the operating system's keychain, never to the database or to a model. For development, `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` environment variables are also read.

## Safety model

Nabu reads private messages and can act on them, so the defaults are deliberately conservative:

- **Ask first by default.** The default autonomy level is *advisor*: nothing starts until you say yes, and you send.
- **Untrusted input stays data.** E-mails, chats and web pages are treated as untrusted. The extraction model has no tools; it can only fill a schema.
- **No invented numbers.** A suggestion whose numbers do not appear in the source is discarded and replaced with a template.
- **Claims need evidence.** A goal is marked done or stuck only if the model quotes a real message from the other side.
- **Guarded sending.** Replies go only into the conversation they answer, with placeholder detection, length and hourly limits, and a 2-minute cancel window in autonomous mode.
- **Code is never published alone.** `git push` always waits for your approval, at every autonomy level, and is never forced.
- **Remote access is locked down.** The phone UI cannot add sources, change secrets, attach folders or raise autonomy.
- **No CAPTCHA solving.** If a site asks for human verification, Nabu stops and tells you.
- **Local only.** The local API listens on `127.0.0.1` with a random token.

> ⚠️ WhatsApp support uses the unofficial multi-device protocol ([Baileys](https://github.com/WhiskeySockets/Baileys)). It is meant for personal use; automated messaging may violate WhatsApp's terms. Use it at your own risk.

## Roadmap

Nabu is **alpha**: it runs every day on a real small-business inbox, but expect rough edges.

**✅ Phase 1: Notice (done)**
E-mail and WhatsApp sources, local extraction, notice engine with learned weights, insight cards, task executor with web research and drafts, 17-language UI.

**✅ Phase 2: Think and act (done)**
Mind loop (noticed / thinking / decided), reflection over open threads, standing rules, projects (code change → commit → push on approval), reply sending over e-mail and WhatsApp, style learning from your edits, phone access.

**🚧 Phase 3: Own the outcome (in progress)**
Goals with evidence-based review, world model of people and groups, outcome verification after every reply, per-conversation autonomy levels. *Next:* merging the same person across sources, better goal suggestions, e-mail send testing across providers.

**🔜 Phase 4: More of your work**
More sources: Gmail/Outlook OAuth, calendar, Telegram, Slack, e-commerce and CRM panels, databases. Sandboxed execution for project work. Automatic model choice based on your hardware.

**🔜 Phase 5: Ship it**
Signed installers for Windows/macOS/Linux, auto-update, a native mobile companion with QR pairing, and a plugin API for new sources and actions.

Have an idea or a use case? [Open an issue](https://github.com/rash34/nabu/issues). Real workflows shape the roadmap.

## Contributing

Contributions are very welcome: code, translations, bug reports and use-case stories alike.

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup and project conventions.
- Good first areas: new sources (`packages/agentd/src/sources/`), translations (`apps/desktop/src/renderer/i18n/locales/`), and notice rules.
- Found a security issue? Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

```bash
npm run typecheck   # TypeScript for agentd and desktop
npm run build       # production build
```

## FAQ

**Is Nabu a chatbot?** No. There is a chat, but the product is the loop that works *without* being asked: notice → propose → act → verify.

**Does my data leave my computer?** Only if you choose a cloud model for a role, and then only the text that role needs. With local models, nothing leaves your machine.

**Which local model should I use?** Small instruction-tuned models work well for monitoring: Gemma 4 E4B (LM Studio) and Qwen3 4B (Ollama) are the tested defaults. Use a stronger model for the "doing the work" role if you have the hardware or an API key.

**How is this different from OpenClaw, Open Interpreter or Claude Code?** Those are excellent agents that you *drive*. Nabu is built to *watch and take initiative* on the communication streams where business work arrives, and to keep track of whether that work actually got done.

## License

[AGPL-3.0](LICENSE). You may use, modify and self-host Nabu freely. If you offer a modified version as a network service, you must share your changes under the same license.

<div align="center">
<sub>Built for people whose work arrives as messages, not as tickets.</sub>
</div>
