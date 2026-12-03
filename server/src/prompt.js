'use strict';

const { createHash } = require('node:crypto');
const { getDb } = require('./db');

// Always appended and never stored, so the UI can't delete it.
// This is the "only answer from the databank" guarantee.
const GAP_RULE =
  'If the answer is not in the material above, say you do not know and that ' +
  'the hiring team will follow up. Never guess.';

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
  const topics = await byIds('topics', entries.map((e) => e.topic_id));
  const scenarios = await byIds('scenario', version.scenario_ids);
  const selectedTopics = await byIds('topics', version.topic_ids);

  return { persona, personaVersion, framework, rules, entries, topics, scenarios, selectedTopics };
}

// Turns the loaded parts into the instructions text sent to OpenAI.
// Order matters: ground rules first, the fixed gap rule last.
function buildPrompt ({ persona, personaVersion: pv, rules, entries, topics, scenarios }) {
  const lines = [];

  lines.push('# Ground rules');
  for (const r of rules) lines.push(`- ${r.rule}`);

  if (persona && pv) {
    lines.push('', '# Who you are');
    lines.push(`Your name is ${persona.display_name}, ${pv.title}.`);
    lines.push(`Tone: ${pv.tone}`);
    lines.push(`Speaking style: ${pv.speaking_style}`);
    lines.push(`How to open: ${pv.opening}`);
    lines.push(`How to close: ${pv.closing}`);
    if (pv.language) lines.push(`Conduct the interview in this language: ${pv.language}.`);
  }

  // Facts grouped under their topic, both in library order.
  // Entries still waiting for content are left out; the publish check flags them
  const ready = entries.filter((e) => typeof e.content === 'string');
  if (ready.length) {
    lines.push('', '# What you know');
    for (const topic of topics) {
      const inTopic = ready.filter((e) => e.topic_id.equals(topic._id));
      if (!inTopic.length) continue;
      lines.push(`## ${topic.topic_name}`);
      for (const e of inTopic) {
        lines.push(e.question ? `- Q: ${e.question}\n  A: ${e.content}` : `- ${e.content}`);
      }
    }
  }

  if (scenarios.length) {
    lines.push('', '# Situations');
    for (const s of scenarios) {
      lines.push(`## ${s.title || s.situation}`);
      lines.push(`When: ${s.situation}`);
      lines.push(`Do: ${s.handling}`);
    }
  }

  lines.push('', '# If something is not covered', GAP_RULE);
  return lines.join('\n');
}

const hashPrompt = (text) => createHash('sha256').update(text).digest('hex');

// What stops a version from going live. Drafts may be incomplete; a published
// version may not, because candidates hear exactly what it contains.
// Starting an interview passes requirePublishedPersona: false, since the pinned persona
// version's text is frozen even after a newer one archives it.
async function findPublishProblems (version, parts, { requirePublishedPersona = true } = {}) {
  const problems = [];
  const missing = (label, requested = [], found = []) => {
    const gone = requested.length - found.length;
    if (gone > 0) problems.push(`${gone} selected ${label} no longer exist`);
  };

  if (!parts.personaVersion) {
    problems.push('The selected persona version does not exist');
  } else if (requirePublishedPersona && parts.personaVersion.status !== 'published') {
    problems.push(`The persona version is ${parts.personaVersion.status}. Publish it first`);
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
  missing('topic(s)', version.topic_ids, parts.selectedTopics);

  for (const e of parts.entries) {
    if (typeof e.content !== 'string') {
      problems.push(`Context entry "${e.question ?? e._id}" has no content yet`);
    }
    if (!parts.topics.some((t) => t._id.equals(e.topic_id))) {
      problems.push(`Context entry "${e.question ?? e._id}" points at a topic that no longer exists`);
    }
  }

  return problems;
}

module.exports = { GAP_RULE, loadParts, buildPrompt, hashPrompt, findPublishProblems };
