const kb = require("../../keyboards/keyboards");
const { Markup } = require("telegraf");
const db = require("../../../database");
const { formatDateTimeUTC, formatMoney } = require("../../utils/formatters");
const { getAllPlanCodes } = require("../../services/planService");
const {
  listSubmittedTopupRequests,
} = require("../../services/topupRequestService");
const {
  listActiveTickets,
  closeTicket,
} = require("../../services/supportService");
const {
  validateNotificationMessage: validateNotificationMessageShared,
  sendBroadcastMessages: sendBroadcastMessagesShared,
} = require("../../services/notificationService");
const {
  approveTopupRequest,
  rejectTopupRequest,
  ERROR_CODES: WALLET_ERROR_CODES,
} = require("../../services/walletService");
const {
  getRewardOverview,
  updateRewardSettings,
  listRewardConfigs,
  listRewardClaims,
  markRewardConfigDelivered,
  markRewardConfigDeliveryFailed,
  getRewardConfigById,
} = require("../../services/rewardService");
const {
  isAdminChat,
  money,
  buildStatsText,
  buildPaymentInfo,
} = require("./shared");
const {
  getUserOverview,
  getUserPurchasedConfigs,
} = require("../../services/userService");

// chatId -> { step: "user_id" | "amount", userId }
const chargeSessionMap = new Map();
// chatId -> { step: "user_id" | "balance", userId }
const setBalanceSessionMap = new Map();
// chatId -> last admin panel message id
const adminPanelMessageMap = new Map();
// chatId:userId -> notification wizard session
// { mode: "user" | "all" | "active", step: "user_id" | "days" | "message", userId?, days?, message? }
const notifySessionMap = new Map();
// chatId:userId -> { step: "user_id" }
const userLookupSessionMap = new Map();
const rewardSettingsSessionMap = new Map();
const USERS_PENDING_PAGE_SIZE = 10;
const USERS_BANNED_PAGE_SIZE = 10;

const escapeMarkdown = (value) =>
  String(value ?? "").replace(/([_*[\]()`])/g, "\\$1");

const getLang = () => "en";

const safeEditMessage = async (ctx, text, extra = {}) => {
  try {
    await ctx.editMessageText(text, {
      parse_mode: "Markdown",
      ...extra,
    });
  } catch (err) {
    const msg = err?.description || err?.message || "";
    if (!String(msg).includes("message is not modified")) throw err;
  }
};

const renderAdminPanel = async (ctx, text, keyboard = {}, options = {}) => {
  const { markdown = true, forceNew = false } = options;
  const chatId = ctx.chat.id;
  const parseOptions = {
    ...(markdown ? { parse_mode: "Markdown" } : {}),
    ...keyboard,
  };

  if (!forceNew) {
    const messageId = adminPanelMessageMap.get(chatId);
    if (messageId) {
      try {
        await ctx.telegram.editMessageText(chatId, messageId, undefined, text, {
          ...parseOptions,
        });
        return;
      } catch (err) {
        // Ignore and send a new panel message.
      }
    }
  }

  const sent = await ctx.reply(text, parseOptions);
  if (sent?.message_id) {
    adminPanelMessageMap.set(chatId, sent.message_id);
  }
};

const getNotifySessionKey = (ctx) => {
  const chatId = String(ctx.chat?.id || "");
  const userId = String(ctx.from?.id || "");
  return `${chatId}:${userId}`;
};

const buildUserOverviewReply = async ({ userId }) => {
  const overview = await getUserOverview(userId);
  if (!overview) {
    return {
      ok: false,
      text: `❌ User \`${userId}\` was not found.`,
      extra: { parse_mode: "Markdown" },
    };
  }

  const { user, transactions: txs } = overview;
  const txText = txs.length
    ? txs
        .map((tx) => {
          const txDate = tx.date
            ? formatDateTimeUTC(tx.date)
            : "Unknown";
          const txDescription = escapeMarkdown(tx.description || "Transaction");
          const directionEmoji = tx.type === "IN" ? "⬆️" : "⬇️";
          return `${directionEmoji} \`${money(tx.amount)}\`\n${txDescription}\n🕒 ${txDate}`;
        })
        .join("\n\n")
    : "None";

  const purchases = await getUserPurchasedConfigs(userId, 5);
  const purchaseText = purchases.length
    ? purchases
        .map((purchase, index) => {
          const configId = purchase._id.toString();
          const soldDate = purchase.soldDate
            ? formatDateTimeUTC(purchase.soldDate)
            : "Unknown";
          const status = escapeMarkdown(
            formatDeliveryStatusLabel(purchase.deliveryStatus),
          );
          const planCode = escapeMarkdown(purchase.planCode || "Unknown");
          return `${index + 1}. \`${planCode}\`\nID: \`${configId}\`\n🕒 ${soldDate} | ${status}`;
        })
        .join("\n\n")
    : "None";

  const purchaseButtons = purchases.map((purchase, index) => {
    const configId = purchase._id.toString();
    const planCode = String(purchase.planCode || "config");
    return [
      Markup.button.callback(
        `📎 Download ${index + 1} (${planCode})`,
        `admin_getusercfg_${userId}_${configId}`,
      ),
    ];
  });

  return {
    ok: true,
    text: `👤 **User overview**\n\nID: \`${userId}\`\nBalance: \`${money(user.balance)}\`\nActive item: \`${escapeMarkdown(user.activeService || "None")}\`\n\n🧾 **Latest 5 transactions**\n\n${txText}\n\n📥 **Latest 5 purchases**\n\n${purchaseText}`,
    extra: purchases.length
      ? {
          parse_mode: "Markdown",
          ...Markup.inlineKeyboard(purchaseButtons),
        }
      : { parse_mode: "Markdown" },
  };
};

const buildNotificationsPanel = () => ({
  text: "📣 **Notifications**\n\nChoose an audience:",
  keyboard: Markup.inlineKeyboard([
    [Markup.button.callback("👤 Send to one user", "admin_notify_user_start")],
    [Markup.button.callback("📢 Send to all users", "admin_notify_all_start")],
    [
      Markup.button.callback(
        "🎯 Send to active users",
        "admin_notify_active_start",
      ),
    ],
    [Markup.button.callback("🏠 Home", "admin_dashboard_home")],
  ]),
});

const buildRewardsPanel = async () => {
  const overview = await getRewardOverview();
  const selectedType =
    String(overview.settings?.rewardConfigType || "digitalpass").toLowerCase() ===
    "licensekey"
      ? "licensekey"
      : "digitalpass";
  const selectedTypeLabel = selectedType === "licensekey" ? "License Key" : "Digital Pass";
  const enabled =
    Boolean(overview.settings?.enabled) &&
    Number(overview.settings?.dailyPurchaseLimit || 0) > 0;
  const rewardMessage = String(overview.settings?.rewardMessage || "").trim();
  const rewardMessageSummary = rewardMessage
    ? escapeMarkdown(
        rewardMessage.length > 120
          ? `${rewardMessage.slice(0, 120)}...`
          : rewardMessage,
      )
    : "Not set";

  return {
    text: `🎁 **Daily rewards**\n\nStatus: ${enabled ? "Enabled" : "Disabled"}\nSelected product type: \`${selectedTypeLabel}\`\nDaily purchase threshold: \`${money(overview.settings?.dailyPurchaseLimit || 0)}\`\nAvailable selected items: \`${overview.selectedTypeAvailableCount || 0}\`\nDigital Pass inventory: \`${overview.availableByType?.digitalpass || 0}\`\nLicense Key inventory: \`${overview.availableByType?.licensekey || 0}\`\nTotal reward items: \`${overview.totalCount}\`\nClaims today: \`${overview.todayClaims}\`\n\nReward message:\n${rewardMessageSummary}\n\nChoose the product type used for reward allocation.`,
    keyboard: Markup.inlineKeyboard([
      [
        Markup.button.callback(
          selectedType === "digitalpass" ? "✅ Digital Pass reward" : "🎁 Digital Pass reward",
          "admin_rewards_type_digitalpass",
        ),
        Markup.button.callback(
          selectedType === "licensekey" ? "✅ License Key reward" : "🎁 License Key reward",
          "admin_rewards_type_licensekey",
        ),
      ],
      [Markup.button.callback("📦 Reward inventory", "admin_rewards_inventory")],
      [Markup.button.callback("🧾 Reward history", "admin_rewards_history")],
      [Markup.button.callback("✏️ Edit purchase threshold", "admin_rewards_edit_limit")],
      [
        Markup.button.callback(
          "📝 Edit reward message",
          "admin_rewards_edit_message",
        ),
      ],
      [Markup.button.callback("📥 Add reward item", "admin_rewards_upload")],
      [Markup.button.callback("🔄 Refresh", "admin_dashboard_rewards")],
      [Markup.button.callback("🏠 Home", "admin_dashboard_home")],
    ]),
  };
};

