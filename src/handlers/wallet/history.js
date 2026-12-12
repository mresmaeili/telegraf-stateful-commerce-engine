const kb = require("../../keyboards/keyboards");
const { formatDateISO, formatMoney } = require("../../utils/formatters");
const { getRecentTransactions } = require("../../services/userService");

module.exports = (bot) => {
  bot.action("tx_history", async (ctx) => {
    const userId = ctx.from.id.toString();
    const txs = await getRecentTransactions(userId, 5);

    if (!txs.length) {
      return ctx.answerCbQuery("No transactions have been recorded yet.");
    }

    const history = txs
      .map((tx) => {
        const sign = tx.type === "IN" ? "+" : "-";
        const descriptionMap = {
          "Wallet Top-up Approved": "Wallet top-up approved",
          "Manual Admin Charge": "Wallet manually credited by an admin",
          "Manual Admin Balance Set": "Wallet balance manually updated",
        };
        const description =
          descriptionMap[tx.description] || tx.description || "Transaction";
        return `${sign}${formatMoney(tx.amount)} | ${description} | ${formatDateISO(tx.date)}`;
      })
      .join("\n");

    await ctx.editMessageText(`📜 **Latest 5 transactions**\n\n${history}`, {
      parse_mode: "Markdown",
      ...kb.backToCustomerWallet(),
    });
  });
};
