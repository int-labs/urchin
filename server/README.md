# urchin-server

The databank API: personas, databanks and the shared library they draw from.
It is a separate process from the Electron app, and the app is never packaged with it.

**Local only for now.** There is no authentication yet, so the server listens on
`127.0.0.1` and nothing else on the network can reach it. It holds the MongoDB
connection string; the app never should.

## Running it

```bash
cd server
npm install
npm start
```

`npm start` first builds the interview client into `out/web` (`npm run build:web` in the repo
root), which the server serves at `/`. The repo root needs its own `npm install` for that.

It reads the repo-root `.env`:

| Variable | Used for |
|---|---|
| `MONGO_URI_LOCAL` | Atlas connection string (required) |
| `URCHIN_DB` | Database name, default `urchin_databank` |
| `PORT` | Default `5000` |

## The model

- **Library** (`rules`, `role_objectives`, `context_entry`, `scenario`, `scoring_framework`):
  shared, edited in place, no drafts. `position` is the library's display order.
- **Persona** and **databank**: each owns versions. Only drafts can be edited;
  one version at a time is `published`, enforced by a partial unique index.
- A **databank version** picks a persona version, selects library items by id,
  and holds its own `flow`: steps of `{ name, goal, exit_when }` in conversation order.
- A databank version may also hold a `subject_brief`, shown to the subject before the
  call and never sent to the AI, with `reading_minutes` (1 to 60) and
  `conversation_minutes` (1 to 120). Each interview's snapshot freezes all three.
- `scripts/migrate-role-objectives.js` renamed `topics` to `role_objectives` and
  added `flow` and rules' `reason`. It is safe to run again; `URCHIN_DB` picks the database.
- Every change to a persona, databank or their versions goes to `audit_log`.
  Library edits are not logged; each interview's snapshot records its exact prompt.

## Endpoints

All responses are JSON. Ids are 24-character hex strings.

### Library: `:kind` is one of the five library collections

| Method | Path | Does |
|---|---|---|
| GET | `/api/library/:kind` | List, in `position` order |
| GET | `/api/library/:kind/:id` | One item |
| POST | `/api/library/:kind` | Create. Goes to the end of the list unless `position` is sent |
| PATCH | `/api/library/:kind/:id` | Change only the fields sent. Live immediately |
| PUT | `/api/library/:kind/order` | `{ "ids": [...] }`: every id, in the new order |
| DELETE | `/api/library/:kind/:id` | Refused with `409` while a framework or databank uses it |

### Personas and databanks

`personas` / `persona-versions` and `databanks` / `databank-versions` share one shape:

| Method | Path | Does |
|---|---|---|
| GET, POST | `/api/personas` | List, create |
| GET, PATCH | `/api/personas/:id` | Read, rename |
| GET | `/api/personas/:id/versions` | Versions, newest first |
| POST | `/api/personas/:id/versions` | New draft. `from_version_id` copies an existing version first |
| GET, PATCH | `/api/persona-versions/:id` | Read, edit (drafts only, otherwise `409`) |
| POST | `/api/persona-versions/:id/publish` | Archives the live version, publishes this one |
| POST | `/api/persona-versions/:id/archive` | Retire a draft or published version |

Databank versions add one route:

| Method | Path | Does |
|---|---|---|
| GET | `/api/databank-versions/:id/prompt` | The exact instructions this version would send, its hash, and anything blocking publish |

Both version paths also list every version of every parent, newest first:
`GET /api/persona-versions`, `GET /api/databank-versions`.

### For the UI

| Method | Path | Does |
|---|---|---|
| GET | `/api/schema` | Every collection's group, label and fields, from the live validators |
| GET | `/api/audit-log` | The newest 500 audit entries |
| GET | `/api/interview-snapshots` | The newest 500 snapshots |
| POST | `/api/interviews` | `{ "databank_id" }`: starts an interview on its published version. Writes the snapshot, returns `instructions`, `voice`, `matches_published`, and the brief and timers |
| GET | `/api/databank-versions/:id/prompt?for=interview` | The preview, with what would block an interview instead of a publish |

### Interviews: transcripts and scores

