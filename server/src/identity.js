'use strict';

// Stand-in: the web client makes a random id once per browser and sends it here.
// It separates users but doesn't prove who they are
const HEADER = 'x-urchin-user';
const VALID = /^[A-Za-z0-9_-]{8,64}$/;

// Who is calling. Your auth module plugs in here: return the signed-in user's id
// from your session instead, and nothing else needs to change
function userOf (req) {
  const id = req.get(HEADER);
  return typeof id === 'string' && VALID.test(id) ? id : null;
}

module.exports = { userOf, HEADER };
