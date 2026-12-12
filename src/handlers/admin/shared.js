const db = require("../../../database");
const config = require("../../../config");
const {
  formatMoney,
  formatDateTimeUTC,
} = require("../../utils/formatters");
const { getPaymentInfo } = require("../../services/paymentService");
const {
  getPlanStock,
  getAllPlanStock,
  getLowStockPlans,
} = require("../../services/inventoryService");
const {
  getAllPlanCodes,
  normalizePlanCode,
} = require("../../services/planService");

const isAdminChat = (ctx) => {
  const chatId = ctx.chat?.id?.toString();
  const userId = ctx.from?.id?.toString();
  return (
    chatId === config.ADMIN_GROUP_ID ||
    (userId && config.ADMIN_USER_IDS.includes(userId))
  );
};
const money = (value) => formatMoney(value);

async function buildPaymentInfo() {
  return getPaymentInfo();
}

async function buildStatsText(lang = "en") {
  const today = new Date();
  const startOfDay = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
  const [totalUsers, configStats, revenues, lowStockPlans, dailyRevenues] =
    await Promise.all([
      db.User.countDocuments(),
      db.Config.aggregate([
        {
          $group: {
            _id: "$isSold",
            count: { $sum: 1 },
          },
        },
      ]),
      db.Transaction.aggregate([
        { $match: { type: "OUT" } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
      getLowStockPlans(5),
      db.Transaction.aggregate([
        { $match: { type: "OUT", date: { $gte: startOfDay, $lt: endOfDay } } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
    ]);

  let soldConfigs = 0;
  let availableConfigs = 0;
  for (const row of configStats) {
    if (row._id) soldConfigs += row.count;
    else availableConfigs += row.count;
  }
  const totalConfigs = soldConfigs + availableConfigs;
  const soldPercent =
    totalConfigs > 0 ? ((soldConfigs / totalConfigs) * 100).toFixed(1) : 0;

  const totalRevenue = revenues.length > 0 ? revenues[0].total : 0;
  const dailyRevenue = dailyRevenues.length > 0 ? dailyRevenues[0].total : 0;

  const lowStockStatus = lowStockPlans.map((row) => {
    if (lang === "fa") {
      return `  🔴 ${row.plan.title}: ${row.available} remaining`;
    }
    return `  🔴 ${row.plan.title}: ${row.available} left`;
  });

  return `📊 **Dashboard overview** [${formatDateTimeUTC(new Date())}] 

┌─ 👥 Users ─────────────────┐
  Total: ${totalUsers}

┌─ 💾 Inventory ─────────────┐
  Total items: ${totalConfigs}
  ✅ Available: ${availableConfigs}
  ❌ Sold: ${soldConfigs} (${soldPercent}%)

┌─ 💰 Revenue ───────────────┐
  Total: \`${money(totalRevenue)}\`
  Today: \`${money(dailyRevenue)}\`

${lowStockStatus.length ? `┌─ ⚠️ Low stock ─────────────┐\n${lowStockStatus.join("\n")}` : ""}`;
}

async function buildInventoryText(planCode, lang = "en") {
  if (planCode) {
    const normalizedPlanCode = normalizePlanCode(planCode);
    const row = normalizedPlanCode
      ? await getPlanStock(normalizedPlanCode)
      : null;

    if (!row) {
      const planCodes = await getAllPlanCodes();
      return {
        text: `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
        markdown: false,
      };
    }

    const status =
      row.available > 10
        ? "🟢 Healthy"
        : row.available > 3
          ? "🟡 Low"
          : "🔴 Critical";

    return {
      text: `📦 **${row.plan.title}** (${row.code})\n\n${status}\n\nAvailable: ${row.available}\nSold: ${row.sold}\nTotal: ${row.total}\nStock: ${row.stockPercent.toFixed(1)}%`,
      markdown: true,
    };
  }

  const healthyPlans = [];
  const lowPlans = [];
  const criticalPlans = [];

  const rows = await getAllPlanStock();
  for (const row of rows) {
    const line = `${row.plan.title} (${row.code}): ${row.available} available | ${row.stockPercent.toFixed(0)}%`;
    if (row.available > 10) {
      healthyPlans.push(`🟢 ${line}`);
    } else if (row.available > 3) {
      lowPlans.push(`🟡 ${line}`);
    } else {
      criticalPlans.push(`🔴 ${line}`);
    }
  }

  let text = "📦 **Inventory status**\n\n";

  if (healthyPlans.length) {
    text += `🟢 **Healthy (>10 available)**\n${healthyPlans.join("\n")}\n\n`;
  }
  if (lowPlans.length) {
    text += `🟡 **Low stock (3-10)**\n${lowPlans.join("\n")}\n\n`;
  }
  if (criticalPlans.length) {
    text += `🔴 **Critical (<3) - RESTOCK NEEDED**\n${criticalPlans.join("\n")}\n`;
  }

  return { text, markdown: true };
}

module.exports = {
  isAdminChat,
  money,
  buildPaymentInfo,
  buildStatsText,
  buildInventoryText,
};
