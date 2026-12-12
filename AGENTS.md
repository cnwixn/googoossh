# Working on googoossh

Keep the Windows x64 build usable from a clean ZIP as a standard user. The launcher must work without npm, a preinstalled X server, a compiler or network downloads. Keep setup files per-user. Preserve loopback binding and X access control.

## Code map

- `scripts/start-windows.ps1` owns the shared display and starts the bundled server. `scripts/prepare-windows-runtime.ps1` verifies and caches archives.
- `server.js` routes HTTP and WebSocket traffic. `lib/ssh-session.js` manages SSH, terminal size and temporary credentials. `lib/native-display.js` owns one desktop X server per tab.
- `public/app.js` manages xterm tabs. The popup uses `public/display.js`, `lib/display-stream.js`, `lib/x11-input.js` and `win/capture.cs`.

## Checks

1. Run `node scripts/check.js` and `git diff --check`. Parse PowerShell files with the Windows PowerShell parser. Keep shell scripts LF and Windows launchers CRLF.
2. For an offline test, start a clean copy with an empty per-user cache, no project node_modules and a system-only PATH. Check both cold and warm startup. Start a second instance and confirm Quit only stops its own X server.
3. For browser tests, install the locked development dependencies with `npm ci`. Set `BASE_URL` to the running URL and `SKIP_TERMINAL=1` for a non-demo server. Run `npm run smoke` with Chrome or Edge. Repeat with `NO_WEBGPU=1`. Use `SHOT_PATH` outside the repository.
4. Use a disposable local SSH host with X11 forwarding. Check desktop window creation and cleanup, popup clicks, typing, clipboard commits, terminal resizing and independent tabs. Avoid testing against personal accounts.
5. For the optional Linux path use `docker compose up --build`. Image builds require network access. The demo SSH profile is for local testing only.

## Updating bundles

When changing capture code, rebuild with `scripts/build-capture.ps1`, replace the archive's capture.exe, update the SHA-256 in `vendor/windows/runtime.json`, and test the archived version. Refresh production modules when the lockfile changes. Preserve third-party licenses and provenance. Keep individual files under 100 MiB.

Review staged paths, commit metadata and the contents of archives. Exclude real usernames, hostnames, keys, app data, caches and diagnostic logs. Use fictional values for any UI screenshots. Keep the README in English and focused on using the application.
