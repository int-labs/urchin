'use strict';

const { createHash } = require('node:crypto');
const { getDb } = require('./db');

// Always appended and never stored, so the UI can't delete it: the "only answer
// from the databank" guarantee. Small details may be filled in so a character stays real
const GAP_RULE = [
  '- Small everyday details that fit who you are and the material above may be filled in naturally, and kept the same for the rest of the conversation.',
  '- Never invent anything that would change the situation: new events, people, numbers, dates, decisions or promises.',
  '- If the person you are playing would not know the answer, say so, in their words.'
];

// Fixed for every databank, following OpenAI's realtime prompting guide
const UNCLEAR_AUDIO = [
  '- Only respond to speech you heard clearly.',
  '- If it was unclear, unintelligible or covered by noise, ask briefly for it to be repeated.',
  '- Do not ask for a repeat the same way twice in a row.'
];

const byIds = (name, ids = []) =>
  getDb().collection(name)
    .find({ _id: { $in: ids } })
    .sort({ position: 1, _id: 1 })
    .toArray();

// Loads everything a databank version selects from the library.
// The framework is read for its rules only: its weights are for the evaluator
// and must never reach the interviewer, so the projection leaves them behind.
async function loadParts (version) {
  const db = getDb();

  const personaVersion = version.persona_version_id
    ? await db.collection('persona_version').findOne({ _id: version.persona_version_id })
    : null;
  const persona = personaVersion
    ? await db.collection('persona').findOne({ _id: personaVersion.persona_id })
    : null;

  const framework = version.scoring_framework_id
    ? await db.collection('scoring_framework').findOne(
      { _id: version.scoring_framework_id },
      { projection: { category: 1, allowed_rules: 1 } }
    )
    : null;

  const rules = await byIds('rules', framework?.allowed_rules);
  const entries = await byIds('context_entry', version.context_entry_ids);
  // Headings for the entries, which may include objectives the version didn't select
  const entryObjectives = await byIds('role_objectives', entries.map((e) => e.role_objective_id));
  const scenarios = await byIds('scenario', version.scenario_ids);
  const objectives = await byIds('role_objectives', version.role_objective_ids);

  return { persona, personaVersion, framework, rules, entries, entryObjectives, scenarios, objectives, flow: version.flow ?? [] };
}

// "Reason" is optional; a rule without one prints as it always did
const ruleLine = (r) => (r.reason ? `- ${r.rule} Reason: ${r.reason}` : `- ${r.rule}`);

// Numbered states: the model finishes one step before the next
function flowLines (flow) {
  const lines = ["Go through these steps in order. Don't move on until the current step's condition is met."];
  flow.forEach((step, i) => {
    lines.push(`${i + 1}. ${step.name}`, `   Goal: ${step.goal}`);
    if (step.exit_when) lines.push(`   Move on when: ${step.exit_when}`);
  });
  return lines;
}

// Turns the loaded parts into the instructions text sent to OpenAI.
// Sections follow OpenAI's realtime prompting guide; the fixed gap rule comes last.
function buildPrompt ({ persona, personaVersion: pv, rules = [], entries = [], entryObjectives = [], scenarios = [], objectives = [], flow = [] }) {
  const lines = [];
  const section = (title, body) => {
    if (lines.length) lines.push('');
    lines.push(`# ${title}`, ...body);
  };

  // First, so everything after it is read in the light of what the conversation is for.
  // Numbered when there are several, so "What you know" can point back to them
  const several = objectives.length > 1;
  if (objectives.length) {
    section('Role and objective', objectives.map((o, i) => (several ? `${i + 1}. ${o.role_objective}` : o.role_objective)));
  }

  if (persona && pv) {
    section('Who you are', [
      `Your name is ${persona.display_name}, ${pv.title}.`,
      `Tone: ${pv.tone}`,
      `Speaking style: ${pv.speaking_style}`,
      `How to open: ${pv.opening}`,
      `How to close: ${pv.closing}`
    ]);
    if (pv.language) section('Language', [`Speak only in this language: ${pv.language}.`]);
  }

  // Facts grouped under their objective, both in library order.
  // Entries still waiting for content are left out; the publish check flags them
  const ready = entries.filter((e) => typeof e.content === 'string');
  if (ready.length) {
    const body = [];
    for (const o of entryObjectives) {
      const inObjective = ready.filter((e) => e.role_objective_id.equals(o._id));
      if (!inObjective.length) continue;
      // A selected objective was already read above: point back instead of repeating it
      const selected = objectives.findIndex((s) => s._id.equals(o._id));
      if (selected === -1) body.push(`## ${o.role_objective}`);
      else if (several) body.push(`## For role and objective ${selected + 1}`);
      for (const e of inObjective) {
        body.push(e.question ? `- Q: ${e.question}\n  A: ${e.content}` : `- ${e.content}`);
      }
    }
    section('What you know', body);
  }

  if (flow.length) section('Conversation flow', flowLines(flow));
  if (rules.length) section('Rules', rules.map(ruleLine));

  if (scenarios.length) {
    section('Situations', scenarios.flatMap((s) => [
      `## ${s.title || s.situation}`, `When: ${s.situation}`, `Do: ${s.handling}`
    ]));
  }

  section('Unclear audio', UNCLEAR_AUDIO);
  section('If something is not covered', GAP_RULE);
  return lines.join('\n');
}

