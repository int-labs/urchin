'use strict';

// An error that already knows its HTTP status, thrown from any route.
class HttpError extends Error {
  constructor (status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Express recognises an error handler by its four parameters, so `next` must stay.
// eslint-disable-next-line no-unused-vars
function errorHandler (err, req, res, next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: err.message,
      ...(err.details !== undefined && { details: err.details })
    });
  }

  // 121: the collection's $jsonSchema validator refused the document
  if (err.code === 121) {
    return res.status(400).json({
      error: 'Rejected by the database validator',
      details: err.errInfo?.details
    });
  }

  // 11000: a unique index refused it, for example a second published version
  if (err.code === 11000) {
    return res.status(409).json({
      error: 'Conflicts with a unique index',
      details: err.keyValue
    });
  }

  // express.json() could not parse the request body
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body is not valid JSON' });
  }

  console.error(err);
  res.status(500).json({ error: 'Internal error' });
}

module.exports = { HttpError, errorHandler };
