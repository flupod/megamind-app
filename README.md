![MegaMind cover illustration](docs/assets/cover.png)

# MegaMind — AI Coding Workspace

A local AI coding workspace for Codex and Claude Code. Queue work, see which assistant handled it, and review proposed changes before applying them to your project.

| Mode | What happens |
| --- | --- |
| Codex | Codex proposes changes in a disposable work copy. Its activity includes exit codes for the commands it ran. |
| Claude Code | Claude Code proposes changes with restricted file tools. Run checks yourself after reviewing the patch. |
| Codex + Claude | Codex edits the work copy. Claude Code reviews the patch with read-only tools. Read the review before applying. |

MegaMind runs on `127.0.0.1`. It has no account or npm runtime dependencies.

## Quick start

Install [Node.js 22 or newer](https://nodejs.org/en/download). Download or clone the repository and open a terminal in it. Start with the included offline demo:

```sh
npm run demo
```

Choose **Queue task** to run the Tiny Metrics example. Open **Changes** to inspect the patch. Open **Timeline** for the simulated assistant reports and the result from a real Node test run. Each demo mode runs the same example without contacting a provider.

## Use it on your project

1. Install [Git](https://git-scm.com/downloads) and at least one supported coding CLI.
2. Run `npm start` or open `Start MegaMind.cmd` on Windows. The launcher prints a local URL if the browser does not open automatically.
3. Choose **Add project** and paste the absolute path to a trusted local Git repository.
4. Select an assistant mode and describe a focused change. Confirm that your prompt and eligible source files may be sent to the providers you selected. Paired mode may also send those changes to the reviewer.
5. Inspect the changes and timeline. Choose **Review and apply** and confirm the destination. Review `git diff` and run your own tests before committing.

Try a small sample first. [Live verification walkthrough](docs/live-verification.md)

### Provider setup

**Codex** — Install the [official Codex CLI](https://learn.chatgpt.com/docs/cli) and sign in through it. Verify with `codex login status`. MegaMind uses [non-interactive JSON mode](https://learn.chatgpt.com/docs/non-interactive-mode) with workspace-write sandboxing and escalation disabled. This release uses the CLI rather than the [app server protocol](https://learn.chatgpt.com/docs/app-server).

**Claude Code** — Install the current [native Claude Code CLI](https://code.claude.com/docs/en/quickstart). Configure your own Claude Console API key or supported cloud access in the environment that starts MegaMind. Check that your CLI supports `--restricted` and [structured output](https://code.claude.com/docs/en/cli-reference). MegaMind does not offer Claude.ai login or route requests through your subscription credentials. [Authentication guide](https://code.claude.com/docs/en/authentication) · [Anthropic integration terms](https://code.claude.com/docs/en/legal-and-compliance)

Each provider bills under your own agreement and usage limits. MegaMind has no credential fields. Keep credentials in your provider tools or environment.

```sh
npm run doctor
```

The diagnostic checks CLI versions and local setup without submitting a model prompt. Set `MEGAMIND_CODEX_EXE` or `MEGAMIND_CLAUDE_EXE` to the absolute path of an official executable that is not on PATH. On Windows use an `.exe`.

### What goes into a work copy

MegaMind copies supported UTF-8, Git-tracked source from your current working tree. It excludes Git metadata, dotfiles, linked paths, common dependency folders and certain known secret patterns. Review what you share. Pattern checks cannot identify all sensitive data.

The selected assistant proposes edits in that copy. Claude Code uses file tools and has no shell access in MegaMind. Codex can run commands under its CLI sandbox. If the provider's sandbox fails, use the provider's supported setup. Keep the sandbox enabled.

Before applying a patch, MegaMind compares target files with the original snapshot and refuses conflicts. It leaves your Git index alone. Tasks run one at a time and may be cancelled. If a provider fails or changes files during read-only review, MegaMind withholds that paired patch.

### Current limits

The work copy holds up to 3,200 eligible files and 16 MiB of eligible text. Patches are limited to 35 files and 512 KiB of before and after text. Binaries, hidden configuration and untracked source are outside the work copy. Run dependency-heavy checks through your project's normal workflow.

Projects, pending changes, and activity stay in memory until the launcher exits. Keep the session URL private and leave the server on loopback. To open the browser yourself, run `npm start -- --no-open`.

## Development

Run `npm run check` for the local tests. The suite uses fixtures for provider sequencing and requires no provider credentials. See the [verification record](docs/verification.md) for tested behavior and remaining live checks. See [contributing](CONTRIBUTING.md) and [security](SECURITY.md).

## License and artwork

Original source code and documentation use the [MIT license](LICENSE). The logo, cover art, product imagery and project branding are excluded from that license. The cover is an AI-generated illustration. OpenAI, Codex, Anthropic and Claude Code identify compatible tools. MegaMind is an independent project.
