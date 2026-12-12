const db = require("../../database");
const config = require("../../config");
const { isUserBanned } = require("../services/moderationService");

const seenUsers = new Set();

function pruneSeenUsersIfNeeded() {
  if (seenUsers.size > 50000) {
    seenUsers.clear();
  }
}

module.exports = async (ctx, next) => {
  const userId = ctx.from?.id.toString();
  if (!userId) return next();

  const chatId = ctx.chat?.id?.toString();

  // Block banned users in all contexts.
  if (await isUserBanned(userId)) return;

  // Skip heavy checks in admin group path.
  if (chatId === config.ADMIN_GROUP_ID) return next();

  // Basic User Creation
  if (!seenUsers.has(userId)) {
    await db.User.updateOne(
      { userId },
      { $setOnInsert: { userId } },
      { upsert: true },
    );
    seenUsers.add(userId);
    pruneSeenUsersIfNeeded();
  }

  return next();
};
