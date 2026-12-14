---
name: skill-verify-ui
slug: verify-ui
description: Live web UI verification skill — start the dev/preview server inside the sandbox, verify HTTP readiness, run Playwright interaction & zero-console-error checks, capture screenshots via capture_screenshot, and expose a live preview URL. Use whenever changing frontend UI components, styles, or web flows.
summary_ja: UI 実機検証：ブラウザ起動・操作確認・コンソールエラー 0 件チェック・スクショ取得
kind: skill
---

# Skill: Verify UI (`/verify-ui`)

Prove web UI changes actually render and behave cleanly in a real browser — never rely on typecheck/build alone.

## Procedure

1. **Build & Start Server Safely**
   - Bind the dev or preview server to `0.0.0.0` on a supported port (`5173`, `3000`, `8000`, or `8080`).
   - Detach background servers with stdio redirected (`nohup ... > /tmp/dev.log 2>&1 </dev/null &`) so `bash` returns immediately.
   - Poll `curl -sf http://127.0.0.1:<port> >/dev/null` until ready (inspect `/tmp/dev.log` if startup fails).

2. **Exercise Real Flows & Check Console / Network Health**
   - Run a targeted Playwright check (using pre-installed Chromium at `$PLAYWRIGHT_BROWSERS_PATH` — never run `playwright install`) or browser verification covering:
     - Initial render + zero `console.error` / `pageerror` events.
     - Key user interactions added or modified by your change.
     - No infinite fetch/re-render loops (check repeated network calls) and no overlapping/clipped text at desktop widths.

3. **Capture Concrete Visual Evidence**
   - Call `capture_screenshot` to save PNG evidence into `artifacts/` (displayed inline in chat and Outputs tab).
   - Call `expose_preview` if interactive inspection by the user is helpful.
   - If embedding a screenshot in a GitHub PR body, call `upload_github_attachment` and place the returned URL in the PR body only (not duplicated in chat).
   - Stop temporary servers if they are no longer needed after verification.
