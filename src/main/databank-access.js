'use strict';

// Stands in for the login until auth exists. The renderer asks main for every
// databank call, and main refuses what the current role may not do.

const SERVER = process.env.URCHIN_SERVER_URL || `http://127.0.0.1:${process.env.PORT || 5000}`;

// admin: full CRUD. member: create and read only, and create only where listed.
// Update and delete (publish, archive and reorder are updates) are admin only.
const MEMBER_CREATE = new Set(['persona', 'persona_version', 'scenario', 'interview_snapshot', 'interview_turn', 'evaluation']);
const ROLES = ['admin', 'member'];

function currentRole () {
  const role = process.env.URCHIN_ROLE || 'member';
  return ROLES.includes(role) ? role : 'member';
}

function permissionsFor (role) {
  return {
    role,
    can: (action, collection) => {
      if (role === 'admin') return true;
      if (action === 'read') return true;
      if (action === 'create') return MEMBER_CREATE.has(collection);
      return false;
    }
  };
}

// What the renderer may show. The same rules are enforced in request() below.
function describeAccess () {
  const role = currentRole();
  return { role, memberCreate: [...MEMBER_CREATE] };
}

const LIBRARY = ['rules', 'role_objectives', 'context_entry', 'scenario', 'scoring_framework'];
const PARENTS = { personas: 'persona', databanks: 'databank' };
const VERSIONS = { 'persona-versions': 'persona_version', 'databank-versions': 'databank_version' };
const HEX = /^[0-9a-f]{24}$/i;

// Maps a call to the collection and CRUD action it performs, or null if it is not a known route.
function classify (method, path) {
  const p = path.split('/').filter(Boolean);
  const [a, b, c] = p;
  const id = (x) => x !== undefined && HEX.test(x);

  if (method === 'GET') {
    if (['schema', 'audit-log', 'interview-snapshots'].includes(a) && p.length === 1) return { action: 'read', collection: a };
    // Interviews with their transcripts and scores, for whoever runs them
    if (a === 'interviews' && (p.length === 1 || (p.length === 2 && id(b)))) return { action: 'read', collection: 'interview' };
    // The caller's own results. The server needs a signed-in user for these
    if (a === 'me' && b === 'interviews' && (p.length === 2 || (p.length === 3 && id(c)))) return { action: 'read', collection: 'interview' };
    if (a === 'library' && LIBRARY.includes(b) && (p.length === 2 || (p.length === 3 && id(c)))) return { action: 'read', collection: b };
    if (PARENTS[a] && (p.length === 1 || (p.length === 2 && id(b)) || (p.length === 3 && id(b) && c === 'versions'))) {
      return { action: 'read', collection: p.length === 3 ? `${PARENTS[a]}_version` : PARENTS[a] };
    }
    if (VERSIONS[a] && (p.length === 1 || (p.length === 2 && id(b)) || (p.length === 3 && id(b) && c === 'prompt'))) {
      return { action: 'read', collection: VERSIONS[a] };
    }
    return null;
  }

  // Starting an interview writes its snapshot
  if (method === 'POST' && a === 'interviews' && p.length === 1) return { action: 'create', collection: 'interview_snapshot' };
  if (method === 'POST' && a === 'interviews' && p.length === 3 && id(b)) {
    // Saving a turn and ending are part of running an interview; evaluating again is admin only
    // Opening the call after the brief is part of starting the interview
    if (c === 'call') return { action: 'create', collection: 'interview_snapshot' };
    if (c === 'turns') return { action: 'create', collection: 'interview_turn' };
    if (c === 'end') return { action: 'create', collection: 'evaluation' };
    if (c === 'evaluate') return { action: 'update', collection: 'evaluation' };
    return null;
  }

  if (a === 'library' && LIBRARY.includes(b)) {
    if (method === 'POST' && p.length === 2) return { action: 'create', collection: b };
    if (method === 'PUT' && p.length === 3 && c === 'order') return { action: 'update', collection: b };
    if (method === 'PATCH' && p.length === 3 && id(c)) return { action: 'update', collection: b };
    if (method === 'DELETE' && p.length === 3 && id(c)) return { action: 'delete', collection: b };
    return null;
  }
  if (PARENTS[a]) {
    if (method === 'POST' && p.length === 1) return { action: 'create', collection: PARENTS[a] };
    if (method === 'PATCH' && p.length === 2 && id(b)) return { action: 'update', collection: PARENTS[a] };
    if (method === 'POST' && p.length === 3 && id(b) && c === 'versions') return { action: 'create', collection: `${PARENTS[a]}_version` };
    return null;
  }
  if (VERSIONS[a] && id(b)) {
    if (method === 'PATCH' && p.length === 2) return { action: 'update', collection: VERSIONS[a] };
    if (method === 'POST' && p.length === 3 && ['publish', 'archive'].includes(c)) return { action: 'update', collection: VERSIONS[a] };
  }
  return null;
}

// Forwards one call to the databank server and returns { status, body }.
// Refusals come back in the server's own error shape, so the UI handles both alike.
async function request ({ method, path, body }) {
  const verb = String(method || '').toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(verb) || typeof path !== 'string' || !path.startsWith('/')) {
    return { status: 400, body: { error: 'Bad databank request' } };
  }

  const route = classify(verb, path.split('?')[0]);
  if (!route) return { status: 404, body: { error: `No databank route for ${verb} ${path}` } };

  const { role, can } = permissionsFor(currentRole());
  // Audit log and snapshots are records of other people's work: admin only
  const adminOnly = ['audit-log', 'interview-snapshots'].includes(route.collection);
  if ((adminOnly && role !== 'admin') || !can(route.action, route.collection)) {
    return { status: 403, body: { error: `Your role (${role}) can't ${route.action} ${route.collection}` } };
  }

  let response;
  try {
    response = await fetch(`${SERVER}/api${path}`, {
      method: verb,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (err) {
    return { status: 503, body: { error: `The databank server is not running at ${SERVER}. Start it with "npm start" in server/`, details: err.cause?.code ?? err.message } };
  }

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { error: text.slice(0, 400) };
  }
  return { status: response.status, body: parsed };
}

module.exports = { request, describeAccess, classify };
