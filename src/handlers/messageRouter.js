const config = require("../../config");
const kb = require("../keyboards/keyboards");
const { getPendingOrder } = require("../services/pendingOrderService");

module.exports = (bot) => {
  // Generic fallback for any stale or unknown callback queries
  bot.on('callback_query', async (ctx, next) => {
    // If the bot was restarted, the callback data may no longer be valid.
    // Clear any pending order for the user and inform them.
    const userId = ctx.from?.id?.toString();
    if (userId) {
      const { clearPendingOrder } = require('../services/pendingOrderService');
      await clearPendingOrder(userId);
    }
    await ctx.answerCbQuery();
    await ctx.reply('⚠️ This action is no longer valid. Please use the menu buttons to continue.', {
      ...require('../keyboards/keyboards').mainMenu(),
    });
    // Do not propagate further.
  });
  const isAdminContext = (ctx) => {
    const chatId = ctx.chat?.id?.toString();
    const userId = ctx.from?.id?.toString();
    return (
      chatId === config.ADMIN_GROUP_ID ||
      (userId && config.ADMIN_USER_IDS.includes(userId))
    );
  };

  // Handle accidental text messages
  bot.on("text", async (ctx, next) => {
    if (ctx.chat.id.toString() === config.ADMIN_GROUP_ID) return next();

    // Let slash commands (e.g. /start) continue to their dedicated handlers.
    if (ctx.message.text.startsWith("/")) return next();

    // Admin text flows are handled by dedicated admin handlers and inline callbacks.
    // Do not block them behind a hardcoded menu-text allowlist.
    if (isAdminContext(ctx)) return next();

    // If it's not a command or a menu button, provide guidance
    const customerButtons = [
      "🛰️ Buy Digital Pass",
      "⚡ Buy License Key",
      "💳 My Wallet",
      "🖥 My Account",
      "🏷 Plans",
      "🎁 Daily Rewards",
      "📞 Support",
      "🔗 Setup Guide",
    ];

    if (customerButtons.includes(ctx.message.text)) {
      return next();
    }

    // Let custom amount capture handler process free text while user is in that flow.
    const pending = await getPendingOrder(ctx.from.id.toString());
    if (pending?.type === "Wallet Top-up Amount Input") return next();

    const menu = await kb.mainMenu();
    await ctx.reply("Please use the menu buttons to continue. 👇", {
      reply_markup: menu.reply_markup,
    });
  });
};
