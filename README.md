# urchin

Electron shell for an AI-conducted job interview. See
[ARCHITECTURE.md](ARCHITECTURE.md) for the design and the decisions behind it.

## Status

Step 1 of the build: the client shell, a WebRTC session against the OpenAI
Realtime API, and a microphone/AEC diagnostic panel.

Not built yet — these wait on HR's requirements:

- Local recording to disk
- SQLite + outbox
- Report generation and the Atlas write
- The real backend (see *Backend stand-in* below)
- The evaluator that scores a transcript with the snapshot's weights

The interviewer's prompt comes from the databank: the interview window's
lobby picks a databank, and its published version is what the interviewer is
told.

## Running it

```bash
npm install
cp .env.example .env     # then paste your OpenAI API key into .env
npm start
```

**The microphone panel works without an API key.** Use it to confirm echo
cancellation is active before worrying about anything else.

## Databank API

The personas, databanks and shared library live in MongoDB behind a separate
server in [`server/`](server/README.md). It runs on its own and listens on
`127.0.0.1` only, because there is no authentication yet:

```bash
cd server
npm install
npm start
```

## Databank UI

The app opens on the databank: every collection in a sidebar drawer, a list per
collection, and a form per record, built from the design system in
[`design-system/`](design-system/README.md). Start the server first, then:

```bash
npm start            # builds both UIs into out/databank and out/web, then opens the app
```

For working on the UI, run Vite and the app side by side; edits reload live:

```bash
npm run dev:ui       # terminal 1: Vite on localhost:5173
npm run dev          # terminal 2: the app, loading from Vite
npm run typecheck    # checks every design-system prop the UI uses
```

`URCHIN_ROLE` in `.env` picks the role until a login exists: `admin` can do
everything, `member` (the default) can only create and read.

## Backend stand-in

The Realtime API's *unified interface* requires a trusted server in the
handshake: the client posts its SDP offer, the server forwards it to OpenAI
with the real API key, and returns the SDP answer. The browser never holds an
OpenAI credential — not even a short-lived one.

The databank server plays that role. `openCall()` in
[`server/src/realtime.js`](server/src/realtime.js) is the only place that
starts a call with the key; the Electron main process passes the offer and
answer through, and the renderer does not change.

## Why capture lives in the renderer

Chromium's WebRTC stack provides echo cancellation, noise suppression and
auto gain through `getUserMedia` constraints. AEC is not optional: the
recruiter will sometimes run on speakers, and without it the model hears its
own voice and interrupts itself.

The diagnostic panel reads the constraints back with `track.getSettings()`,
because asking for AEC and getting it are different things.

## macOS

Everything except the permission gate is testable on Windows. The gate is not —
Windows has no equivalent, so a green run here is no evidence either way.
`ARCHITECTURE.md` has the full checklist; the short version:

- `build/entitlements.mac.plist` **replaces** electron-builder's defaults
  rather than merging. Removing `com.apple.security.cs.allow-jit` makes the
  signed app crash on launch
- Both `entitlements` and `entitlementsInherit` are needed — the renderer
  runs in a helper process
- TCC ties grants to the code signature; verify on a **signed** build only.
  Dev-mode launches cannot request permissions reliably

## Layout

```
src/main/index.js              windows, mic permission, backend stand-in
src/main/databank-access.js    role check and forwarding for databank calls
src/preload/index.js           the only renderer/main bridge
src/renderer/                  interview client: plain HTML and JS, styled from the design system, built to out/web
src/databank/                  databank UI (React, built to out/databank)
design-system/                 Stratagem design system, used by the databank UI and the interview client
build/entitlements.*.plist     macOS signing
electron-builder.yml           packaging
server/                        databank API (separate process, never packaged)
```
