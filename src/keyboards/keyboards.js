const { Markup } = require("telegraf");
const config = require("../../config");
const { getAllPlans } = require("../services/planService");
const { formatMoneyListUi } = require("../utils/formatters");

async function buildDigitalPassMenu() {
  const rows = [];
  const plans = await getAllPlans({ planType: "digitalpass" });

  for (let index = 0; index < plans.length; index += 2) {
    const firstPlan = plans[index];
    const firstPrice = Number(firstPlan.priceNum || 0);
    const firstPriceLabel = formatMoneyListUi(firstPrice);
    const firstUnitLabel = firstPrice % 1000 === 0 ? "k" : "";
    const row = [
      Markup.button.callback(
        `${firstPlan.title} (${firstPriceLabel}${firstUnitLabel} ${config.CURRENCY_CODE})`,
        `confirm_${firstPlan.code}`,
      ),
    ];

    const secondPlan = plans[index + 1] || null;
    if (secondPlan) {
      const secondPrice = Number(secondPlan.priceNum || 0);
      const secondPriceLabel = formatMoneyListUi(secondPrice);
      const secondUnitLabel = secondPrice % 1000 === 0 ? "k" : "";
      row.push(
        Markup.button.callback(
          `${secondPlan.title} (${secondPriceLabel}${secondUnitLabel} ${config.CURRENCY_CODE})`,
          `confirm_${secondPlan.code}`,
        ),
      );
    }

    rows.push(row);
  }

  return Markup.inlineKeyboard(rows);
}

