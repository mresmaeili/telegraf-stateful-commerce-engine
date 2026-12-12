const db = require("../../../database");
const config = require("../../../config");
const kb = require("../../keyboards/keyboards");
const { formatMoney } = require("../../utils/formatters");
const { createTopupRequest } = require("../../services/topupRequestService");
const {
  getPendingOrder,
  clearPendingOrder,
} = require("../../services/pendingOrderService");

module.exports = (bot) => {
  bot.on("photo", async (ctx) => {
    const userId = ctx.from.id.toString();
    let request = null;
    let forwardedToAdmin = false;

    if (ctx.chat.id.toString() === config.ADMIN_GROUP_ID) return;

    const pending = await getPendingOrder(userId);
    if (!pending || pending.type !== "Wallet Top-up") {
      return ctx.reply(
        "⚠️ Open My Wallet and select an amount before submitting a receipt.",
      );
    }

    try {
      const photoId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
      request = await createTopupRequest({
        userId,
        amount: pending.amount,
        receiptPhotoId: photoId,
      });

      await ctx.telegram.sendPhoto(config.ADMIN_GROUP_ID, photoId, {
        caption: `🧾 **New Payment Receipt**\n\n🆔 **Request:** \`${request._id.toString()}\`\n👤 **User:** \`${userId}\`\n💰 **Selected Amount:** \`${formatMoney(pending.amount)}\`\n\nVerify the payment and review the request below:`,
        parse_mode: "Markdown",
        ...kb.adminApprovalMenu(request._id.toString()),
      });
      forwardedToAdmin = true;

      await clearPendingOrder(userId);

      await ctx.reply(
        "✅ **Receipt received.**\nYour payment is under review. You will be notified after your wallet is credited.",
        { parse_mode: "Markdown", ...kb.backToCustomerMenu() },
      );
    } catch (error) {
      console.error("Wallet receipt handler error:", error);

      if (request && !forwardedToAdmin) {
        try {
          await db.TopupRequest.deleteOne({
            _id: request._id,
            status: "submitted",
          });
        } catch (cleanupError) {
          console.error("Wallet receipt rollback error:", cleanupError);
        }
      }

      await ctx.reply(
        "❌ Could not submit the receipt. Please try again or contact support.",
      );
    }
  });
};