const hashPrompt = (text) => createHash('sha256').update(text).digest('hex');

// What stops a version from going live. Drafts may be incomplete; a published
// version may not, because candidates hear exactly what it contains.
// Starting an interview passes starting: true, since the pinned persona
// version's text is frozen even after a newer one archives it.
// starting: true skips what only publishing demands, so versions published before
// role and objectives and flow existed can still run
async function findPublishProblems (version, parts, { starting = false } = {}) {
  const problems = [];
  const missing = (label, requested = [], found = []) => {
    const gone = requested.length - found.length;
    if (gone > 0) problems.push(`${gone} selected ${label} no longer exist`);
  };

  if (!parts.personaVersion) {
    problems.push('The selected persona version does not exist');
  } else if (!starting && parts.personaVersion.status !== 'published') {
    problems.push(`The persona version is ${parts.personaVersion.status}. Publish it first`);
  }

  if (!starting) {
    if (!version.role_objective_ids?.length) problems.push('No role and objective selected');
    const flow = version.flow ?? [];
    if (!flow.length) problems.push('The conversation flow has no steps');
    flow.forEach((step, i) => {
      if (!step.name?.trim() || !step.goal?.trim()) problems.push(`Flow step ${i + 1} needs a name and a goal`);
      // The last step ends the conversation, so only the ones before it need a way out
      if (i < flow.length - 1 && !step.exit_when?.trim()) {
        problems.push(`Flow step ${i + 1} ("${step.name}") has no "move on when"`);
      }
    });
    // Reading time counts down over the brief, so it needs one
    if (version.reading_minutes && !version.subject_brief?.trim()) {
      problems.push('Reading time is set, but there is no brief for the subject');
    }
  }

  if (!version.scoring_framework_id) {
    problems.push('No scoring framework selected');
  } else if (!parts.framework) {
    problems.push('The selected scoring framework does not exist');
  } else {
    if (!parts.framework.category) problems.push('The scoring framework has no category');
    if (!parts.framework.allowed_rules?.length) problems.push('The scoring framework selects no rules');
    missing('rule(s)', parts.framework.allowed_rules, parts.rules);

    // Read here only to confirm the evaluator will have something to score with
    const weights = await getDb().collection('scoring_framework').findOne(
      { _id: version.scoring_framework_id },
      { projection: { scoring_framework: 1 } }
    );
    if (!weights?.scoring_framework?.length) problems.push('The scoring framework has no weights');
  }

  missing('context entr(y/ies)', version.context_entry_ids, parts.entries);
  missing('scenario(s)', version.scenario_ids, parts.scenarios);
  missing('role and objective(s)', version.role_objective_ids, parts.objectives);

  for (const e of parts.entries) {
    if (typeof e.content !== 'string') {
      problems.push(`Context entry "${e.question ?? e._id}" has no content yet`);
    }
    if (!parts.entryObjectives.some((o) => o._id.equals(e.role_objective_id))) {
      problems.push(`Context entry "${e.question ?? e._id}" points at a role and objective that no longer exists`);
    }
  }

  return problems;
}

module.exports = { GAP_RULE, loadParts, buildPrompt, hashPrompt, findPublishProblems };
