'use strict';

const express = require('express');
const { getDb, nextPosition } = require('../db');
const { HttpError } = require('../errors');
const { LIBRARY, pickWritable, toId } = require('../resources');

const router = express.Router();

// Where each kind of library item can be referenced from.
// Used to refuse deleting an item that a framework or databank still uses.
const REFERENCED_BY = {
  rules: [['scoring_framework', 'allowed_rules']],
  role_objectives: [['context_entry', 'role_objective_id'], ['databank_version', 'role_objective_ids']],
  context_entry: [['databank_version', 'context_entry_ids']],
  scenario: [['databank_version', 'scenario_ids']],
  scoring_framework: [['databank_version', 'scoring_framework_id']]
};

function libraryCollection (kind) {
  if (!LIBRARY.includes(kind)) {
    throw new HttpError(404, `Unknown library "${kind}". Use one of: ${LIBRARY.join(', ')}`);
  }
  return getDb().collection(kind);
}

const listInOrder = (collection) =>
  collection.find().sort({ position: 1, _id: 1 }).toArray();

router.get('/:kind', async (req, res) => {
  res.json(await listInOrder(libraryCollection(req.params.kind)));
});

router.get('/:kind/:id', async (req, res) => {
  const item = await libraryCollection(req.params.kind)
    .findOne({ _id: toId(req.params.id) });
  if (!item) throw new HttpError(404, 'Not found');
  res.json(item);
});

router.post('/:kind', async (req, res) => {
  const { kind } = req.params;
  const collection = libraryCollection(kind);
  const doc = pickWritable(kind, req.body);
  if (doc.position === undefined) doc.position = await nextPosition(collection);

  const { insertedId } = await collection.insertOne(doc);
  res.status(201).json({ _id: insertedId, ...doc });
});

// Partial update: only the fields sent are changed. Library items have no drafts,
// so this takes effect immediately for every databank that uses the item.
router.patch('/:kind/:id', async (req, res) => {
  const { kind } = req.params;
  const changes = pickWritable(kind, req.body);
  if (Object.keys(changes).length === 0) {
    throw new HttpError(400, 'Nothing to update');
  }

  const updated = await libraryCollection(kind).findOneAndUpdate(
    { _id: toId(req.params.id) },
    { $set: changes },
    { returnDocument: 'after' }
  );
  if (!updated) throw new HttpError(404, 'Not found');
  res.json(updated);
});

// Drag and drop: the UI sends every id of this library in its new order,
// and each item's position becomes its index in that list.
router.put('/:kind/order', async (req, res) => {
  const collection = libraryCollection(req.params.kind);
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new HttpError(400, 'Body must be { "ids": [...] } in the new order');
  }

  const objectIds = ids.map((v, i) => toId(v, `ids[${i}]`));
  const distinct = new Set(ids.map((v) => v.toLowerCase())).size;
  const total = await collection.countDocuments();
  const found = await collection.countDocuments({ _id: { $in: objectIds } });

  // A partial list would leave the missing items sharing positions with the rest
  if (distinct !== ids.length || found !== ids.length || found !== total) {
    throw new HttpError(400, `Send each of the ${total} existing ids exactly once`);
  }

  await collection.bulkWrite(objectIds.map((_id, position) => ({
    updateOne: { filter: { _id }, update: { $set: { position } } }
  })));
  res.json(await listInOrder(collection));
});

router.delete('/:kind/:id', async (req, res) => {
  const { kind } = req.params;
  const collection = libraryCollection(kind);
  const _id = toId(req.params.id);

  // Deleting an item still in use would leave a databank pointing at nothing
  const usedBy = [];
  for (const [refCollection, field] of REFERENCED_BY[kind]) {
    const refs = await getDb().collection(refCollection)
      .find({ [field]: _id }, { projection: { _id: 1 } })
      .toArray();
    if (refs.length) usedBy.push({ collection: refCollection, ids: refs.map((r) => r._id) });
  }
  if (usedBy.length) {
    throw new HttpError(409, 'Still in use. Remove it from these first', usedBy);
  }

  const { deletedCount } = await collection.deleteOne({ _id });
  if (!deletedCount) throw new HttpError(404, 'Not found');
  res.status(204).end();
});

module.exports = router;
