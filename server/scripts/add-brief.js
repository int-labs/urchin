'use strict';

// Adds the subject's brief and the two timers. Databank versions gain subject_brief,
// reading_minutes and conversation_minutes; snapshots freeze them and record
// conversation_started_at. Run from server/: node scripts/add-brief.js
// URCHIN_DB picks the database, as it does for the server. Safe to run twice.

const { connect } = require('../src/db');

const minutes = (max) => ({ bsonType: ['int', 'null'], minimum: 1, maximum: max });

const ADDED = {
  databank_version: {
    // Shown to the subject before the call. Never part of the AI's prompt
    subject_brief: { bsonType: ['string', 'null'] },
    reading_minutes: minutes(60),
    conversation_minutes: minutes(120)
  },
  interview_snapshot: {
    subject_brief: { bsonType: ['string', 'null'] },
    reading_minutes: minutes(60),
    conversation_minutes: minutes(120),
    conversation_started_at: { bsonType: ['date', 'null'] }
  }
};

// Adds properties to the live validator rather than replacing it, so nothing else changes
async function addProperties (db, name, properties) {
  const [info] = await db.listCollections({ name }).toArray();
  if (!info) throw new Error(`${name} does not exist`);
  const schema = info.options?.validator?.$jsonSchema;
  if (!schema) throw new Error(`${name} has no validator to extend`);

  const next = { ...schema, properties: { ...schema.properties, ...properties } };
  await db.command({
    collMod: name,
    validator: { $jsonSchema: next },
    validationLevel: 'moderate',
    validationAction: 'error'
  });
  console.log(`${name}: ${Object.keys(properties).join(', ')}`);
}

async function main () {
  const db = await connect();
  console.log(`Adding the brief and timers to ${db.databaseName}`);
  for (const [name, properties] of Object.entries(ADDED)) await addProperties(db, name, properties);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
