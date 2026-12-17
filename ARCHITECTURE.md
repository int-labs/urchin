# urchin — AI Interview App

A Zoom-shaped desktop app where the interviewer is an LLM. Runs on the
recruiter's Mac. Records locally, uploads the result afterward.

## Settled decisions

| Question | Decision | Why |
|---|---|---|
| Desktop or web? | **Desktop** | Daily repeat user, so install cost amortizes; GB of local audio; reliable continuous disk writes; audio device control; no browser-tab fragility mid-session |
| Electron or Tauri? | **Electron** | Bundles Chromium, so WebRTC and `getUserMedia` behave identically everywhere. Tauri's WKWebView path needs fighting, and non-technical users can't absorb that risk |
| Offline capable? | **No** | Adaptive interviewing requires the Realtime API, which needs a live connection throughout. Zoom has the same constraint |
| Who operates it? | **The recruiter**, on macOS | Candidate is present; recruiter's machine hosts the session |
| Recording location | **Local disk, then upload** | Matches Zoom's local-recording model |
| OpenAI key | **Never on the client** | Backend mints per-session credentials |
| Atlas credentials | **Never on the client** | Backend is the only thing that talks to Atlas |

Electron's costs — ~100 MB installer, heavier memory — are irrelevant for a
daily-use professional tool on a workstation. Its benefit attacks the
project's largest technical risk directly.

## Shape

```
Recruiter's Mac (Electron)
  |
  |-- (1) auth + start session --> your API --> OpenAI (mint session)
  |-- (2) WebRTC audio -------------------------> OpenAI Realtime
  |-- (3) record to local disk (audio + transcript, continuous)
  |
  '-- (4) on completion / reconnect --> your API --> Atlas + object storage
```

Audio flows **directly** between the app and OpenAI. Only the handshake
touches your backend, so you pay no latency or bandwidth for the media.

## Why capture stays in the renderer

Chromium's WebRTC stack provides echo cancellation, noise suppression and
jitter buffering through `getUserMedia` constraints. This is not optional:
the recruiter will sometimes run on speakers, and without AEC the mic picks
up the LLM's own voice and the model interrupts itself. Do not move capture
into a native module to "do it properly" — you would inherit AEC, and that
is real DSP work nobody needs on this critical path.

## The room view

Two screens. A lobby for device checks, and a room holding a two-tile gallery:
the interviewer and the candidate.

The room runs on **local devices only** and opens before any network call, so
it can be built and QA'd with no working API account. Consequences:

- The camera feed is local. The Realtime API carries audio only, and the
  interviewer tile has no video. It shows an orb scaled by the remote audio
  level, which doubles as a speaking indicator
- A failed handshake does **not** close the room. The interviewer tile reads
  `Unavailable` with the reason in the status bar
- A missing microphone does keep the user in the lobby. The interview cannot
  run without it
- A missing camera is not fatal. The tile reads `Camera unavailable`
- The camera is optional by choice too. `Start audio call` never
  requests it, and the gallery drops the candidate tile so only the
  interviewer shows. That is a choice, not a failure, so nothing reads as
  an error

The tile must never imply a working interviewer when there is none. A silent
room that looks healthy is worse than an error.

## macOS microphone permission

Three things are required, and **all three** must be present or the prompt
never appears:

