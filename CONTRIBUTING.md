# Contributing to MegaMind

Use Node.js 22 or newer and Git. Run `npm run check` before opening a pull request. Use `npm run demo` to inspect interface changes without provider access.

Start with a reproducible report or focused patch. Include Node and provider CLI versions, the affected mode, expected behavior and observed outcome. Keep prompts, repositories and logs free of personal data, proprietary source and credentials. See the [live verification sample](docs/live-verification.md).

The renderer calls a fixed local API. Provider commands use argument arrays and receive prompts over standard input. Keep test fixtures synthetic. Add a regression test when changing task order, patch application, provider options or session boundaries.
