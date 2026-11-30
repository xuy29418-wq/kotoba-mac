# Contributing to Kotoba

Use Apple Silicon macOS with Xcode Command Line Tools and Python 3. Keep the SQLite schema additive and preserve previous review history, media references and deck IDs. Keep endpoints and credentials bound to each other. Ship only original or appropriately licensed sample content.

Run the following from the checkout before submitting a change.

```sh
python3 scripts/build.py
build/Kotoba.app/Contents/MacOS/Kotoba --self-test
qa_dir=$(mktemp -d)
build/Kotoba.app/Contents/MacOS/Kotoba --qa "$qa_dir" --qa-exit
for file in Web/*.js Tests/*.js; do node --check "$file" || exit 1; done
git diff --check
```

The window suite writes screenshots and `ui-report.json` in the selected directory. Check the result and review the screenshots. Use generated fixtures for tests. Record issues with macOS version, steps to reproduce, and a redacted screenshot when appropriate. Keep private libraries, credentials and local paths out of reports.
