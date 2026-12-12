const db = require("../../database");

async function getUserById(userId) {
  return db.User.findOne({ userId });
}

async function getRecentTransactions(userId, limit = 5) {
  return db.Transaction.find({ userId }).sort({ date: -1 }).limit(limit);
}

async function getUserOverview(userId) {
  const user = await getUserById(userId);
  if (!user) return null;

  const transactions = await getRecentTransactions(userId, 5);
  return { user, transactions };
}

async function getUserPurchasedConfigs(userId, limit = 10) {
  return db.Config.find({
    soldTo: userId,
    isSold: true,
  })
    .sort({ soldDate: -1 })
    .limit(limit)
    .lean();
}

async function getPurchasedConfigByIdForUser({ userId, configId }) {
  return db.Config.findOne({
    _id: configId,
    soldTo: userId,
    isSold: true,
  }).lean();
}

module.exports = {
  getUserById,
  getRecentTransactions,
  getUserOverview,
  getUserPurchasedConfigs,
  getPurchasedConfigByIdForUser,
};
