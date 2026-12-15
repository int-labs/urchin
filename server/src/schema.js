'use strict';

const { getDb } = require('./db');
const { VOICES, WRITABLE } = require('./resources');

// Describes every collection for the UI, which builds its lists and forms from this.
// Field shapes come from the live $jsonSchema validators; this file adds what they can't say.

// The sidebar's groups, in order. Each entry is one collection.
const COLLECTIONS = [
  { name: 'rules', label: 'Rules', group: 'Library', titleField: 'rule' },
  { name: 'role_objectives', label: 'Role and objectives', group: 'Library', titleField: 'role_objective' },
  { name: 'context_entry', label: 'Context entries', group: 'Library', titleField: 'question' },
  { name: 'scenario', label: 'Scenarios', group: 'Library', titleField: 'title' },
  { name: 'scoring_framework', label: 'Scoring frameworks', group: 'Library', titleField: 'category' },
  { name: 'persona', label: 'Personas', group: 'Personas', titleField: 'display_name' },
  { name: 'persona_version', label: 'Persona versions', group: 'Personas', titleField: 'title', versionOf: 'persona' },
  { name: 'databank', label: 'Databanks', group: 'Databanks', titleField: 'name' },
  { name: 'databank_version', label: 'Databank versions', group: 'Databanks', titleField: 'databank_id', versionOf: 'databank' },
  { name: 'audit_log', label: 'Audit log', group: 'Records', titleField: 'entity', readOnly: true },
  { name: 'interview_snapshot', label: 'Interview snapshots', group: 'Records', titleField: 'started_at', readOnly: true }
];

// Which collection an id field points at. Validators only say "objectId".
const REFS = {
  role_objective_id: 'role_objectives',
  allowed_rules: 'rules',
  persona_id: 'persona',
  persona_version_id: 'persona_version',
  databank_id: 'databank',
  scoring_framework_id: 'scoring_framework',
  context_entry_ids: 'context_entry',
  scenario_ids: 'scenario',
  role_objective_ids: 'role_objectives',
  databank_version_id: 'databank_version'
};

// Prose fields get a growing text area instead of a one-line input
const MULTILINE = new Set(['rule', 'reason', 'role_objective', 'goal', 'exit_when', 'content', 'situation', 'handling', 'opening', 'closing', 'speaking_style', 'subject_brief']);

// Enums that live in code rather than in a validator
const CODE_ENUMS = { voice: VOICES };

// Set by the server on create, never by the client, but needed to create a version
const PARENT_FIELDS = { persona_version: 'persona_id', databank_version: 'databank_id' };

const typesOf = (prop) => [].concat(prop.bsonType ?? []);

function describeField (collection, name, prop, required) {
  const types = typesOf(prop);
  const nullable = types.includes('null');
  const base = types.find((t) => t !== 'null');
  const field = {
    name,
    required,
    nullable,
    writable: Boolean(WRITABLE[collection]?.[name]) || PARENT_FIELDS[collection] === name
  };

  const enumValues = prop.enum ?? CODE_ENUMS[name];
  if (enumValues) return { ...field, type: 'enum', options: enumValues };
  if (base === 'objectId') return { ...field, type: 'ref', ref: REFS[name] ?? null };
  if (base === 'string') return { ...field, type: MULTILINE.has(name) ? 'text' : 'string' };
  if (base === 'int') return { ...field, type: 'int' };
  if (['double', 'decimal', 'long'].includes(base) || types.includes('double')) return { ...field, type: 'number' };
  if (base === 'date') return { ...field, type: 'date' };
  if (base === 'bool') return { ...field, type: 'boolean' };

  if (base === 'array') {
    const items = prop.items ?? {};
    if (typesOf(items).includes('objectId')) return { ...field, type: 'refs', ref: REFS[name] ?? null };
    if (typesOf(items).includes('object') && items.properties) {
      return { ...field, type: 'list', fields: describeProperties(collection, items) };
    }
    return { ...field, type: 'json' };
  }
  return { ...field, type: 'json' };
}

function describeProperties (collection, schema) {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {}).map(([name, prop]) =>
    describeField(collection, name, prop, required.has(name)));
}

async function describeCollections () {
  const infos = await getDb().listCollections({}, { nameOnly: false }).toArray();
  const validators = Object.fromEntries(infos.map((c) => [c.name, c.options?.validator?.$jsonSchema ?? {}]));

  return COLLECTIONS.map((meta) => {
    const parentField = PARENT_FIELDS[meta.name];
    // A version's form starts with what it belongs to
    const fields = describeProperties(meta.name, validators[meta.name] ?? {})
      .sort((a, b) => (b.name === parentField) - (a.name === parentField));
    // List items inherit writability from their array field
    for (const f of fields) {
      if (f.type === 'list') f.fields = f.fields.map((sub) => ({ ...sub, writable: f.writable }));
    }
    return { ...meta, fields };
  });
}

module.exports = { describeCollections };
