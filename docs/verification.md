# Verification

| Check | Result |
| --- | --- |
| Windows offline checks | `npm run check` passed all 11 tests on Node.js 24.18.0. |
| Chrome offline demo | The paired sample reached review, displayed the two-file patch and recorded an actual Node test exit code of 0. The assistant entries were simulated. |
| Windows live Codex | Codex CLI 0.177.1 proposed an empty-input fix and regression tests in the disposable Tiny Metrics repository. The working tree stayed unchanged until Apply. Both tests passed in the patched repository, and MegaMind left the Git index intact. |
| Windows live Claude Code | Pending verification with a supported Claude Code installation and provider access. |
| Windows live paired mode | Pending. The offline tests verified editor and reviewer sequencing, failure handling and cancellation. |
| Other operating systems | GitHub Actions is configured for Windows, Ubuntu and macOS. The check above records the local Windows run. |

The [live verification walkthrough](live-verification.md) describes how to repeat the provider checks. Use only synthetic source and a provider account you control.
