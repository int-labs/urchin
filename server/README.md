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
| POST | `/api/interviews` | `{ "databank_id" }`: starts an interview on its published version. Writes the snapshot, returns `instructions`, `voice` and `matches_published` |
| GET | `/api/databank-versions/:id/prompt?for=interview` | The preview, with what would block an interview instead of a publish |

Starting refuses with `409` when the databank has nothing published, and `422`
when the library has changed under it (an entry emptied, an item deleted).
`matches_published: false` means library edits since publishing changed the
prompt; the interview still runs, and the snapshot records what was said.

### Publishing a databank version

Drafts may be incomplete. Publishing refuses with `422` and a list of problems until:

- the persona version is published
- a scoring framework is selected, with a category, rules and weights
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
- **The "say you don't know" rule lives in code** (`GAP_RULE` in `prompt.js`), so it
  can't be deleted from the UI. Its wording is neutral; anything specific, such as
  "the hiring team will follow up", belongs in the databank as a rule or scenario.
  It allows small everyday details, so a role-play character can say how old their
  father is, but never anything that changes the situation.
- **Status changes only through `/publish` and `/archive`**, never through PATCH.
