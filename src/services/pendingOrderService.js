const db = require("../../database");

async function setPendingOrder({ userId, type, amount }) {
  return db.PendingOrder.findOneAndUpdate(
    { userId },
    { type, amount },
    { upsert: true, returnDocument: "after" },
  );
}

async function getPendingOrder(userId) {
  return db.PendingOrder.findOne({ userId });
}

async function clearPendingOrder(userId) {
  return db.PendingOrder.deleteOne({ userId });
}

async function listPendingOrders({ type, limit = 20 } = {}) {
  const query = type ? { type } : {};

  return db.PendingOrder.find(query)
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();
}

module.exports = {
  setPendingOrder,
  getPendingOrder,
  clearPendingOrder,
  listPendingOrders,
};
