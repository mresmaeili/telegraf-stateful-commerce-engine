const db = require("../../database");

async function createTopupRequest({ userId, amount, receiptPhotoId }) {
  return db.TopupRequest.create({
    userId,
    amount,
    receiptPhotoId,
    status: "submitted",
  });
}

async function listSubmittedTopupRequests(limit = 20, skip = 0) {
  const safeLimit = Number.isFinite(Number(limit))
    ? Math.max(1, Number(limit))
    : 20;
  const safeSkip = Number.isFinite(Number(skip))
    ? Math.max(0, Number(skip))
    : 0;

  return db.TopupRequest.find({ status: "submitted" })
    .sort({ createdAt: -1 })
    .skip(safeSkip)
    .limit(safeLimit)
    .lean();
}

module.exports = {
  createTopupRequest,
  listSubmittedTopupRequests,
};
