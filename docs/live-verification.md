# Test a live provider with a disposable repository

Start with the offline demo. A live test shares the sample request and any inspected files with your selected providers and may incur charges under your provider plan.

1. Create an empty folder named `tiny-metrics-smoke` in your temporary directory. Open a terminal there and run `git init`.
2. Create `average.mjs` with the following contents.

```js
export function average(values) {
  return values.reduce((sum, n) => sum + n, 0) / values.length;
}
```

3. Run `git add average.mjs`. This lets the workspace identify it as tracked.
4. Start MegaMind from its repository. Add the full path to your test folder and choose one assistant mode. Queue this task.

> Keep `average([2, 4, 6])` equal to 4. Return 0 for an empty array and add a regression test using Node's built-in test runner.

5. Inspect the patch and confirm `git diff` shows no working-tree edits yet.
6. Open the timeline. For paired mode, verify entries for both the editor and reviewer.
7. Confirm **Apply to project**. Run `node --test` from the test repository and inspect `git status --short`.
8. Try each enabled mode in its own fresh test repository. For cancellation, stop while the selected provider is working and confirm the original files stay intact.

Record provider CLI versions and the outcome of each step. If an assistant is unavailable, record its live mode as unverified. The offline fixture tests exercise sequencing and review behavior separately.
