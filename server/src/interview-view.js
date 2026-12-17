'use strict';

// One interview as a page shows it: the snapshot, its transcript in order and its evaluation.
// Both the admin view and the subject's own results use it

const { getDb } = require('./db');

async function detailOf (snapshot) {
  const db = getDb();
  const version = await db.collection('databank_version').findOne(
    { _id: snapshot.databank_version_id }, { projection: { databank_id: 1, flow: 1 } }
  );
  const databank = version
    ? await db.collection('databank').findOne({ _id: version.databank_id }, { projection: { name: 1 } })
    : null;
  const turns = await db.collection('interview_turn').find({ snapshot_id: snapshot._id }).sort({ seq: 1, at: 1 }).toArray();
  const evaluation = await db.collection('evaluation').findOne({ snapshot_id: snapshot._id });
  return {
    ...snapshot,
    databank_name: databank?.name ?? null,
    stages: (version?.flow ?? []).map((s) => s.name),
    turns,
    evaluation
  };
}

module.exports = { detailOf };