| Method | Path | Does |
|---|---|---|
| GET | `/api/interviews` | Every interview, newest first, with databank name, turn count and score |
| GET | `/api/interviews/:id` | One interview: snapshot, flow step names, transcript in order, evaluation |
| POST | `/api/interviews/:id/call` | `{ sdp }`: opens the voice call with OpenAI, after any reading time, and returns `{ sdp }`, OpenAI's answer. Sets `conversation_started_at` once and stores `call_id`; a second call hangs up the first. `409` after the end or the time limit, `502` if OpenAI refuses |
| POST | `/api/interviews/:id/turns` | `{ item_id, speaker: "ai" \| "subject", text, seq }`: one finished turn. Sending the same `item_id` again replaces it |
| POST | `/api/interviews/:id/end` | Sets `ended_at`, hangs up the call and starts the observer, unless the subject said nothing or it was already scored |
| POST | `/api/interviews/:id/evaluate` | Scores again, replacing the earlier result |

### The user's own results (web client)

| Method | Path | Does |
|---|---|---|
| GET | `/api/me/interviews` | The caller's interviews, newest first, with databank name and score. `401` without a user |
| GET | `/api/me/interviews/:id` | One of the caller's interviews: brief, the AI's prompt, flow step names, transcript and evaluation. `404` for anyone else's |

Starting an interview records the caller as `user_id` on the snapshot. After that, only the
same user can save turns to it, open its call or end it; anyone else gets `404`, as if it
didn't exist. Interviews started without a user (the Electron app) have no owner and stay open
to any caller, as before.

**The user comes from one function**, `userOf(req)` in `src/identity.js`. Until your auth
module is wired in, it reads an `x-urchin-user` header that the web client fills with a random
id kept in the browser. That separates users but proves nothing, so replace `userOf` with the
signed-in user from your session before the server is reachable from outside. The admin
routes above (`/api/interviews` and the rest) still have no auth; your auth module needs to
keep them to admins.

The **server holds the OpenAI key** and opens every call itself (`src/realtime.js`), using
`URCHIN_MODEL`, `URCHIN_VOICE` and `URCHIN_TRANSCRIBE_MODEL`. Starting refuses with `503`
when the key is missing, so nobody reads a brief for a call that can't start.

The **server enforces the conversation time** (`src/lifecycle.js`). Every 5 seconds it ends
any running interview more than 10 seconds past `conversation_started_at` plus
`conversation_minutes`, and hangs up its call with OpenAI's `/hangup` endpoint. The client's
own clock ends the call first, so this only matters when the client doesn't. Turns are
accepted until a minute past the deadline, for transcripts that arrive late. The sweep
reads the database, so it also ends interviews left running across a server restart.

The **observer** (`src/observer.js`) scores the subject after the call with a text model,
`URCHIN_EVAL_MODEL` (default `gpt-5.4-mini`). It reads the snapshot's prompt and brief, the flow's
step names, the criteria from `weights_snapshot` and the transcript, and returns a 1 to 5
score per criterion with quotes, the stage reached and a summary. Code, not the model,
checks there is one score per criterion, computes the weighted total, and marks each quote
`found` only if it appears in what the subject said. A failure is stored on the evaluation.

`scripts/add-interview-records.js` creates `interview_turn` and `evaluation` and adds
`ended_at` to snapshots. `scripts/add-brief.js` adds the brief and timer fields to
databank versions and snapshots, extending the live validators. Both are safe to run again.

Starting refuses with `409` when the databank has nothing published, and `422`
when the library has changed under it (an entry emptied, an item deleted).
`matches_published: false` means library edits since publishing changed the
prompt; the interview still runs, and the snapshot records what was said.

### Publishing a databank version

Drafts may be incomplete. Publishing refuses with `422` and a list of problems until:

- the persona version is published
- a scoring framework is selected, with a category, rules and weights
- reading time, if set, has a brief to count down over
- every selected item still exists, and every context entry has content

On success it stores `content_hash`, the SHA-256 of the prompt at that moment.

### Errors

| Status | Meaning |
|---|---|
| `400` | Bad id, unknown or read-only field, invalid JSON, or the collection's validator refused the document (`details` says why) |
| `404` | Not found |
| `409` | Not allowed in the current state, or a unique index refused it |
| `422` | Not ready to publish (`details` lists the problems) |

## Rules the code depends on

- **The interviewer never sees the weights.** `prompt.js` reads the scoring framework
  with a projection of `category` and `allowed_rules` only. Keep it that way.
  Only the observer, after the call, reads them, from the snapshot.
- **The "say you don't know" rule lives in code** (`GAP_RULE` in `prompt.js`), so it
  can't be deleted from the UI. Its wording is neutral; anything specific, such as
  "the hiring team will follow up", belongs in the databank as a rule or scenario.
  It allows small everyday details, so a role-play character can say how old their
  father is, but never anything that changes the situation.
- **Status changes only through `/publish` and `/archive`**, never through PATCH.