1. Entitlement `com.apple.security.device.audio-input` in the entitlements
   plist. Without it the OS suppresses the prompt entirely ("Policy
   disallows prompt") under hardened runtime
2. `NSMicrophoneUsageDescription` in `Info.plist`, via electron-builder's
   `extendInfo`. Without it the prompt shows Electron's generic placeholder

The camera needs the same three things with its own keys:
`com.apple.security.device.camera` and `NSCameraUsageDescription`. They are
separate grants and separate panes in System Settings, so one being granted
says nothing about the other.
3. `systemPreferences.askForMediaAccess('microphone')` called from the
   **main process**. Renderer `getUserMedia` alone has been reported to fail
   silently — returning a stream with no audio track

Check state with `systemPreferences.getMediaAccessStatus('microphone')`
before starting a session.

### Entitlements file — the expensive footgun

**A custom entitlements plist replaces electron-builder's defaults, it does
not merge with them.** Write a file containing only `audio-input` and you
drop `com.apple.security.cs.allow-jit`, and the app fails to launch after
signing. Keep the defaults and add to them.

- Point **both** `entitlements` and `entitlementsInherit` at plists. Helper
  processes don't inherit automatically; the renderer runs in a helper, so
  `audio-input` is needed in the inherit file too
- Do **not** add `com.apple.security.cs.allow-unsigned-executable-memory`.
  Modern Electron doesn't need it and it weakens the hardened runtime

### TCC is keyed to the code signature

macOS ties a permission grant to bundle identifier + signature, which
produces several confusing failures:

- **Bundle ID mismatch** — if packaging renames the bundle and rewrites
  `CFBundleIdentifier` without re-signing, TCC never prompts and the app
  never appears in the Privacy list. Re-sign *after* packaging
- **Any bundle edit invalidates the signature**, after which TCC silently
  denies everything. Re-sign after edits
- **Ad-hoc rebuilds lose grants** — the CDHash changes, macOS treats it as a
  different app, and the previous grant stops matching. Expect permission to
  appear to reset at random while iterating
- **Dev mode is unreliable for this.** Apps launched from a terminal, or dev
  launchers that edit Electron's `Info.plist` without re-signing, can't
  request TCC permissions at all. Verify on a properly signed build only
- Stale denial cached: `tccutil reset Microphone <bundle-id>`
- Sign consistently (same Developer ID, same bundle ID) so grants survive
  app updates

Verify with `codesign -d -vv` that the signed identifier matches
`CFBundleIdentifier`.

**Denial is a dead end.** macOS will not re-prompt once denied. The app must
detect this and deep-link to System Settings:
`x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone`.
Given the user base, write this path carefully — it is the single most
likely support ticket.

## Signing and notarization — not optional

Unsigned apps are blocked by Gatekeeper. Your users will not know to
right-click then Open, and should not be asked to.

- Apple Developer Program membership ($99/yr) — **enroll first**, approval
  has lead time and blocks everything else
- Developer ID Application certificate
- Hardened runtime + entitlements above
- Notarize with `notarytool`, then staple
- Ship a universal binary (arm64 + x64) unless you know the fleet
- Auto-update via electron-updater, which also requires signing

### Build-machine problem

Development here is on Windows 11. Most of the client is testable there and
transfers unchanged — the renderer is Chromium on both platforms, so
`getUserMedia`, WebRTC, `MediaRecorder`, echo cancellation and the whole
session flow behave the same. Build all of it on Windows.

What does **not** transfer is the macOS permission gate, because Windows has
no equivalent to test against:

| Piece | Where it lives | Testable on Windows? |
|---|---|---|
| `getUserMedia` / WebRTC / AEC | Renderer (Chromium) | Yes — identical |
| `NSMicrophoneUsageDescription` | `Info.plist`, build time | No — no such file |
| `com.apple.security.device.audio-input` | Codesign entitlement, sign time | No — no hardened runtime |
| `askForMediaAccess()` | Electron main, macOS-only API | No — no-op off macOS |
| Notarization | Apple's service, inspects signed binary | No |

These are build-pipeline and signing artifacts, not runtime options. A green
run on Windows exercises none of them.

The practical path, which needs no Mac purchase:

1. Build and iterate on Windows
2. GitHub Actions `macos-*` runners build, sign and notarize — this verifies
   the pipeline (entitlements present, notarization accepted)
3. Put the notarized build on **the recruiter's own Mac** for the one thing
   CI cannot do: confirm audio actually captures, and that the permission
   prompt is comprehensible. This doubles as usability testing on the real
   target hardware

Needed once, early — not a dev machine. If borrowing isn't possible, an
hourly cloud Mac covers it.

## Components

### Client (Electron)

- Renderer: UI + WebRTC session with the Realtime API + `MediaRecorder`
- Main: local recording to disk, SQLite, outbox queue, keychain, permissions
- Writes audio and transcript **incrementally** during the session, so a
  mid-interview network failure costs the remainder, not the whole thing
- Set `contextIsolation: true`, `nodeIntegration: false`; expose main-process
  capability through a narrow preload bridge

### Backend (small — roughly four endpoints)

- `POST /auth` — recruiter sign-in
- `POST /sessions` — accept the client's SDP offer, forward it to
  `/v1/realtime/calls` with the API key, return the SDP answer
- `POST /sessions/:id/artifacts` — accept recording + transcript
- `POST /sessions/:id/report` — generate report, write to Atlas

Holds the real OpenAI key and the Atlas connection string. Nothing else does.

### Databank API (`server/`, built)

The first piece of the backend: CRUD, versioning and publishing for personas,
databanks and the shared library, in `urchin_databank`. Endpoints are listed in
[`server/README.md`](server/README.md). Until auth exists it binds to
`127.0.0.1` only. The decisions it encodes:

- **Library items are shared and edited in place.** Rules, role and
  objectives, context entries, scenarios and scoring frameworks have no drafts
  and no history.
- **The prompt follows OpenAI's realtime prompting guide.** `prompt.js` builds
  it in one order: role and objective, who you are, language, what you know,
  conversation flow, rules (each with its optional reason), situations,
  unclear audio, and the fixed gap rule last. There are no modes: the wording
  is neutral, so the databank's content decides whether it reads as an
  interview or a role-play.
- **The conversation flow belongs to the databank version.** Its steps are
  stored in order inside the version, so publishing freezes them with it.
  Publishing needs at least one role and objective and one step, and every
  step but the last needs a "move on when". Starting an interview skips those
  checks, so versions published before they existed still run.
- **Personas and databanks are versioned.** Only drafts change; publishing
  archives the live version in the same transaction, and a partial unique index
  guarantees one published version each.
- **The publish check is the completeness gate.** Validators allow incomplete
  drafts (`content: null`, empty frameworks); publishing refuses until nothing a
  candidate would hear is missing.
- **The interviewer never sees scoring weights.** The prompt builder reads the
  framework through a projection of `category` and `allowed_rules`.
- **The interview snapshot is the record of what was said.** Library edits are
  not audited, so each interview stores its exact prompt and weights.

### Databank UI (`src/databank/`, built)

The app's home window. React and the Stratagem design system
(`design-system/`), built by Vite into `out/databank/`, which the main process
loads from disk. The interview room keeps its own plain page and opens in a
second window from "Start interview".

- **Generic, driven by the database.** `GET /api/schema` turns each
  collection's `$jsonSchema` validator into a field list; the UI picks a control
  per type (enum → Select, string → TextField, prose → TextArea, id → Combobox,
  ids → checkboxes, list of objects → rows). A new validator field shows up
  without UI code.
- **The renderer never reaches the server.** Every call goes through the
  preload bridge to main (`databank:request`), so the page needs no network
  access and its CSP stays `connect-src 'self'`.
- **Roles are enforced in main, not the page.** `src/main/databank-access.js`
  maps each call to a collection and CRUD action and refuses what the role may
  not do. Admin: everything. Member: read, and create personas, persona
  versions and scenarios, and save turns and end the interviews they run; never
  update or delete (publish, archive and reordering count as updates). The
  audit log and snapshots are admin only.
  The role comes from `URCHIN_ROLE` until a login exists. The server itself is
  still open to anything on the machine, so this is a UI boundary, not security.
- **Start interview is one choice: the databank.** Its published version
  already fixes the persona, rules, role and objectives and scenarios, so an interview only
  runs on something that passed the publish check. The choice lives in the
  interview window's lobby, just above the Start buttons, so the window is not
  bound to a databank and the last check happens right before the call. The
  lobby lists only databanks with a published version, shows who the
  interviewer is, and asks the server for problems (`?for=interview`) before
  enabling Start. Pressing Start calls
  `POST /api/interviews`, which rebuilds the prompt, refuses if the library
  has since broken it (an emptied entry, a deleted scenario), writes the
  `interview_snapshot`, and returns the instructions along with the brief.
  The prompt is not secret: the subject may see it. The server, not the
  client, sends it to OpenAI when the call opens.
  An archived persona version does not block a start: the databank version
  pins it, and versions never change. The snapshot is written before the
  OpenAI handshake, so a failed handshake leaves a snapshot with no call,
  never a call with no record.
- **Starting is two steps when there's a brief.** `interview:begin` checks the
  mic, writes the snapshot (the server refuses if it has no key), and gives
  the renderer the `subject_brief` and the two timers. The brief screen counts
  down `reading_minutes` with the call not yet connected, so reading costs
  nothing on OpenAI. When time is up or the subject presses Start,
  `session:create` sends the SDP offer to `POST /interviews/:id/call`; the
  server opens the call with OpenAI and returns the answer. Once the data
  channel opens, `conversation_minutes` counts down; near the end (2 minutes,
  or 20% of a short call) a `system` message joins the conversation as a cue to
  close, which the AI reads with its next reply, and at zero the interview ends.
  The server keeps its own deadline and hangs up the call if the client
  doesn't end it, so a client can't run past the limit.
- **The web client has two tabs: Start interview and See results.** The
  navbar is hidden while the brief or the call is on screen. When an
  interview ends with something said, the page goes straight to its result
  and checks every 3 seconds until the observer has scored it. See results
  lists the user's own interviews from `/api/me/interviews`; each one shows
  the score, the stage reached, the feedback per criterion (with only the
  quotes found in what the user said), the transcript, and, folded, the
  brief and the AI's prompt. The results code is in `src/renderer/results.js`.
  Every interview belongs to the user who started it (`userOf` in
  `server/src/identity.js`, where the auth module plugs in).
- **The web client follows the design system, as the admin does.** It stays
  plain HTML and JavaScript, so it can't use the React components; instead
  `src/renderer/web.css` imports the design system's stylesheet and builds the
  page's classes from its utilities (`@apply`), copying the class lists of its
  Button, Card, Badge, Select and Tabs. Only the design system's tokens exist,
  so there are no colours of its own. Vite (`vite.web.config.mjs`) compiles it
  into `out/web`, which the server serves and Electron's interview window
  loads. When the design system changes one of those components, its class
  list here needs the same change.
- **Both sides of the conversation are saved, turn by turn.** The session turns
  on input transcription with a separate, cheaper model
  (`URCHIN_TRANSCRIBE_MODEL`, default `gpt-4o-mini-transcribe`); the realtime
  model still only hears audio. The renderer numbers each message as OpenAI adds
  it to the conversation (`conversation.item.added`), because a subject's
  transcript can arrive after the AI has begun replying. It saves the subject's
  turn on `input_audio_transcription.completed` and the AI's on
  `conversation.item.done`. Main holds the running interview's id and relays
  each turn through the role gate to `interview_turn`, one document per turn,
  so a crash keeps everything said so far.
- **Ending an interview starts the observer.** Leave, or closing the interview
  window, calls `/interviews/:id/end` once the last saves have landed. The
  server scores the subject with a text model in the background and stores an
  `evaluation`. Interviews, in the databank window's sidebar, lists every
  interview with its transcript and scores; both roles can read it, and only
  an admin can score again.
- **Two copies of React exist on disk** (the design system keeps its own for
  Storybook). Vite's `dedupe` and the `paths` in `tsconfig.json` make the app
  use one.

### Local storage

- Audio files on disk, not in the database
- SQLite for session metadata, transcript, and the outbox table
  (`status`, `attempts`, `last_error`)
- Encrypt at rest — these are identifiable recordings of real people
- Use `safeStorage` / Keychain for the recruiter's session token

## Credentials

| Secret | Lives in |
|---|---|
| OpenAI API key | Backend only |
| Atlas connection string | Backend only |
| Recruiter session token | macOS Keychain on the client |

### Handshake: unified interface, not ephemeral tokens

The Realtime API offers two browser connection mechanisms. We use the
**unified interface**, which OpenAI recommends for "simpler setup and faster
connections":

1. Client creates an SDP offer and posts it to our trusted server
2. Server POSTs multipart (`sdp` + `session` JSON) to
   `https://api.openai.com/v1/realtime/calls` with the standard API key
3. Server returns the SDP answer; client applies it as remote description

The client never holds an OpenAI credential — not even a short-lived one.
This is strictly better than the ephemeral-token flow
(`/v1/realtime/client_secrets`), which hands the browser a real, if
short-lived, key.

Set `OpenAI-Safety-Identifier` on the server-side request, as a stable hashed
recruiter id. It must be set by the trusted server, never by the client.

Model: `gpt-realtime-2.1`. Data channel label: `oai-events`, created *before*
the offer. Note that the older `/v1/realtime?model=...` path with an
`OpenAI-Beta` header is pre-GA and will not connect.

**Consequence for sequencing:** a trusted server is required in the handshake
even for a bare WebRTC spike. The databank server plays that role
(`openCall()` in `server/src/realtime.js`); the Electron main process only
passes the offer and answer through.

## Failure modes to design for

1. **Network dies mid-interview** — the real one. Local recording continues;
   the LLM side stops. **Decided:** a full-screen overlay reading "Network is
   slow, please check internet connection" with a spinner.
   - `disconnected` — ICE may re-establish on its own, so the spinner is
     honest here. Overlay clears automatically if it recovers
   - `failed`, or `disconnected` for longer than 20s — not recoverable
     without a new handshake. The overlay stops implying recovery and offers
     to end the interview, keeping what was captured
   - A spinner that never resolves is worse than an error, hence the bound
2. **Microphone permission denied** — cannot re-prompt; guide to Settings
3. **Upload fails** — outbox retries with backoff on reconnect
4. **App crashes mid-session** — incremental writes mean the session is
   recoverable; buffering in memory means it isn't
5. **Ephemeral credential expires before connect** — mint late, retry once

## Prep checklist, in order

1. **Enroll in the Apple Developer Program.** Lead time, blocks release
2. **Spike capture on Windows**: bare Electron app, `getUserMedia`, record
   and play back, AEC on speakers. Proves the renderer half
3. **Verify the permission gate on a Mac once**, on a signed,
   notarized build via CI — entitlement + usage string +
   `askForMediaAccess`. An unsigned build will not reproduce the real
   behaviour, and the failure mode is silent: `getUserMedia` resolves with a
   stream that has no audio track
4. Backend: auth + `POST /sessions`. Prove a token mint end to end
5. Client: connect WebRTC to Realtime, hold a conversation
6. Local recording — mix the local mic track and the remote LLM track via
   Web Audio so the recording captures both sides
7. SQLite schema + outbox
8. Report generation (server-side) and the Atlas write
9. Notarization + auto-update

Do not add encryption or the outbox before step 5 works.

## Compliance

AI in hiring is regulated in both the EU and several US jurisdictions.
Design in from the start, not afterward:

- Consent capture at session start
- Retention policy and automated expiry
- Deletion that reaches the local copy, object storage, and the Atlas record
- An audit trail of what the model was asked and what it returned
