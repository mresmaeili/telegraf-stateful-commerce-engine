const db = require("../../database");

const bannedCache = new Map();
const BANNED_CACHE_TTL_MS = 15000;

function readBanCache(userId) {
  const cached = bannedCache.get(userId);
  if (!cached) return null;
  if (Date.now() - cached.ts > BANNED_CACHE_TTL_MS) {
    bannedCache.delete(userId);
    return null;
  }
  return cached.value;
}

function setBanCache(userId, value) {
  bannedCache.set(userId, { value: Boolean(value), ts: Date.now() });
}

function invalidateBanCache(userId) {
  bannedCache.delete(userId);
}

async function isUserBanned(userId) {
  const cached = readBanCache(userId);
  if (cached !== null) return cached;

  const banned = await db.BannedUser.exists({ userId });
  const value = Boolean(banned);
  setBanCache(userId, value);
  return value;
}

async function banUser(userId, reason = "Manual admin ban") {
  const result = await db.BannedUser.findOneAndUpdate(
    { userId },
    { reason },
    { upsert: true, returnDocument: "after" },
  );
  invalidateBanCache(userId);
  return result;
}

async function unbanUser(userId) {
  const result = await db.BannedUser.deleteOne({ userId });
  invalidateBanCache(userId);
  return result;
}

async function listBannedUsers(limit = 20) {
  return db.BannedUser.find({}).sort({ updatedAt: -1 }).limit(limit).lean();
}

module.exports = {
  isUserBanned,
  banUser,
  unbanUser,
  listBannedUsers,
};
