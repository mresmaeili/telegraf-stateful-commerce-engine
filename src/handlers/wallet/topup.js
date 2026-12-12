const kb = require("../../keyboards/keyboards");
const config = require("../../../config");
const { formatMoney } = require("../../utils/formatters");
const { prepareTopup, ERROR_CODES } = require("../../services/walletService");
const { getUserById } = require("../../services/userService");
const {
  setPendingOrder,
  getPendingOrder,
  clearPendingOrder,
} = require("../../services/pendingOrderService");

async function replyPaymentInstructions(ctx, result) {
  await ctx.reply(
    `💳 **Wallet | Step 2/2: Payment**\n\n💰 Amount due: \`${formatMoney(result.amount)}\`\n\n📋 **Payment details:**\n1️⃣ Pay the exact amount using the configured payment provider:\n\nReference: \`${result.accountRef}\`\n\nRecipient: **${result.recipientLabel}**\n\n2️⃣ Then send a screenshot of your receipt below.`,
    { parse_mode: "Markdown", ...kb.backToCustomerWallet() },
  );
}

module.exports = (bot) => {
  bot.hears("💳 My Wallet", async (ctx) => {
    const user = await getUserById(ctx.from.id.toString());
    const balanceText = formatMoney(user?.balance || 0);

    ctx.reply(
      `💳 **Wallet balance**\n\n💰 Available: \`${balanceText}\``,
      { parse_mode: "Markdown", ...kb.walletMenu() },
    );
  });

  bot.action("back_wallet", async (ctx) => {
    const userId = ctx.from.id.toString();
    const pending = await getPendingOrder(userId);
    if (pending?.type === "Wallet Top-up Amount Input") {
      await clearPendingOrder(userId);
    }

    await ctx.answerCbQuery();
    await ctx.editMessageText("💳 Wallet menu");
    await ctx.reply("Choose an option:", kb.walletMenu());
  });

  bot.action("topup_receipt", (ctx) => {
    ctx.editMessageText(
      "Choose a top-up amount:",
      kb.topupMenu(),
    );
  });

  bot.action(/^topup_(\d+)$/, async (ctx) => {
    const amount = Number(ctx.match[1]);
    const userId = ctx.from.id.toString();

    const result = await prepareTopup({ userId, amount });
    if (!result.ok) {
      if (result.code === ERROR_CODES.PAYMENT_CONFIGURATION_MISSING) {
        return ctx.editMessageText(
          "❌ Payments are not configured. Contact the administrator.",
        );
      }
      if (result.code === ERROR_CODES.INVALID_AMOUNT) {
        return ctx.editMessageText("❌ The selected amount is invalid.");
      }

      return ctx.editMessageText(
        "❌ Could not prepare the top-up. Please try again.",
      );
    }

    await ctx.editMessageText("✅ Amount selected.");
    await replyPaymentInstructions(ctx, result);
  });

  bot.action("topup_custom", async (ctx) => {
    const userId = ctx.from.id.toString();
    await setPendingOrder({
      userId,
      type: "Wallet Top-up Amount Input",
      amount: 0,
    });

    await ctx.answerCbQuery();
    await ctx.editMessageText(
      `💳 **Wallet top-up | Custom amount**\n\n✍️ Enter the top-up amount using digits only.\n\n💡 Valid range: **${formatMoney(50000)}** to **${formatMoney(10000000000)}**\n\n📝 Example: \`10000000\``,
      kb.backToCustomerWallet(),
    );
  });

  bot.on("text", async (ctx, next) => {
    if (ctx.chat?.id?.toString() === config.ADMIN_GROUP_ID) return next();

    const raw = (ctx.message.text || "").trim();
    if (raw.startsWith("/")) return next();

    const userId = ctx.from.id.toString();
    const pending = await getPendingOrder(userId);
    if (!pending || pending.type !== "Wallet Top-up Amount Input")
      return next();

    const normalized = raw.replace(/[^\d]/g, "");
    const amount = Number(normalized);

    if (!Number.isFinite(amount) || amount <= 0) {
      return ctx.reply(
        "❌ Invalid amount.\n\n💡 Enter a positive number.\n📝 Example: `10000000`",
        { parse_mode: "Markdown", ...kb.backToCustomerWallet() },
      );
    }

    if (amount < 50000) {
      return ctx.reply(
        `❌ The amount is too small.\n\n💡 Minimum: **${formatMoney(50000)}**\n📝 Entered: ${formatMoney(amount)}`,
        { parse_mode: "Markdown", ...kb.backToCustomerWallet() },
      );
    }

    if (amount > 10000000000) {
      return ctx.reply(
        `❌ The amount is too large.\n\n💡 Maximum: **${formatMoney(10000000000)}**\n📝 Entered: ${formatMoney(amount)}`,
        { parse_mode: "Markdown", ...kb.backToCustomerWallet() },
      );
    }

    const result = await prepareTopup({ userId, amount });
    if (!result.ok) {
      if (result.code === ERROR_CODES.PAYMENT_CONFIGURATION_MISSING) {
        return ctx.reply(
          "❌ Payments are not configured. Contact the administrator.",
          kb.backToCustomerWallet(),
        );
      }
      if (result.code === ERROR_CODES.INVALID_AMOUNT) {
        return ctx.reply(
          "❌ Invalid amount. Choose a value between 50,000 and 10,000,000.",
          kb.backToCustomerWallet(),
        );
      }

      return ctx.reply(
        "❌ A system error occurred. Please try again in five minutes.",
        kb.backToCustomerWallet(),
      );
    }

    await replyPaymentInstructions(ctx, result);
  });

  bot.action("cancel_order", async (ctx) => {
    await clearPendingOrder(ctx.from.id.toString());
    await ctx.editMessageText("❌ The request was cancelled.", kb.backToCustomerWallet());
  });
};
