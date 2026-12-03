'use strict';

const express = require('express');
const { getDb, inTransaction, nextPosition } = require('../db');
const { HttpError } = require('../errors');
const { pickWritable, toId } = require('../resources');
const { audit } = require('../audit');

// Builds the routes shared by personas and databanks: a parent that owns
// versions, where only drafts can be edited and one version at a time is published.
function versionedRouter (config) {
  const { parent, version, copyFields } = config;
  const router = express.Router();
  const db = () => getDb();
  const parents = () => db().collection(parent.collection);
  const versions = () => db().collection(version.collection);

  async function mustFind (collection, id, label) {
    const doc = await collection.findOne({ _id: toId(id) });
    if (!doc) throw new HttpError(404, `${label} not found`);
    return doc;
  }

  // --- Parent: the stable identity, such as "Nadia" or "Sales interview" ---

  router.get(`/${parent.path}`, async (req, res) => {
    res.json(await parents().find().sort({ position: 1, _id: 1 }).toArray());
  });

  router.get(`/${parent.path}/:id`, async (req, res) => {
    res.json(await mustFind(parents(), req.params.id, parent.label));
  });

  router.post(`/${parent.path}`, async (req, res) => {
    const doc = { ...pickWritable(parent.collection, req.body), ...config.onParentCreate?.() };
    if (doc.position === undefined) doc.position = await nextPosition(parents());

    const { insertedId } = await parents().insertOne(doc);
    await audit({ entity: parent.collection, entityId: insertedId, action: 'create', changedFields: Object.keys(doc) });
    res.status(201).json({ _id: insertedId, ...doc });
  });

  router.patch(`/${parent.path}/:id`, async (req, res) => {
    const changes = pickWritable(parent.collection, req.body);
    if (Object.keys(changes).length === 0) throw new HttpError(400, 'Nothing to update');

    const updated = await parents().findOneAndUpdate(
      { _id: toId(req.params.id) },
      { $set: changes },
      { returnDocument: 'after' }
    );
    if (!updated) throw new HttpError(404, `${parent.label} not found`);
    await audit({ entity: parent.collection, entityId: updated._id, action: 'update', changedFields: Object.keys(changes) });
    res.json(updated);
  });

  // --- Versions ---

  // Newest first. ObjectIds start with their creation time, so _id order is age order
  router.get(`/${parent.path}/:id/versions`, async (req, res) => {
    const owner = await mustFind(parents(), req.params.id, parent.label);
    res.json(await versions().find({ [version.parentField]: owner._id }).sort({ _id: -1 }).toArray());
  });

  // Starts a new draft. With from_version_id, it copies that version first and
  // then applies any fields sent alongside, which is how a published version is "edited".
  router.post(`/${parent.path}/:id/versions`, async (req, res) => {
    const owner = await mustFind(parents(), req.params.id, parent.label);
    const { from_version_id: fromId, ...fields } = req.body ?? {};

    let copied = {};
    if (fromId !== undefined) {
      const source = await mustFind(versions(), fromId, 'Source version');
      if (!source[version.parentField].equals(owner._id)) {
        throw new HttpError(400, `from_version_id belongs to a different ${parent.label.toLowerCase()}`);
      }
      copied = Object.fromEntries(copyFields.filter((f) => f in source).map((f) => [f, source[f]]));
    }

    const doc = {
      ...copied,
      ...pickWritable(version.collection, fields),
      [version.parentField]: owner._id,
      status: 'draft'
    };
    const { insertedId } = await versions().insertOne(doc);
    await audit({ entity: version.collection, entityId: insertedId, action: 'create', changedFields: Object.keys(doc) });
    res.status(201).json({ _id: insertedId, ...doc });
  });

  // Every version of every parent, newest first, for the UI's list of all versions
  router.get(`/${version.path}`, async (req, res) => {
    res.json(await versions().find().sort({ _id: -1 }).toArray());
  });

  router.get(`/${version.path}/:id`, async (req, res) => {
    res.json(await mustFind(versions(), req.params.id, 'Version'));
  });

  // Only drafts can change. A published version stays exactly as it went live
  router.patch(`/${version.path}/:id`, async (req, res) => {
    const changes = pickWritable(version.collection, req.body);
    if (Object.keys(changes).length === 0) throw new HttpError(400, 'Nothing to update');

    const _id = toId(req.params.id);
    const updated = await versions().findOneAndUpdate(
      { _id, status: 'draft' },
      { $set: changes },
      { returnDocument: 'after' }
    );
    if (!updated) {
      const existing = await versions().findOne({ _id });
      if (!existing) throw new HttpError(404, 'Version not found');
      throw new HttpError(409, `This version is ${existing.status}. Start a new draft from it instead`);
    }
    await audit({ entity: version.collection, entityId: _id, action: 'update', changedFields: Object.keys(changes) });
    res.json(updated);
  });

  // Archives whichever version is live, then publishes this one, in one transaction.
  // The partial unique index would refuse the reverse order.
  router.post(`/${version.path}/:id/publish`, async (req, res) => {
    const draft = await mustFind(versions(), req.params.id, 'Version');
    if (draft.status !== 'draft') {
      throw new HttpError(409, `Only drafts can be published. This version is ${draft.status}`);
    }

    const problems = (await config.findPublishProblems?.(draft)) ?? [];
    if (problems.length) {
      throw new HttpError(422, 'Not ready to publish', problems);
    }
    const extra = (await config.onPublish?.(draft)) ?? {};

    const published = await inTransaction(async (session) => {
      const live = await versions().find(
        { [version.parentField]: draft[version.parentField], status: 'published' },
        { session, projection: { _id: 1 } }
      ).toArray();

      for (const { _id } of live) {
        await versions().updateOne({ _id }, { $set: { status: 'archived' } }, { session });
        await audit({ entity: version.collection, entityId: _id, action: 'archive', changedFields: ['status'] }, session);
      }

      // Re-checks draft status, in case another request published it meanwhile
      const result = await versions().findOneAndUpdate(
        { _id: draft._id, status: 'draft' },
        { $set: { status: 'published', ...extra } },
        { session, returnDocument: 'after' }
      );
      if (!result) throw new HttpError(409, 'This version changed while publishing. Try again');

      await audit({ entity: version.collection, entityId: draft._id, action: 'publish', changedFields: ['status', ...Object.keys(extra)] }, session);
      return result;
    });

    res.json(published);
  });

  router.post(`/${version.path}/:id/archive`, async (req, res) => {
    const _id = toId(req.params.id);
    const updated = await versions().findOneAndUpdate(
      { _id, status: { $in: ['draft', 'published'] } },
      { $set: { status: 'archived' } },
      { returnDocument: 'after' }
    );
    if (!updated) {
      const existing = await versions().findOne({ _id });
      if (!existing) throw new HttpError(404, 'Version not found');
      throw new HttpError(409, 'This version is already archived');
    }
    await audit({ entity: version.collection, entityId: _id, action: 'archive', changedFields: ['status'] });
    res.json(updated);
  });

  return router;
}

module.exports = { versionedRouter };