const buildRewardConfigsPanel = async ({ page = 1 } = {}) => {
  const panel = await listRewardConfigs({ page, pageSize: 10 });

  if (!panel.rows.length) {
    return {
      text: "📦 **Reward inventory**\n\n✅ No reward items are available.",
      keyboard: Markup.inlineKeyboard([
        [Markup.button.callback("↩ Back", "admin_dashboard_rewards")],
      ]),
    };
  }

  const lines = panel.rows.map((row, index) => {
    const id = String(row._id || "").slice(-6);
    const planCode = escapeMarkdown(row.planCode || "-");
    const configType =
      String(row.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "License Key"
        : "Digital Pass";
    const claimed = row.isClaimed
      ? `✅ ${escapeMarkdown(row.claimedTo || "-")}`
      : "⏳ Available";
    const status = escapeMarkdown(
      formatDeliveryStatusLabel(row.deliveryStatus),
    );
    const createdAt = row.createdAt
      ? formatDateTimeUTC(row.createdAt)
      : "-";
    return `${skipLabel(index, panel.currentPage, panel.pageSize)}) #${id} | ${configType} | ${planCode} | ${claimed} | ${status} | ${createdAt}`;
  });

  const keyboardRows = [];
  const paginationRow = [];
  if (panel.totalPages > 1 && panel.currentPage > 1) {
    paginationRow.push(
      Markup.button.callback(
        "⬅ Previous",
        `admin_rewards_inventory_page_${panel.currentPage - 1}`,
      ),
    );
  }
  if (panel.totalPages > 1 && panel.currentPage < panel.totalPages) {
    paginationRow.push(
      Markup.button.callback(
        "➡ Next",
        `admin_rewards_inventory_page_${panel.currentPage + 1}`,
      ),
    );
  }
  if (paginationRow.length) {
    keyboardRows.push(paginationRow);
  }

  keyboardRows.push([
    Markup.button.callback(
      "🔄 Refresh",
      `admin_rewards_inventory_page_${panel.currentPage}`,
    ),
  ]);
  keyboardRows.push([
    Markup.button.callback("↩ Back", "admin_dashboard_rewards"),
  ]);

  return {
    text: `📦 **Reward inventory** (page ${panel.currentPage}/${panel.totalPages} | total ${panel.total})\n\n${lines.join("\n")}`,
    keyboard: Markup.inlineKeyboard(keyboardRows),
  };
};

const buildRewardClaimsPanel = async ({ page = 1 } = {}) => {
  const panel = await listRewardClaims({ page, pageSize: 10 });

  if (!panel.rows.length) {
    return {
      text: "🧾 **Reward history**\n\n✅ No reward claims have been recorded.",
      keyboard: Markup.inlineKeyboard([
        [Markup.button.callback("↩ Back", "admin_dashboard_rewards")],
      ]),
    };
  }

  const lines = panel.rows.map((row, index) => {
    const id = String(row._id || "").slice(-6);
    const userId = escapeMarkdown(row.userId || "-");
    const total = money(row.totalPurchaseAmount || 0);
    const dateKey = escapeMarkdown(row.dateKey || "-");
    const planCode = escapeMarkdown(row.rewardConfigId?.planCode || "-");
    const configType =
      String(row.rewardConfigId?.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "License Key"
        : "Digital Pass";
    const deliveryStatus = escapeMarkdown(
      formatDeliveryStatusLabel(row.rewardConfigId?.deliveryStatus),
    );
    const claimedAt = row.claimedAt
      ? formatDateTimeUTC(row.claimedAt)
      : "-";
    return `${skipLabel(index, panel.currentPage, panel.pageSize)}) #${id} | \`${userId}\` | ${configType} | ${planCode} | ${total} | ${dateKey} | ${deliveryStatus} | ${claimedAt}`;
  });

  const failedRewardConfigs = panel.rows
    .map((row) => row.rewardConfigId)
    .filter(
      (rewardConfig) =>
        rewardConfig &&
        String(rewardConfig.deliveryStatus || "").toLowerCase() === "failed" &&
        rewardConfig._id,
    );

  const keyboardRows = [];
  const paginationRow = [];
  if (panel.totalPages > 1 && panel.currentPage > 1) {
    paginationRow.push(
      Markup.button.callback(
        "⬅ Previous",
        `admin_rewards_history_page_${panel.currentPage - 1}`,
      ),
    );
  }
  if (panel.totalPages > 1 && panel.currentPage < panel.totalPages) {
    paginationRow.push(
      Markup.button.callback(
        "➡ Next",
        `admin_rewards_history_page_${panel.currentPage + 1}`,
      ),
    );
  }
  if (paginationRow.length) {
    keyboardRows.push(paginationRow);
  }

  if (failedRewardConfigs.length) {
    const maxButtons = Math.min(5, failedRewardConfigs.length);
    for (let index = 0; index < maxButtons; index += 1) {
      const row = failedRewardConfigs[index];
      const rewardConfigId = String(row._id);
      const shortId = rewardConfigId.slice(-6);
      keyboardRows.push([
        Markup.button.callback(
          `🔁 Retry delivery ${shortId}`,
          `admin_rewards_resend_${rewardConfigId}_${panel.currentPage}`,
        ),
      ]);
    }
  }

  keyboardRows.push([
    Markup.button.callback(
      "🔄 Refresh",
      `admin_rewards_history_page_${panel.currentPage}`,
    ),
  ]);
  keyboardRows.push([
    Markup.button.callback("↩ Back", "admin_dashboard_rewards"),
  ]);

  return {
    text: `🧾 **Reward history** (page ${panel.currentPage}/${panel.totalPages} | total ${panel.total})\n\n${lines.join("\n")}`,
    keyboard: Markup.inlineKeyboard(keyboardRows),
  };
};

function skipLabel(index, currentPage, pageSize) {
  return (currentPage - 1) * pageSize + index + 1;
}

const validateNotificationMessage = (message) => {
  const validation = validateNotificationMessageShared(message);
  if (validation.ok) {
    return { ok: true, message: validation.message };
  }

  if (validation.code === "TOO_SHORT") {
    return {
      ok: false,
      error: "❌ Message is too short.",
    };
  }

  return {
    ok: false,
    error: `❌ Message is too long (${validation.length}). Maximum length is ${validation.maxLength} characters.`,
  };
};

const sendBroadcastMessages = async ({
  ctx,
  userIds,
  message,
  audienceLabel,
}) => {
  const stats = await sendBroadcastMessagesShared({
    telegram: ctx.telegram,
    userIds,
    message,
    onStart: async ({ targetCount }) =>
      ctx.reply(
        `📣 Sending a notification to ${targetCount} ${audienceLabel}...`,
      ),
  });

  if (!stats.targetCount) {
    await ctx.reply("❌ No users were found for this notification.");
    return;
  }

  await ctx.reply(
    `✅ Notification complete.\nTarget: ${stats.targetCount}\nSent: ${stats.sent}\nFailed: ${stats.failed}\nBlocked or inactive: ${stats.blocked}\nRate-limited: ${stats.rateLimitedFailures}\nSucceeded after retry: ${stats.retriedSuccesses}\nProfile: ${stats.profile.perMessageDelayMs} ms delay, ${stats.profile.maxRetries} retries`,
  );
};

const inferConfigFileType = (fulfillmentPayload) => {
  return String(fulfillmentPayload || "").trim() ? "text" : "empty";
};

const compactConfigInfo = (fulfillmentPayload) => {
  const compact = String(fulfillmentPayload || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) return "-";
  return compact.length > 80 ? `${compact.slice(0, 80)}...` : compact;
};

const buildAdminAddConfigGuideText = async () => {
  const digitalpassPlanCodes = await getAllPlanCodes({ planType: "digitalpass" });
  const licensekeyPlanCodes = await getAllPlanCodes({ planType: "licensekey" });
  const sampleDigitalPassPlanCode = digitalpassPlanCodes[0] || "<plan_code>";
  const sampleLicenseKeyPlanCode = licensekeyPlanCodes[0] || "<plan_code>";

  const digitalpassPlanCodesText = digitalpassPlanCodes.length
    ? digitalpassPlanCodes.map((code) => `• \`${code}\``).join("\n")
    : "• \`(not configured)\`";
  const licensekeyPlanCodesText = licensekeyPlanCodes.length
    ? licensekeyPlanCodes.map((code) => `• \`${code}\``).join("\n")
    : "• \`(not configured)\`";

  return `➕ **Add inventory items**\n\nAvailable Digital Pass plans:\n${digitalpassPlanCodesText}\n\nAvailable License Key plans:\n${licensekeyPlanCodesText}\n\nDigital Pass (file):\n1) Attach a plain-text file.\n2) Add one \`<key_1>/<key_2>\` pair per caption line.\n3) Each line creates one inventory item:\n\`/addconfig ${sampleDigitalPassPlanCode} <key_1>/<key_2>\`\n\nLicense Key (text):\n• One item: \`/addlicensekey ${sampleLicenseKeyPlanCode} <fulfillment_payload>\`\n• Batch: \`/addlicensekeybatch ${sampleLicenseKeyPlanCode}\` followed by one payload per line.`;
};

const buildRewardDeliveryCaption = ({ rewardConfig }) => {
  const lines = [
    "🎁 Daily reward item",
    `Plan: ${rewardConfig.planCode || "N/A"}`,
  ];

  const hasCredentials =
    Boolean(rewardConfig.key1) && Boolean(rewardConfig.key2);

  if (hasCredentials) {
    lines.push(
      "",
      "Fulfillment keys:",
      `Key 1: ${rewardConfig.key1}`,
      `Key 2: ${rewardConfig.key2}`,
    );
  }

  return lines.join("\n");
};

const resendRewardConfigToUser = async ({ ctx, rewardConfig }) => {
  const userId = Number(rewardConfig.claimedTo);
  if (!Number.isFinite(userId)) {
    return {
      ok: false,
      error: "Invalid reward recipient user ID.",
    };
  }

  const configType =
    String(rewardConfig.configType || "digitalpass").toLowerCase() === "licensekey"
      ? "licensekey"
      : "digitalpass";

  try {
    if (configType === "licensekey") {
      await ctx.telegram.sendMessage(
        userId,
        `🚀 License Key reward item (${rewardConfig.planCode || "N/A"})\n\n${String(rewardConfig.fulfillmentPayload || "").trim()}`,
      );
    } else {
      const filename = `${rewardConfig.planCode || "reward"}-${Date.now()}-reward.txt`;
      await ctx.telegram.sendDocument(
        userId,
        {
          source: Buffer.from(String(rewardConfig.fulfillmentPayload || ""), "utf8"),
          filename,
        },
        {
          caption: buildRewardDeliveryCaption({ rewardConfig }),
        },
      );
    }

    await markRewardConfigDelivered({
      configId: rewardConfig._id,
      attempts: 1,
    });
    return { ok: true };
  } catch (error) {
    await markRewardConfigDeliveryFailed({
      configId: rewardConfig._id,
      attempts: 1,
      errorMessage: error?.description || error?.message || error,
    });

    return {
      ok: false,
      error: String(
        error?.description || error?.message || "Reward delivery failed.",
      ),
    };
  }
};

const formatSupportStatusLabel = (status) => {
  const value = String(status || "").toLowerCase();
  if (value === "waiting_admin") return "⏳ Waiting for an admin";
  if (value === "waiting_user") return "⌛ Waiting for the user";
  if (value === "open") return "🆕 Open";
  if (value === "closed") return "✅ Closed";
  return value || "-";
};

const formatTopupRequestStatusLabel = (status) => {
  const value = String(status || "").toLowerCase();
  if (value === "submitted") return "Pending review";
  if (value === "approved") return "Approved";
  if (value === "rejected") return "Rejected";
  return value || "Unknown";
};

const formatDeliveryStatusLabel = (status) => {
  const value = String(status || "").toLowerCase();
  if (value === "delivered") return "Delivered";
  if (value === "failed") return "Failed";
  if (value === "pending") return "Pending";
  return "Unknown";
};

const buildPendingTopupsPanel = async ({ page = 1 } = {}) => {
  const total = await db.TopupRequest.countDocuments({ status: "submitted" });
  const totalPages = Math.max(1, Math.ceil(total / USERS_PENDING_PAGE_SIZE));
  const currentPage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const skip = (currentPage - 1) * USERS_PENDING_PAGE_SIZE;

  const rows = await listSubmittedTopupRequests(USERS_PENDING_PAGE_SIZE, skip);
  if (!rows.length) {
    return {
      text: "⏳ **Pending top-ups**\n\n✅ No pending requests.",
      keyboard: kb.adminUsersMenu(),
    };
  }

  const lines = rows.map((row, index) => {
    const requestId = String(row._id || "");
    const shortRequestId = requestId ? requestId.slice(-6) : "-";
    const statusLabel = formatTopupRequestStatusLabel(row.status);

    return `${skip + index + 1}) #${shortRequestId} | \`${row.userId}\` | \`${money(row.amount)}\` | ${statusLabel} | ${formatDateTimeUTC(row.createdAt)}`;
  });

  const keyboardRows = rows.map((row) => {
    const requestId = String(row._id || "");
    const shortRequestId = requestId ? requestId.slice(-6) : "-";
    return [
      Markup.button.callback(
        `✅ Approve ${shortRequestId}`,
        `admin_pending_approve_${requestId}_${currentPage}`,
      ),
      Markup.button.callback(
        `❌ Reject ${shortRequestId}`,
        `admin_pending_reject_${requestId}_${currentPage}`,
      ),
    ];
  });

  const paginationRow = [];
  if (totalPages > 1 && currentPage > 1) {
    paginationRow.push(
      Markup.button.callback(
        "⬅ Previous",
        `admin_dashboard_users_pending_page_${currentPage - 1}`,
      ),
    );
  }
  if (totalPages > 1 && currentPage < totalPages) {
    paginationRow.push(
      Markup.button.callback(
        "➡ Next",
        `admin_dashboard_users_pending_page_${currentPage + 1}`,
      ),
    );
  }
  if (paginationRow.length) {
    keyboardRows.push(paginationRow);
  }

  keyboardRows.push([
    Markup.button.callback(
      "🔄 Refresh",
      `admin_dashboard_users_pending_page_${currentPage}`,
    ),
    Markup.button.callback("👤 Users", "admin_dashboard_users"),
  ]);

  return {
    text: `⏳ **Pending top-ups** (page ${currentPage}/${totalPages} | total ${total})\n\n${lines.join("\n")}`,
    keyboard: Markup.inlineKeyboard(keyboardRows),
  };
};

const buildBannedUsersPanel = async ({ page = 1 } = {}) => {
  const total = await db.BannedUser.countDocuments({});
  const totalPages = Math.max(1, Math.ceil(total / USERS_BANNED_PAGE_SIZE));
  const currentPage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const skip = (currentPage - 1) * USERS_BANNED_PAGE_SIZE;

  const rows = await db.BannedUser.find({})
    .sort({ updatedAt: -1 })
    .skip(skip)
    .limit(USERS_BANNED_PAGE_SIZE)
    .lean();

  if (!rows.length) {
    return {
      text: "🚫 **Banned users**\n\n✅ No users are banned.",
      keyboard: kb.adminUsersMenu(),
    };
  }

  const lines = rows.map((row, index) => {
    const reason = escapeMarkdown(row.reason || "No reason provided");
    return `${skip + index + 1}) \`${row.userId}\` | ${reason} | ${formatDateTimeUTC(row.createdAt)}`;
  });

  const keyboardRows = [];
  const paginationRow = [];
  if (totalPages > 1 && currentPage > 1) {
    paginationRow.push(
      Markup.button.callback(
        "⬅ Previous",
        `admin_dashboard_users_banned_page_${currentPage - 1}`,
      ),
    );
  }
  if (totalPages > 1 && currentPage < totalPages) {
    paginationRow.push(
      Markup.button.callback(
        "➡ Next",
        `admin_dashboard_users_banned_page_${currentPage + 1}`,
      ),
    );
  }
  if (paginationRow.length) {
    keyboardRows.push(paginationRow);
  }

  keyboardRows.push([
    Markup.button.callback(
      "🔄 Refresh",
      `admin_dashboard_users_banned_page_${currentPage}`,
    ),
    Markup.button.callback("👤 Users", "admin_dashboard_users"),
  ]);

  return {
    text: `🚫 **Banned users** (page ${currentPage}/${totalPages} | total ${total})\n\n${lines.join("\n")}`,
    keyboard: Markup.inlineKeyboard(keyboardRows),
  };
};

const buildSupportTicketsPanel = async ({ limit = 10 } = {}) => {
  const tickets = await listActiveTickets(limit);

  if (!tickets.length) {
    return {
      text: "📨 **Support tickets**\n\n✅ No active tickets.",
      keyboard: kb.adminDashboardMenu(),
    };
  }

  const lines = tickets.map((ticket, index) => {
    const ticketId = ticket._id.toString();
    const shortId = ticketId.slice(-6);
    const statusLabel = formatSupportStatusLabel(ticket.status);
    const lastAt = formatDateTimeUTC(ticket.lastMessageAt);

    return `${index + 1}) #${shortId} | User: ${ticket.userId} | ${statusLabel} | Latest: ${lastAt}`;
  });

  const keyboardRows = [];
  for (const ticket of tickets) {
    const ticketId = ticket._id.toString();
    const shortId = ticketId.slice(-6);

    keyboardRows.push([
      Markup.button.callback(
        `👁 Details ${shortId}`,
        `support_view_${ticketId}`,
      ),
      Markup.button.callback(
        `✅ Close ${shortId}`,
        `admin_support_close_${ticketId}`,
      ),
    ]);
  }

  keyboardRows.push([
    Markup.button.callback("🔄 Refresh", "admin_dashboard_support"),
    Markup.button.callback("🏠 Home", "admin_dashboard_home"),
  ]);

  return {
    text: `📨 **Active support tickets**\n\n${lines.join("\n")}\n\nReply to a ticket message in the admin group to respond.`,
    keyboard: Markup.inlineKeyboard(keyboardRows),
  };
};

const buildConfigManagementPanel = async (
  lang = "fa",
  { page = 1, pageSize = 10 } = {},
) => {
  const totalUnsold = await db.Config.countDocuments({ isSold: false });
  const totalPages = Math.max(1, Math.ceil(totalUnsold / pageSize));
  const currentPage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const skip = (currentPage - 1) * pageSize;

  const rows = await db.Config.find({ isSold: false })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(pageSize)
    .lean();

  if (!rows.length) {
    return {
      text: "📦 **Inventory**\n\n✅ No items are currently available.",
      keyboard: Markup.inlineKeyboard([
        [
          Markup.button.callback(
            "➕ Add inventory item",
            "admin_dashboard_addconfig",
          ),
        ],
        [Markup.button.callback("🔄 Refresh", "admin_dashboard_inventory")],
        [Markup.button.callback("🏠 Home", "admin_dashboard_home")],
      ]),
    };
  }

  const lines = rows.map((row, index) => {
    const id = String(row._id);
    const fileType = inferConfigFileType(row.fulfillmentPayload);
    const info = escapeMarkdown(compactConfigInfo(row.fulfillmentPayload));
    const username = escapeMarkdown(row.key1 || "-");
    const createdAt = formatDateTimeUTC(row.createdAt);

    return [
      `${skip + index + 1}) ID: \`${id}\``,
      `Plan: \`${escapeMarkdown(row.planCode)}\` | Key 1: \`${username}\` | Payload: \`${fileType}\``,
      `Item summary: ${info}`,
      `Created: ${createdAt}`,
    ].join("\n");
  });

  const deleteRows = rows.map((row, index) => [
    Markup.button.callback(
      `🗑 Delete ${skip + index + 1} (${String(row._id).slice(-6)})`,
      `admin_delete_config_${row._id}_${currentPage}`,
    ),
  ]);

  const paginationRow = [];
  if (totalPages > 1 && currentPage > 1) {
    paginationRow.push(
      Markup.button.callback(
        "⬅ Previous",
        `admin_dashboard_inventory_page_${currentPage - 1}`,
      ),
    );
  }
  if (totalPages > 1 && currentPage < totalPages) {
    paginationRow.push(
      Markup.button.callback(
        "➡ Next",
        `admin_dashboard_inventory_page_${currentPage + 1}`,
      ),
    );
  }

  const keyboardRows = [...deleteRows];
  if (paginationRow.length) {
    keyboardRows.push(paginationRow);
  }
  keyboardRows.push([
    Markup.button.callback("➕ Add inventory item", "admin_dashboard_addconfig"),
  ]);
  keyboardRows.push([
    Markup.button.callback(
      "🔄 Refresh",
      `admin_dashboard_inventory_page_${currentPage}`,
    ),
  ]);
  keyboardRows.push([
    Markup.button.callback("🏠 Home", "admin_dashboard_home"),
  ]);

  return {
    text: `📦 **Inventory** (page ${currentPage}/${totalPages} | total ${totalUnsold})\n\n${lines.join("\n\n")}`,
    keyboard: Markup.inlineKeyboard(keyboardRows),
  };
};

module.exports = (bot) => {
  bot.hears(
    ["🛠 Admin Dashboard", "🏠 Home"],
    async (ctx) => {
      if (!isAdminChat(ctx)) return;
      const lang = getLang(ctx);
      await renderAdminPanel(
        ctx,
        await buildStatsText(lang),
        kb.adminDashboardMenu(),
      );
    },
  );

  bot.hears("📦 Inventory", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = getLang(ctx);
    const panel = await buildConfigManagementPanel(lang);
    await renderAdminPanel(ctx, panel.text, panel.keyboard);
  });

  bot.hears("➕ Add inventory item", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = getLang(ctx);
    const text = await buildAdminAddConfigGuideText();

    await renderAdminPanel(ctx, text, kb.adminDashboardMenu());
  });

  bot.hears("👤 Users", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = getLang(ctx);
    const text =
      "👤 **Users**\n\nSearch users, review pending top-ups, view banned users, and manage accounts.";
    await renderAdminPanel(ctx, text, kb.adminUsersMenu());
  });

  bot.hears("📨 Support tickets", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const panel = await buildSupportTicketsPanel({ limit: 10 });
    await renderAdminPanel(ctx, panel.text, panel.keyboard);
  });

  bot.hears("🔧 Settings", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = getLang(ctx);
    const text =
      "🔧 **Settings**\n\nManage plans, payment configuration, daily rewards, and wallet balances.";
    await renderAdminPanel(ctx, text, kb.adminConfigMenu());
  });

  bot.hears("📣 Notifications", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = getLang(ctx);
    const panel = buildNotificationsPanel();
    await renderAdminPanel(ctx, panel.text, panel.keyboard);
  });

  bot.command(["dashboard", "admin"], async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = getLang(ctx);
    await renderAdminPanel(
      ctx,
      await buildStatsText(lang),
      kb.adminDashboardMenu(),
    );
  });

  bot.action("admin_dashboard_home", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    await safeEditMessage(
      ctx,
      await buildStatsText(lang),
      kb.adminDashboardMenu(),
    );
  });

  bot.action("admin_dashboard_inventory", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    const panel = await buildConfigManagementPanel(lang, { page: 1 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_dashboard_inventory_page_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    const page = Number(ctx.match[1] || 1);
    await ctx.answerCbQuery();
    const panel = await buildConfigManagementPanel(lang, { page });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_dashboard_addconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    const text = await buildAdminAddConfigGuideText();

    await safeEditMessage(ctx, text, kb.adminDashboardMenu());
  });

  bot.action("admin_dashboard_users", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    await safeEditMessage(
      ctx,
      "👤 **Users**\n\nSearch users, review pending top-ups, view banned users, and manage accounts.",
      kb.adminUsersMenu(),
    );
  });

  bot.action("admin_dashboard_users_lookup", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const chatId = ctx.chat.id;
    const lookupSessionKey = getNotifySessionKey(ctx);
    chargeSessionMap.delete(chatId);
    setBalanceSessionMap.delete(chatId);
    notifySessionMap.delete(lookupSessionKey);
    userLookupSessionMap.set(lookupSessionKey, { step: "user_id" });

    await ctx.reply(
      "🔎 **User lookup**\n\nSend a numeric user ID to view the full account details.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("❌ Cancel", "admin_users_lookup_cancel")],
        ]),
      },
    );
  });

  bot.action("admin_users_lookup_cancel", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lookupSessionKey = getNotifySessionKey(ctx);
    userLookupSessionMap.delete(lookupSessionKey);
    await ctx.answerCbQuery("Cancelled");
    await ctx.deleteMessage();
  });

  bot.action("admin_dashboard_users_pending", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const panel = await buildPendingTopupsPanel({ page: 1 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_dashboard_users_pending_page_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const page = Number(ctx.match[1] || 1);
    const panel = await buildPendingTopupsPanel({ page });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_pending_approve_([a-f\d]{24})_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const requestId = ctx.match[1];
    const currentPage = Number(ctx.match[2] || 1);
    const reviewedBy = ctx.from?.id?.toString();

    const result = await approveTopupRequest({ requestId, reviewedBy });
    if (!result.ok) {
      if (result.code === WALLET_ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED) {
        await ctx.answerCbQuery("Already processed.", { show_alert: true });
      } else {
        if (result.error) {
          console.error("admin_pending_approve error:", result.error);
        }
        await ctx.answerCbQuery("Could not approve the top-up.", {
          show_alert: true,
        });
      }

      const panel = await buildPendingTopupsPanel({ page: currentPage });
      await safeEditMessage(ctx, panel.text, panel.keyboard);
      return;
    }

    await ctx.answerCbQuery("Approved");

    const amountText = formatMoney(result.request.amount || 0);
    await ctx.telegram
      .sendMessage(
        result.request.userId,
        `🎉 **Your wallet has been topped up!**\n💰 Amount: ${amountText}\n💳 New balance: ${money(result.user.balance)}`,
        { parse_mode: "Markdown" },
      )
      .catch((err) => {
        console.error("admin_pending_approve notify error:", err);
      });

    const panel = await buildPendingTopupsPanel({ page: currentPage });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_pending_reject_([a-f\d]{24})_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const requestId = ctx.match[1];
    const currentPage = Number(ctx.match[2] || 1);
    const reviewedBy = ctx.from?.id?.toString();

    const result = await rejectTopupRequest({ requestId, reviewedBy });
    if (!result.ok) {
      if (result.code === WALLET_ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED) {
        await ctx.answerCbQuery("Already processed.", { show_alert: true });
      } else {
        if (result.error) {
          console.error("admin_pending_reject error:", result.error);
        }
        await ctx.answerCbQuery("Could not reject the request.", {
          show_alert: true,
        });
      }

      const panel = await buildPendingTopupsPanel({ page: currentPage });
      await safeEditMessage(ctx, panel.text, panel.keyboard);
      return;
    }

    await ctx.answerCbQuery("Rejected");

    await ctx.telegram
      .sendMessage(
        result.request.userId,
        "❌ Your receipt was rejected by an admin. Please contact support.",
      )
      .catch((err) => {
        console.error("admin_pending_reject notify error:", err);
      });

    const panel = await buildPendingTopupsPanel({ page: currentPage });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_dashboard_users_banned", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const panel = await buildBannedUsersPanel({ page: 1 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_dashboard_users_banned_page_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const page = Number(ctx.match[1] || 1);
    const panel = await buildBannedUsersPanel({ page });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_dashboard_ban", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    await safeEditMessage(
      ctx,
      "🚫 **Moderation tools**\n\n\`/ban <user_id>\`\n\`/unban <user_id>\`\n\`/banned\`",
      kb.adminUsersMenu(),
    );
  });

  bot.action("admin_dashboard_support", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const panel = await buildSupportTicketsPanel({ limit: 10 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_support_close_([a-f0-9]{24})$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const ticketId = ctx.match[1];
    const ticket = await closeTicket(ticketId, ctx.from.id.toString());
    if (!ticket) {
      await ctx.answerCbQuery("Ticket not found", { show_alert: true });
      const panel = await buildSupportTicketsPanel({ limit: 10 });
      await safeEditMessage(ctx, panel.text, panel.keyboard);
      return;
    }

    await ctx.answerCbQuery("Ticket closed");

    const userId = Number(ticket.userId);
    if (Number.isFinite(userId)) {
      await ctx.telegram
        .sendMessage(
          userId,
          "✅ Your support ticket is closed. Send another message if you still need help.",
          kb.backToCustomerMenu(),
        )
        .catch((err) => {
          console.error("admin_support_close notify error:", err);
        });
    }

    const panel = await buildSupportTicketsPanel({ limit: 10 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_dashboard_config_menu", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    await safeEditMessage(
      ctx,
      "🔧 **Settings**\n\nManage plans, payment configuration, daily rewards, and wallet balances.",
      kb.adminConfigMenu(),
    );
  });

  bot.action("admin_dashboard_rewards", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const panel = await buildRewardsPanel();
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_rewards_inventory", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const panel = await buildRewardConfigsPanel({ page: 1 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_rewards_inventory_page_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const page = Number(ctx.match[1] || 1);
    const panel = await buildRewardConfigsPanel({ page });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_rewards_history", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const panel = await buildRewardClaimsPanel({ page: 1 });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_rewards_history_page_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();
    const page = Number(ctx.match[1] || 1);
    const panel = await buildRewardClaimsPanel({ page });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action(/^admin_rewards_resend_([a-f0-9]{24})_(\d+)$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const rewardConfigId = String(ctx.match[1] || "");
    const page = Number(ctx.match[2] || 1);

    const rewardConfig = await getRewardConfigById(rewardConfigId);
    if (!rewardConfig) {
      await ctx.answerCbQuery("Reward item not found.", { show_alert: true });
      const panel = await buildRewardClaimsPanel({ page });
      await safeEditMessage(ctx, panel.text, panel.keyboard);
      return;
    }

    if (!rewardConfig.isClaimed) {
      await ctx.answerCbQuery("This reward has not been claimed yet.", {
        show_alert: true,
      });
      const panel = await buildRewardClaimsPanel({ page });
      await safeEditMessage(ctx, panel.text, panel.keyboard);
      return;
    }

    await ctx.answerCbQuery("Resending...");

    const resendResult = await resendRewardConfigToUser({
      ctx,
      rewardConfig,
    });

    if (resendResult.ok) {
      await ctx.reply(
        `✅ Reward resent to user ${rewardConfig.claimedTo}.`,
      );
    } else {
      await ctx.reply(`❌ Reward resend failed.\n${resendResult.error}`);
    }

    const panel = await buildRewardClaimsPanel({ page });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_rewards_edit_limit", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const chatId = ctx.chat.id;
    const notifySessionKey = getNotifySessionKey(ctx);
    chargeSessionMap.delete(chatId);
    setBalanceSessionMap.delete(chatId);
    notifySessionMap.delete(notifySessionKey);
    userLookupSessionMap.delete(notifySessionKey);
    rewardSettingsSessionMap.set(chatId, { step: "limit" });

    await ctx.reply(
      "🎁 **[1/2] Set the daily purchase threshold**\n\nSend a number. Set it to 0 to disable daily rewards.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("❌ Cancel", "admin_rewards_cancel")],
        ]),
      },
    );
  });

  bot.action("admin_rewards_edit_message", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const chatId = ctx.chat.id;
    const notifySessionKey = getNotifySessionKey(ctx);
    chargeSessionMap.delete(chatId);
    setBalanceSessionMap.delete(chatId);
    notifySessionMap.delete(notifySessionKey);
    userLookupSessionMap.delete(notifySessionKey);
    rewardSettingsSessionMap.set(chatId, { step: "message" });

    await ctx.reply(
      "📝 **[1/1] Set the reward message**\n\nThis message is shown to users who reach the daily purchase threshold.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("❌ Cancel", "admin_rewards_cancel")],
        ]),
      },
    );
  });

  bot.action("admin_rewards_upload", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const overview = await getRewardOverview();
    const selectedType =
      String(overview.settings?.rewardConfigType || "digitalpass").toLowerCase() ===
      "licensekey"
        ? "licensekey"
        : "digitalpass";
    const uploadHelp =
      selectedType === "licensekey"
        ? "Selected type: License Key\n\nSend the payload with:\n\`/rewardlicensekeyconfig <plan_code> <fulfillment_payload>\`"
        : "Selected type: Digital Pass\n\nAttach a plain-text file and use this caption:\n\`/rewardconfig <plan_code> <key_1>/<key_2>\`";

    await ctx.reply(`📥 **Add reward item**\n\n${uploadHelp}`, {
      parse_mode: "Markdown",
      ...Markup.inlineKeyboard([
        [Markup.button.callback("🏠 Back", "admin_dashboard_rewards")],
      ]),
    });
  });

  bot.action("admin_rewards_type_digitalpass", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const result = await updateRewardSettings({ rewardConfigType: "digitalpass" });
    if (!result.ok) {
      await ctx.answerCbQuery("Could not save the reward type.", { show_alert: true });
      return;
    }

    await ctx.answerCbQuery("Reward type set to Digital Pass.");
    const panel = await buildRewardsPanel();
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_rewards_type_licensekey", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const result = await updateRewardSettings({ rewardConfigType: "licensekey" });
    if (!result.ok) {
      await ctx.answerCbQuery("Could not save the reward type.", { show_alert: true });
      return;
    }

    await ctx.answerCbQuery("Reward type set to License Key.");
    const panel = await buildRewardsPanel();
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_rewards_cancel", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const chatId = ctx.chat.id;
    rewardSettingsSessionMap.delete(chatId);
    await ctx.answerCbQuery("Cancelled");
    await ctx.deleteMessage();
  });

  bot.action("admin_dashboard_notifications", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();
    const panel = buildNotificationsPanel();
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.action("admin_notify_user_start", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const notifySessionKey = getNotifySessionKey(ctx);
    notifySessionMap.set(notifySessionKey, { mode: "user", step: "user_id" });

    await ctx.reply(
      "👤 **Send to one user**\n\n[1/2] Send the numeric user ID.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
        ]),
      },
    );
  });

  bot.action("admin_notify_all_start", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const notifySessionKey = getNotifySessionKey(ctx);
    notifySessionMap.set(notifySessionKey, { mode: "all", step: "message" });

    await ctx.reply(
      "📢 **Send to all users**\n\n[1/1] Send the message text.\n\nYou will be asked to confirm before sending.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
        ]),
      },
    );
  });

  bot.action("admin_notify_active_start", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const notifySessionKey = getNotifySessionKey(ctx);
    notifySessionMap.set(notifySessionKey, { mode: "active", step: "days" });

    await ctx.reply(
      "🎯 **Send to active users**\n\n[1/2] Enter the number of days (1–365).",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
        ]),
      },
    );
  });

  bot.action("admin_notify_confirm_all", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const notifySessionKey = getNotifySessionKey(ctx);
    const session = notifySessionMap.get(notifySessionKey);
    if (!session || session.mode !== "all" || !session.message) {
      return ctx.reply(
        "❌ Broadcast session not found. Start again from the admin panel.",
      );
    }

    notifySessionMap.delete(notifySessionKey);

    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    } catch (error) {
      const msg = String(error?.description || error?.message || "");
      if (!msg.includes("message is not modified")) {
        console.error("admin_notify_confirm_all clear keyboard error:", error);
      }
    }

    const userIds = await db.User.distinct("userId", {
      userId: { $exists: true, $ne: null },
    });

    await sendBroadcastMessages({
      ctx,
      userIds,
      message: session.message,
      audienceLabel: "All",
    });
  });

  bot.action("admin_notify_confirm_active", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    await ctx.answerCbQuery();

    const notifySessionKey = getNotifySessionKey(ctx);
    const session = notifySessionMap.get(notifySessionKey);
    if (
      !session ||
      session.mode !== "active" ||
      !session.message ||
      !session.days
    ) {
      return ctx.reply(
        "❌ Active-user notification session not found. Start again from the admin panel.",
      );
    }

    notifySessionMap.delete(notifySessionKey);

    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    } catch (error) {
      const msg = String(error?.description || error?.message || "");
      if (!msg.includes("message is not modified")) {
        console.error(
          "admin_notify_confirm_active clear keyboard error:",
          error,
        );
      }
    }

    const since = new Date(Date.now() - session.days * 24 * 60 * 60 * 1000);
    const userIds = await db.Transaction.distinct("userId", {
      userId: { $exists: true, $ne: null },
      date: { $gte: since },
    });

    await sendBroadcastMessages({
      ctx,
      userIds,
      message: session.message,
      audienceLabel: `Active (${session.days} days)`,
    });
  });

  bot.action("admin_notify_cancel", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const notifySessionKey = getNotifySessionKey(ctx);
    notifySessionMap.delete(notifySessionKey);
    await ctx.answerCbQuery("Cancelled");
    await ctx.deleteMessage();
  });

  bot.action("admin_dashboard_packages", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();

    const text =
      "📦 **Plan management**\n\nDigital Pass commands:\n`/plans`\n`/setplanprice <plan-code> <price>`\n`/addplan <plan-code> <title> | <price>`\n`/removeplan <plan-code>`\n\nLicense Key commands:\n`/licensekeyplans`\n`/setlicensekeyplanprice <plan-code> <price>`\n`/addlicensekeyplan <plan-code> <title> | <price>`\n`/removelicensekeyplan <plan-code>`\n`/addlicensekey <plan-code> <fulfillment_payload>`\n`/addlicensekeybatch <plan-code>` (one item per line)\n\nReward commands:\n`/rewardconfig <plan-code> <fulfillment_payload>` (attach a text file)\n`/rewardlicensekeyconfig <plan-code> <fulfillment_payload>`";
    await safeEditMessage(ctx, text, kb.adminConfigMenu());
  });

  bot.action("admin_dashboard_payment", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();

    let text;
    try {
      const payment = await buildPaymentInfo();
      text = `💳 **Payment settings**\n\nAccount reference: \`${payment.accountRef}\`\nRecipient: \`${payment.recipientLabel}\`\n\nUse /setpayment <account_ref> and /setpaymentname <recipient_label> to configure these values.`;
    } catch (error) {
      if (error.code !== "PAYMENT_CONFIGURATION_MISSING") throw error;
      text = "💳 **Payment settings**\n\nPayments are not configured.\n\nUse /setpayment <account_ref> and /setpaymentname <recipient_label> or set PAYMENT_ACCOUNT_REF and PAYMENT_RECIPIENT_LABEL.";
    }

    await safeEditMessage(ctx, text, kb.adminConfigMenu());
  });

  bot.action("admin_dashboard_charge", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();

    const chatId = ctx.chat.id;
    chargeSessionMap.set(chatId, { step: "user_id" });

    await ctx.reply(
      "💰 **[1/2] Enter a user ID**\n\nSend the recipient's Telegram user ID.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [
            Markup.button.callback(
              "❌ Cancel",
              "admin_dashboard_cancel_charge",
            ),
          ],
        ]),
      },
    );
  });

  bot.action("admin_dashboard_set_balance", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    await ctx.answerCbQuery();

    const chatId = ctx.chat.id;
    setBalanceSessionMap.set(chatId, { step: "user_id" });

    await ctx.reply(
      "✏️ **[1/2] Enter a user ID**\n\nSend the recipient's Telegram user ID.",
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [
            Markup.button.callback(
              "❌ Cancel",
              "admin_dashboard_cancel_charge",
            ),
          ],
        ]),
      },
    );
  });

  bot.action("admin_dashboard_cancel_charge", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    const chatId = ctx.chat.id;
    const notifySessionKey = getNotifySessionKey(ctx);
    chargeSessionMap.delete(chatId);
    setBalanceSessionMap.delete(chatId);
    rewardSettingsSessionMap.delete(chatId);
    notifySessionMap.delete(notifySessionKey);
    userLookupSessionMap.delete(notifySessionKey);
    await ctx.answerCbQuery("Cancelled");
    await ctx.deleteMessage();
  });

  bot.action(/^admin_delete_config_([a-f\d]{24})(?:_(\d+))?$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    const configId = ctx.match[1];
    const currentPage = Number(ctx.match[2] || 1);

    const configRow = await db.Config.findById(configId).lean();
    if (!configRow) {
      return ctx.answerCbQuery("Item not found", {
        show_alert: true,
      });
    }

    if (configRow.isSold) {
      return ctx.answerCbQuery("Sold items cannot be deleted", {
        show_alert: true,
      });
    }

    await ctx.answerCbQuery("Confirmation required");
    await safeEditMessage(
      ctx,
      `⚠️ **Confirm inventory deletion**\n\nID: \`${configId}\`\nPlan: \`${escapeMarkdown(configRow.planCode)}\`\n\nThis action cannot be undone.`,
      Markup.inlineKeyboard([
        [
          Markup.button.callback(
            "✅ Confirm deletion",
            `admin_delete_config_confirm_${configId}_${currentPage}`,
          ),
          Markup.button.callback(
            "❌ Cancel",
            `admin_delete_config_cancel_${currentPage}`,
          ),
        ],
      ]),
    );
  });

  bot.action(
    /^admin_delete_config_confirm_([a-f\d]{24})(?:_(\d+))?$/i,
    async (ctx) => {
      if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
      const lang = getLang(ctx);
      const configId = ctx.match[1];
      const currentPage = Number(ctx.match[2] || 1);

      const configRow = await db.Config.findById(configId).lean();
      if (!configRow) {
        return ctx.answerCbQuery("Item not found", {
          show_alert: true,
        });
      }

      if (configRow.isSold) {
        return ctx.answerCbQuery("Sold items cannot be deleted", {
          show_alert: true,
        });
      }

      await db.Config.deleteOne({ _id: configId, isSold: false });
      await ctx.answerCbQuery("Item deleted");

      const panel = await buildConfigManagementPanel(lang, {
        page: currentPage,
      });
      await safeEditMessage(ctx, panel.text, panel.keyboard);
    },
  );

  bot.action(/^admin_delete_config_cancel(?:_(\d+))?$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = getLang(ctx);
    const currentPage = Number(ctx.match[1] || 1);
    await ctx.answerCbQuery("Cancelled");
    const panel = await buildConfigManagementPanel(lang, { page: currentPage });
    await safeEditMessage(ctx, panel.text, panel.keyboard);
  });

  bot.on("message", async (ctx, next) => {
    if (!isAdminChat(ctx)) return next();

    const chatId = ctx.chat.id;
    const notifySessionKey = getNotifySessionKey(ctx);
    const rewardSession = rewardSettingsSessionMap.get(chatId);
    const chargeSession = chargeSessionMap.get(chatId);
    const setBalanceSession = setBalanceSessionMap.get(chatId);
    const notifySession = notifySessionMap.get(notifySessionKey);
    const lookupSession = userLookupSessionMap.get(notifySessionKey);
    const session =
      rewardSession ||
      chargeSession ||
      setBalanceSession ||
      notifySession ||
      lookupSession;
    if (!session) return next();
    const sessionType = rewardSession
      ? "reward"
      : chargeSession
        ? "charge"
        : setBalanceSession
          ? "set_balance"
          : notifySession
            ? "notify"
            : "lookup";

    const lang = getLang(ctx);
    const input = (ctx.message.text || "").trim();

    if (sessionType === "reward") {
      if (session.step === "limit") {
        if (!/^-?\d+$/.test(input)) {
          await ctx.reply("❌ The purchase threshold must contain digits only.");
          return;
        }

        const limit = Number(input);
        if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1000000000) {
          await ctx.reply("❌ The purchase threshold must be between 0 and 1,000,000,000.");
          return;
        }

        const result = await updateRewardSettings({
          dailyPurchaseLimit: limit,
          enabled: limit > 0,
        });

        if (!result.ok) {
          await ctx.reply("❌ Could not update the purchase threshold.");
          return;
        }

        rewardSettingsSessionMap.delete(chatId);
        await ctx.reply(
          `✅ Daily purchase threshold updated to \`${money(limit)}\`.`,
          {
            parse_mode: "Markdown",
            ...kb.adminConfigMenu(),
          },
        );
        return;
      }

      if (session.step === "message") {
        const validation = validateNotificationMessageShared(input);
        if (!validation.ok) {
          await ctx.reply(
            validation.code === "TOO_SHORT"
              ? "❌ The message is too short."
              : `❌ The message is too long (${validation.length} characters). Maximum: ${validation.maxLength}.`,
          );
          return;
        }

        const result = await updateRewardSettings({
          rewardMessage: validation.message,
        });

        if (!result.ok) {
          await ctx.reply("❌ Could not update the reward message.");
          return;
        }

        rewardSettingsSessionMap.delete(chatId);
        await ctx.reply("✅ Reward message updated.", {
          ...kb.adminConfigMenu(),
        });
        return;
      }
    }

    if (sessionType === "lookup") {
      if (!/^\d+$/.test(input)) {
        await ctx.reply(
          "❌ Invalid format. Send a numeric user ID only.",
        );
        return;
      }

      userLookupSessionMap.delete(notifySessionKey);
      const overviewReply = await buildUserOverviewReply({ userId: input });
      await ctx.reply(overviewReply.text, overviewReply.extra);
      return;
    }

    if (sessionType === "notify") {
      if (session.mode === "user" && session.step === "user_id") {
        if (!/^\d+$/.test(input)) {
          await ctx.reply(
            "❌ Invalid format. Send a numeric user ID only.",
          );
          return;
        }

        const targetUser = await db.User.findOne({ userId: input }).lean();
        if (!targetUser) {
          await ctx.reply("❌ No user was found with this ID.");
          return;
        }

        session.userId = input;
        session.step = "message";
        await ctx.reply(
          `✅ User ID saved: \`${input}\`\n\n[2/2] Send the message text.`,
          {
            parse_mode: "Markdown",
            ...Markup.inlineKeyboard([
              [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
            ]),
          },
        );
        return;
      }

      if (session.mode === "active" && session.step === "days") {
        if (!/^\d+$/.test(input)) {
          await ctx.reply("❌ The number of days must be numeric.");
          return;
        }

        const days = Number(input);
        if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
          await ctx.reply("❌ The number of days must be between 1 and 365.");
          return;
        }

        session.days = days;
        session.step = "message";

        await ctx.reply(
          `✅ Range saved: \`${days}\` days\n\n[2/2] Send the message text.`,
          {
            parse_mode: "Markdown",
            ...Markup.inlineKeyboard([
              [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
            ]),
          },
        );
        return;
      }

      if (session.step === "message") {
        const validation = validateNotificationMessage(input);
        if (!validation.ok) {
          await ctx.reply(validation.error);
          return;
        }

        session.message = validation.message;

        if (session.mode === "user") {
          const targetId = session.userId;
          notifySessionMap.delete(notifySessionKey);

          try {
            await ctx.telegram.sendMessage(targetId, session.message);
            await ctx.reply(`✅ Message sent to ${targetId}.`);
          } catch (error) {
            await ctx.reply(
              `❌ Could not send a message to ${targetId}: ${error?.description || error?.message || "Unknown"}`,
            );
          }
          return;
        }

        if (session.mode === "all") {
          await ctx.reply(
            "⚠️ Final broadcast confirmation\n\nSelect Confirm to continue.",
            {
              ...Markup.inlineKeyboard([
                [
                  Markup.button.callback(
                    "✅ Confirm broadcast",
                    "admin_notify_confirm_all",
                  ),
                ],
                [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
              ]),
            },
          );
          return;
        }

        if (session.mode === "active") {
          await ctx.reply(
            `⚠️ Confirm notification to active users\n\nPeriod: ${session.days} days\nConfirm to continue.`,
            {
              ...Markup.inlineKeyboard([
                [
                  Markup.button.callback(
                    "✅ Confirm notification",
                    "admin_notify_confirm_active",
                  ),
                ],
                [Markup.button.callback("❌ Cancel", "admin_notify_cancel")],
              ]),
            },
          );
          return;
        }
      }
    }

    if (session.step === "user_id") {
      if (!/^\d+$/.test(input)) {
        await ctx.reply(
          "❌ Invalid format. Enter a numeric user ID.",
        );
        return;
      }

      const targetUser = await db.User.findOne({ userId: input }).lean();
      if (!targetUser) {
        await ctx.reply(
          "❌ User not found. Enter a registered user ID.",
        );
        return;
      }

      session.userId = input;
      if (sessionType === "charge") {
        session.step = "amount";

        await ctx.reply(
          `✅ User ID: \`${input}\`\n\n💰 **[2/2] Enter the top-up amount**\n\nAmount must be between 50,000 and 1,000,000,000.`,
          {
            parse_mode: "Markdown",
            ...Markup.inlineKeyboard([
              [
                Markup.button.callback(
                  "❌ Cancel",
                  "admin_dashboard_cancel_charge",
                ),
              ],
            ]),
          },
        );
      } else {
        session.step = "balance";

        await ctx.reply(
          `✅ User ID: \`${input}\`\n\n✏️ **[2/2] Enter the new balance**\n\nBalance must be between 0 and 1,000,000,000.`,
          {
            parse_mode: "Markdown",
            ...Markup.inlineKeyboard([
              [
                Markup.button.callback(
                  "❌ Cancel",
                  "admin_dashboard_cancel_charge",
                ),
              ],
            ]),
          },
        );
      }
      return;
    }

    if (session.step === "amount") {
      if (!/^\d+$/.test(input)) {
        await ctx.reply("❌ Enter a numeric amount.");
        return;
      }

      const amount = Number(input);
      if (!Number.isSafeInteger(amount)) {
        await ctx.reply("❌ Invalid amount.");
        return;
      }

      if (amount < 50000 || amount > 1000000000) {
        await ctx.reply("❌ Amount must be between 50,000 and 1,000,000,000.");
        return;
      }

      const targetId = session.userId;
      chargeSessionMap.delete(chatId);

      try {
        const updatedUser = await db.User.findOneAndUpdate(
          { userId: targetId },
          { $inc: { balance: amount } },
          { returnDocument: "after" },
        );

        if (!updatedUser) {
          throw new Error("User was not found while applying the wallet top-up.");
        }

        await db.Transaction.create({
          userId: targetId,
          amount,
          type: "IN",
          description: "Manual Admin Charge",
        });

        await ctx.reply(
          `✅ Wallet for user \`${targetId}\` credited with \`${amount}\` units.`,
          {
            parse_mode: "Markdown",
            ...kb.adminConfigMenu(),
          },
        );

        ctx.telegram
          .sendMessage(
            targetId,
            `💳 Your wallet was credited with ${amount} units.`,
          )
          .catch((err) => {
            console.error("charge notify error:", err?.message || err);
          });
      } catch (err) {
        console.error("charge error:", err);
        await ctx.reply(`❌ Could not credit the wallet: ${err.message}`);
      }
      return;
    }

    if (sessionType === "set_balance" && session.step === "balance") {
      if (!/^\d+$/.test(input)) {
        await ctx.reply("❌ Enter a numeric balance.");
        return;
      }

      const balance = Number(input);
      if (!Number.isSafeInteger(balance)) {
        await ctx.reply("❌ Invalid balance.");
        return;
      }

      if (balance < 0 || balance > 1000000000) {
        await ctx.reply("❌ Balance must be between 0 and 1,000,000,000.");
        return;
      }

      const targetId = session.userId;
      setBalanceSessionMap.delete(chatId);

      try {
        const user = await db.User.findOne({ userId: targetId });
        if (!user) {
          throw new Error("User was not found while updating the wallet balance.");
        }

        const oldBalance = Number(user.balance || 0);
        const delta = balance - oldBalance;

        user.balance = balance;
        await user.save();

        if (delta !== 0) {
          await db.Transaction.create({
            userId: targetId,
            amount: Math.abs(delta),
            type: delta > 0 ? "IN" : "OUT",
            description: "Manual Admin Balance Set",
          });
        }

        await ctx.reply(
          `✅ Wallet balance updated for user \`${targetId}\`.\n\nPrevious: \`${oldBalance}\`\nNew: \`${balance}\`\nChange: \`${delta >= 0 ? "+" : "-"}${Math.abs(delta)}\``,
          {
            parse_mode: "Markdown",
            ...kb.adminConfigMenu(),
          },
        );

        ctx.telegram
          .sendMessage(
            targetId,
            `💳 An admin updated your wallet balance.\nPrevious: ${oldBalance}\nNew: ${user.balance}`,
          )
          .catch((err) => {
            console.error("set balance notify error:", err?.message || err);
          });
      } catch (err) {
        console.error("set balance error:", err);
        await ctx.reply(`❌ Could not update the wallet balance: ${err.message}`);
      }
    }
  });
};