module.exports = {
  // Main Navigation

  // Main menu with separate reward buttons
  mainMenu: async () => {
    return Markup.keyboard([
      ["⚡ Buy License Key", "🛰️ Buy Digital Pass"],
      ["💳 My Wallet", "🖥 My Account"],
      ["🎁 Daily Rewards", "👥 Referral Rewards"],
      ["📞 Support", "🔗 Setup Guide"],
    ]).resize();
  },

  /**
   * Daily Gift Submenu
   * @param {string} userId
   * @returns {Promise<{text: string, keyboard: any}>}
   */
  dailyGiftMenu: async (userId) => {
    const {
      evaluateDailyReward,
      getRewardSettings,
    } = require("../services/rewardService");
    const settings = await getRewardSettings();
    let text =
      "🎁 Daily rewards\n\nYou can claim a reward each time your daily purchases reach the configured threshold.";
    let keyboardRows = [];
    let canClaim = false;
    let claimsToday = 0;
    let totalPurchaseAmount = 0;
    let dailyPurchaseLimit = 0;
    if (userId) {
      const result = await evaluateDailyReward({ userId });
      claimsToday = result.claimsToday || 0;
      totalPurchaseAmount = result.totalPurchaseAmount || 0;
      dailyPurchaseLimit = result.settings?.dailyPurchaseLimit || 0;
      // User can always claim if they have reached threshold and rewards are enabled
      if (
        result.ok &&
        result.settings?.enabled &&
        totalPurchaseAmount >= dailyPurchaseLimit
      ) {
        canClaim = true;
      }
      text += `\n\nClaims today: ${claimsToday}`;
      if (dailyPurchaseLimit) {
        text += `\nThreshold per reward: ${dailyPurchaseLimit}`;
      }
      if (totalPurchaseAmount) {
        text += `\nToday's purchase total: ${totalPurchaseAmount}`;
      }
    }
    if (canClaim) {
      keyboardRows.push([
        Markup.button.callback("🎁 Claim daily reward", "claim_daily_reward"),
      ]);
    }
    keyboardRows.push([
      Markup.button.callback("🏠 Main menu", "back_main_menu"),
    ]);
    return {
      text,
      keyboard: Markup.inlineKeyboard(keyboardRows),
    };
  },

  adminMainMenu: () =>
    Markup.keyboard([
      ["🏠 Home"],
      ["📦 Inventory", "➕ Add inventory item"],
      ["👤 Users", "📨 Support tickets"],
      ["🔧 Settings", "📣 Notifications"],
    ]).resize(),

  // Wallet Management
  walletMenu: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("➕ Top up wallet", "topup_receipt")],
      [Markup.button.callback("📜 Transaction history", "tx_history")],
    ]),

  // NEW: Fixed Amount Selection to avoid user input errors
  topupMenu: () =>
    Markup.inlineKeyboard([
      [
        Markup.button.callback(`800,000 ${config.CURRENCY_CODE}`, "topup_800000"),
        Markup.button.callback(`1,200,000 ${config.CURRENCY_CODE}`, "topup_1200000"),
      ],
      [
        Markup.button.callback(`1,600,000 ${config.CURRENCY_CODE}`, "topup_1600000"),
        Markup.button.callback(`2,000,000 ${config.CURRENCY_CODE}`, "topup_2000000"),
      ],
      [
        Markup.button.callback(`3,700,000 ${config.CURRENCY_CODE}`, "topup_3700000"),
        Markup.button.callback(`10,000,000 ${config.CURRENCY_CODE}`, "topup_10000000"),
      ],
      [
        Markup.button.callback(`20,000,000 ${config.CURRENCY_CODE}`, "topup_20000000"),
        Markup.button.callback("✍ Custom amount", "topup_custom"),
      ],
      [Markup.button.callback("❌ Cancel", "cancel_order")],
    ]),

  // Plan Selection
  digitalPassMenu: () => buildDigitalPassMenu(),

  // NEW: Admin Receipt Approval Buttons
  adminApprovalMenu: (requestId) =>
    Markup.inlineKeyboard([
      [
        Markup.button.callback(
          "✅ Approve & Charge Wallet",
          `approve_req_${requestId}`,
        ),
      ],
      [Markup.button.callback("❌ Reject Receipt", `reject_req_${requestId}`)],
    ]),

  supportTicketAdminMenu: (ticketId) =>
    Markup.inlineKeyboard([
      [
        Markup.button.callback("👁 Details", `support_view_${ticketId}`),
        Markup.button.callback("✅ Close ticket", `support_close_${ticketId}`),
      ],
    ]),

  supportTicketGroupMenu: (ticketId) =>
    Markup.inlineKeyboard([
      [
        Markup.button.callback("👁 Details", `support_view_${ticketId}`),
        Markup.button.callback("✅ Close ticket", `support_close_${ticketId}`),
      ],
    ]),

  adminDashboardMenu: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("🏠 Home", "admin_dashboard_home")],
      [
        Markup.button.callback(
          "📦 Inventory",
          "admin_dashboard_inventory",
        ),
        Markup.button.callback("➕ Add inventory item", "admin_dashboard_addconfig"),
      ],
      [
        Markup.button.callback("👤 Users", "admin_dashboard_users"),
        Markup.button.callback(
          "📨 Support tickets",
          "admin_dashboard_support",
        ),
      ],
      [
        Markup.button.callback("🔧 Settings", "admin_dashboard_config_menu"),
        Markup.button.callback("📣 Notifications", "admin_dashboard_notifications"),
      ],
    ]),

  adminConfigMenu: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("🏠 Home", "admin_dashboard_home")],
      [
        Markup.button.callback("📦 Plans", "admin_dashboard_packages"),
        Markup.button.callback("💳 Payment settings", "admin_dashboard_payment"),
      ],
      [Markup.button.callback("🎁 Daily rewards", "admin_dashboard_rewards")],
      [Markup.button.callback("💰 Adjust wallet", "admin_dashboard_charge")],
      [
        Markup.button.callback(
          "✏️ Set wallet balance",
          "admin_dashboard_set_balance",
        ),
      ],
    ]),

  adminUsersMenu: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("🏠 Home", "admin_dashboard_home")],
      [
        Markup.button.callback(
          "🔎 Find user",
          "admin_dashboard_users_lookup",
        ),
        Markup.button.callback("⏳ Pending", "admin_dashboard_users_pending"),
      ],
      [
        Markup.button.callback("🚫 Banned users", "admin_dashboard_users_banned"),
        Markup.button.callback("🚫 Ban or unban", "admin_dashboard_ban"),
      ],
    ]),

  backToMenu: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("🏠 Main Menu", "back_main_menu")],
    ]),

  backToCustomerMenu: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("🏠 Main menu", "back_main_menu")],
    ]),

  backToWallet: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("⬅ Back to wallet", "back_wallet")],
    ]),

  backToCustomerWallet: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("⬅ Back to wallet", "back_wallet")],
    ]),

  backToAdminDashboard: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("⬅ Back to dashboard", "admin_dashboard_home")],
    ]),

  // Helper for dynamic buttons
  btn: (text, callback) => Markup.button.callback(text, callback),

  // Claim Daily Reward Button
  claimDailyRewardBtn: () =>
    Markup.inlineKeyboard([
      [Markup.button.callback("🎁 Claim daily reward", "claim_daily_reward")],
      [Markup.button.callback("🏠 Main menu", "back_main_menu")],
    ]),
};
