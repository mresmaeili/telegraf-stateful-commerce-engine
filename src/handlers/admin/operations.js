const db = require("../../../database");
const { Markup } = require("telegraf");
const {
  formatMoney,
  formatDateTimeUTC,
} = require("../../utils/formatters");
const {
  getUserOverview,
  getUserPurchasedConfigs,
  getPurchasedConfigByIdForUser,
} = require("../../services/userService");
const {
  updatePaymentAccountRef,
  updatePaymentRecipientLabel,
} = require("../../services/paymentService");
const {
  banUser,
  unbanUser,
  listBannedUsers,
} = require("../../services/moderationService");
const {
  listSubmittedTopupRequests,
} = require("../../services/topupRequestService");
const {
  approveTopupRequest,
  rejectTopupRequest,
  ERROR_CODES: WALLET_ERROR_CODES,
} = require("../../services/walletService");
const { addRewardConfig } = require("../../services/rewardService");
const {
  getLatestUndeliveredConfigForUser,
  markConfigDelivered,
  markConfigDeliveryFailed,
  isValidDigitalPassPayload,
  isValidLicenseKeyPayload,
} = require("../../services/purchaseService");
const {
  isAdminChat,
  money,
  buildPaymentInfo,
  buildStatsText,
  buildInventoryText,
} = require("./shared");
const {
  normalizePlanCode,
  getPlanByCode,
  getAllPlans,
  getAllPlanCodes,
  upsertPlan,
  setPlanPrice,
  removePlan,
} = require("../../services/planService");
const {
  TELEGRAM_MAX_MESSAGE_LENGTH,
  validateNotificationMessage,
  sendBroadcastMessages: sendBroadcastMessagesShared,
} = require("../../services/notificationService");
const { getAdminLang, t } = require("./langState");

const examplePlanCode = "<plan_code>";
const escapeMarkdown = (value) =>
  String(value ?? "").replace(/([_*[\]()`])/g, "\\$1");

const formatDeliveryStatusLabel = (status, lang = "fa") => {
  const value = String(status || "").toLowerCase();
  if (value === "delivered") return t(lang, "Delivered", "Delivered");
  if (value === "failed") return t(lang, "Failed", "Failed");
  if (value === "pending") return t(lang, "Pending", "Pending");
  return t(lang, "Unknown", "Unknown");
};

const safeEditCallbackSummary = async (ctx, text, extra = {}) => {
  const hasCaptionMessage = Boolean(ctx.callbackQuery?.message?.caption);

  if (hasCaptionMessage) {
    try {
      await ctx.editMessageCaption(text, extra);
      return;
    } catch (error) {
      const msg = String(error?.description || error?.message || "");
      if (msg.includes("message is not modified")) return;
    }
  }

  await ctx.reply(text, extra);
};

module.exports = (bot) => {
  const langOf = (ctx) => getAdminLang(ctx.chat.id);

  const buildConfigCaption = ({
    planTitle,
    planCode,
    key1,
    key2,
    key3,
  }) => {
    const hasKeys = Boolean(key1) && Boolean(key2);
    const lines = [
      "🎫 Digital Pass item",
      `Plan: ${planTitle}`,
      `Plan Code: ${planCode}`,
    ];

    if (hasKeys) {
      lines.push(
        "",
        "Fulfillment keys:",
        `Key 1: ${key1}`,
        `Key 2: ${key2}`,
      );
    } else {
      lines.push(
        "",
        "Fulfillment details:",
        "The payload is included in the attached file.",
      );
    }

    return lines.join("\n");
  };

  const getAddConfigCaptionUsage = (lang) =>
    t(
      lang,
      "Usage:\n/addconfig <plan_code> <key_1>/<key_2>\n\nEach line creates one item from the attached file.\n\nExample:\n/addconfig <plan_code> <key_1>/<key_2>\n/addconfig <plan_code> <key_3>/<key_4>",
      "Usage:\n/addconfig <plan_code> <key_1>/<key_2>\n\nEach line creates one item from the attached file.\n\nExample:\n/addconfig <plan_code> <key_1>/<key_2>\n/addconfig <plan_code> <key_3>/<key_4>",
    );

  const getRewardConfigCaptionUsage = (lang) =>
    t(
      lang,
      "Usage (Digital Pass file):\n/rewardconfig <plan_code> <key_1>/<key_2>\n\nUsage (License Key text):\n/rewardlicensekeyconfig <plan_code> <fulfillment_payload>\n\nExample:\n/rewardconfig <plan_code> <key_1>/<key_2>\n/rewardlicensekeyconfig <plan_code> <fulfillment_payload>",
      "Usage (Digital Pass file):\n/rewardconfig <plan_code> <key_1>/<key_2>\n\nUsage (License Key text):\n/rewardlicensekeyconfig <plan_code> <fulfillment_payload>\n\nExample:\n/rewardconfig <plan_code> <key_1>/<key_2>\n/rewardlicensekeyconfig <plan_code> <fulfillment_payload>",
    );

  const parseAddConfigPayload = async (rawPayload, lang = "en") => {
    const addConfigCaptionUsage = getAddConfigCaptionUsage(lang);
    const payload = String(rawPayload || "").trim();
    if (!payload) {
      return {
        error: `${t(lang, "❌ Missing plan code.", "❌ Plan code is required.")}\n${addConfigCaptionUsage}`,
      };
    }

    const firstSpace = payload.indexOf(" ");
    const codeRaw = firstSpace === -1 ? payload : payload.slice(0, firstSpace);
    const credentialRaw =
      firstSpace === -1 ? "" : payload.slice(firstSpace + 1).trim();

    if (!codeRaw) {
      return {
        error: `${t(lang, "❌ Invalid format. Expected: /addconfig <plan_code>", "❌ Invalid format. Expected: /addconfig <plan_code>")}\n\n${addConfigCaptionUsage}`,
      };
    }

    const planCode = normalizePlanCode(codeRaw);
    const plan = await getPlanByCode(planCode, { planType: "digitalpass" });
    if (!plan) {
      const planCodes = await getAllPlanCodes({ planType: "digitalpass" });
      return {
        error: t(
          lang,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
        ),
      };
    }

    let key1 = null;
    let key2 = null;

    if (!credentialRaw) {
      return {
        error: `${t(lang, "❌ Missing fulfillment keys. Expected: <key_1>/<key_2>", "❌ Missing fulfillment keys. Expected: <key_1>/<key_2>")}\n\n${addConfigCaptionUsage}`,
      };
    }

    const credentialParts = credentialRaw
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean);

    if (credentialParts.length !== 2) {
      return {
        error: `${t(lang, "❌ Invalid fulfillment key format. Expected: <key_1>/<key_2>", "❌ Invalid fulfillment key format. Expected: <key_1>/<key_2>")}\n\n${addConfigCaptionUsage}`,
      };
    }

    [key1, key2] = credentialParts;

    return {
      entries: [
        {
          planCode,
          plan,
          key1,
          key2,
          key3: null,
        },
      ],
    };
  };

  const parseMultipleAddConfigPayload = async (rawPayload, lang = "en") => {
    const addConfigCaptionUsage = getAddConfigCaptionUsage(lang);
    const payload = String(rawPayload || "").trim();
    if (!payload) {
      return {
        error: `${t(lang, "❌ Missing addconfig payload.", "❌ Missing addconfig payload.")}

${addConfigCaptionUsage}`,
      };
    }

    const lines = payload
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (!lines.length) {
      return {
        error: `${t(lang, "❌ Missing addconfig lines.", "❌ Missing addconfig lines.")}

${addConfigCaptionUsage}`,
      };
    }

    const entries = [];
    const dedupeKeys = new Set();
    let duplicateCount = 0;
    let currentPlanCode = null;

    for (const line of lines) {
      const lineMatch = line.match(/^\/addconfig(?:@\w+)?\s+(.+)$/i);
      const linePayload = lineMatch ? lineMatch[1].trim() : line;

      if (!linePayload) {
        return {
          error: `${t(lang, "❌ Invalid addconfig line format.", "❌ An addconfig line has an invalid format.")}

${addConfigCaptionUsage}`,
        };
      }

      let parsed;
      if (lineMatch) {
        parsed = await parseAddConfigPayload(linePayload, lang);
      } else if (currentPlanCode) {
        parsed = await parseAddConfigPayload(
          `${currentPlanCode} ${linePayload}`,
          lang,
        );
      } else {
        parsed = await parseAddConfigPayload(linePayload, lang);
      }

      if (parsed.error) {
        return {
          error: parsed.error,
        };
      }

      const parsedEntries = parsed.entries || [];
      if (!parsedEntries.length) {
        return {
          error: `${t(lang, "❌ No valid addconfig entries found.", "❌ No valid addconfig entries found.")}

${addConfigCaptionUsage}`,
        };
      }

      for (const entry of parsedEntries) {
        const entryKey = [
          String(entry.planCode || "")
            .trim()
            .toLowerCase(),
          String(entry.key1 || "")
            .trim()
            .toLowerCase(),
          String(entry.key2 || "").trim(),
          String(entry.key3 || "").trim(),
        ].join("::");

        if (dedupeKeys.has(entryKey)) {
          duplicateCount += 1;
          continue;
        }

        dedupeKeys.add(entryKey);
        entries.push(entry);
      }

      currentPlanCode = parsedEntries[0].planCode || currentPlanCode;
    }

    if (!entries.length) {
      return {
        error: t(
          lang,
          "❌ All addconfig lines in this batch are duplicates.",
          "❌ All addconfig entries in this batch are duplicates.",
        ),
      };
    }

    return { entries, duplicateCount };
  };

  const parseRewardConfigPayload = async (rawPayload, lang = "en") => {
    const rewardConfigCaptionUsage = getRewardConfigCaptionUsage(lang);
    const payload = String(rawPayload || "").trim();
    if (!payload) {
      return {
        error: `${t(lang, "❌ Missing rewardconfig payload.", "❌ Missing rewardconfig payload.")}

${rewardConfigCaptionUsage}`,
      };
    }

    const firstSpace = payload.indexOf(" ");
    const codeRaw = firstSpace === -1 ? payload : payload.slice(0, firstSpace);
    const credentialRaw =
      firstSpace === -1 ? "" : payload.slice(firstSpace + 1).trim();

    if (!codeRaw) {
      return {
        error: `${t(lang, "❌ Invalid format. Expected: /rewardconfig <plan_code>", "❌ Invalid format. Expected: /rewardconfig <plan_code>")}

${rewardConfigCaptionUsage}`,
      };
    }

    const planCode = normalizePlanCode(codeRaw);
    const plan = await getPlanByCode(planCode, { planType: "digitalpass" });
    if (!plan) {
      const planCodes = await getAllPlanCodes({ planType: "digitalpass" });
      return {
        error: t(
          lang,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
        ),
      };
    }

    if (!credentialRaw) {
      return {
        error: `${t(lang, "❌ Missing fulfillment keys. Expected: <key_1>/<key_2>", "❌ Missing fulfillment keys. Expected: <key_1>/<key_2>")}

${rewardConfigCaptionUsage}`,
      };
    }

    const credentialParts = credentialRaw
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean);

    if (credentialParts.length !== 2) {
      return {
        error: `${t(lang, "❌ Invalid fulfillment key format. Expected: <key_1>/<key_2>", "❌ Invalid fulfillment key format. Expected: <key_1>/<key_2>")}

${rewardConfigCaptionUsage}`,
      };
    }

    const [key1, key2] = credentialParts;

    return {
      entries: [
        {
          planCode,
          plan,
          key1,
          key2,
          key3: null,
        },
      ],
    };
  };

  const downloadTelegramDocumentText = async (ctx, fileId) => {
    const fileLink = await ctx.telegram.getFileLink(fileId);
    const response = await fetch(String(fileLink));
    if (!response.ok) {
      throw new Error(`Telegram file download failed (${response.status})`);
    }

    return response.text();
  };

  const parseCommandPayload = (ctx) => {
    const text = String(ctx.message?.text || "");
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) return "";
    return text.slice(firstSpace + 1).trim();
  };

  const validateNotifyMessageLength = async ({ ctx, lang, message }) => {
    const validation = validateNotificationMessage(message);
    if (validation.ok) return true;

    if (validation.code === "TOO_SHORT") {
      await ctx.reply(
        t(lang, "❌ Message is too short.", "❌ Message is too short."),
      );
      return false;
    }

    await ctx.reply(
      t(
        lang,
        `❌ Message is too long (${validation.length} chars). Telegram max is ${validation.maxLength}.`,
        `❌ Message is too long (${validation.length} characters). Telegram's maximum is ${validation.maxLength}.`,
      ),
    );
    return false;
  };

  const sendBroadcastMessages = async ({
    ctx,
    userIds,
    message,
    lang,
    audienceLabel,
  }) => {
    const stats = await sendBroadcastMessagesShared({
      telegram: ctx.telegram,
      userIds,
      message,
      onStart: async ({ targetCount }) =>
        ctx.reply(
          t(
            lang,
            `📣 Starting broadcast to ${targetCount} ${audienceLabel} users...`,
            `📣 Starting a broadcast to ${targetCount} ${audienceLabel} user(s)...`,
          ),
        ),
    });

    if (!stats.targetCount) {
      await ctx.reply(
        t(lang, "❌ No target users found.", "❌ No target users found."),
      );
      return;
    }

    await ctx.reply(
      t(
        lang,
        `✅ Broadcast completed.\nTarget: ${stats.targetCount}\nSent: ${stats.sent}\nFailed: ${stats.failed}\nBlocked/Inactive: ${stats.blocked}\nRate-limit failures: ${stats.rateLimitedFailures}\nRecovered by retry: ${stats.retriedSuccesses}\nProfile: ${stats.profile.perMessageDelayMs}ms delay, ${stats.profile.maxRetries} retries`,
        `✅ Broadcast complete.\nTargeted: ${stats.targetCount}\nSent: ${stats.sent}\nFailed: ${stats.failed}\nBlocked/inactive: ${stats.blocked}\nRate-limit failures: ${stats.rateLimitedFailures}\nRecovered by retry: ${stats.retriedSuccesses}\nProfile: ${stats.profile.perMessageDelayMs}ms delay, ${stats.profile.maxRetries} retries`,
      ),
    );
  };

  const collectInvalidConfigs = async ({ limit = 50, includeSold = false }) => {
    const fetchLimit = Math.max(50, Math.min(500, Number(limit) * 4 || 200));
    const filter = includeSold ? {} : { isSold: false };
    const rows = await db.Config.find(filter)
      .sort({ createdAt: -1 })
      .limit(fetchLimit)
      .lean();

    const invalidRows = rows.filter((row) => {
      const configType = String(row.configType || "digitalpass").toLowerCase();
      if (configType === "licensekey") {
        return !isValidLicenseKeyPayload(row.fulfillmentPayload);
      }

      return !isValidDigitalPassPayload(row.fulfillmentPayload);
    });
    return invalidRows.slice(
      0,
      Math.max(1, Math.min(100, Number(limit) || 20)),
    );
  };

  const sendPurchasedConfigToAdminChat = async ({
    ctx,
    targetUserId,
    configId,
    lang,
  }) => {
    const purchasedConfig = await getPurchasedConfigByIdForUser({
      userId: targetUserId,
      configId,
    });

    if (!purchasedConfig) {
      await ctx.reply(
        t(
          lang,
          "❌ Purchased config not found for this user.",
          "❌ No purchased item was found for this user with the specified ID.",
        ),
      );
      return;
    }

    const fulfillmentPayload = String(purchasedConfig.fulfillmentPayload || "").trim();
    if (!fulfillmentPayload) {
      await ctx.reply(
        t(lang, "❌ Config data is empty.", "❌ Item payload is empty."),
      );
      return;
    }

    const safePlanCode = String(purchasedConfig.planCode || "config").replace(
      /[^a-zA-Z0-9_-]/g,
      "_",
    );
    const configType =
      String(purchasedConfig.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "licensekey"
        : "digitalpass";
    const filename = `${safePlanCode}-${purchasedConfig._id.toString()}.${configType === "licensekey" ? "txt" : "digitalpass"}`;
    const planType =
      String(purchasedConfig.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "licensekey"
        : "digitalpass";
    const plan = await getPlanByCode(purchasedConfig.planCode, { planType });
    const planTitle =
      plan?.title || purchasedConfig.planCode || t(lang, "Unknown", "Unknown");

    if (configType === "licensekey") {
      await ctx.telegram.sendMessage(
        ctx.chat.id,
        `🚀 License Key Config (${planTitle})\n\n${fulfillmentPayload}`,
      );
      return;
    }

    await ctx.telegram.sendDocument(
      ctx.chat.id,
      {
        source: Buffer.from(fulfillmentPayload, "utf8"),
        filename,
      },
      {
        caption: buildConfigCaption({
          planTitle,
          planCode: purchasedConfig.planCode,
          key1: purchasedConfig.key1,
          key2: purchasedConfig.key2,
          key3: purchasedConfig.key3,
        }),
      },
    );
  };

  bot.command("user", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = ctx.message.text || "";
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /user <user_id>\n\nExample: /user <user_id>",
          "Usage: /user <user_id>\n\nExample: /user <user_id>",
        ),
      );
    }

    const userId = text.slice(firstSpace + 1).trim();
    if (!/^\d+$/.test(userId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    const overview = await getUserOverview(userId);
    if (!overview) {
      return ctx.reply(
        t(
          lang,
          `❌ No user found for \`${userId}\`.`,
          `❌ User with ID \`${userId}\` was not found.`,
        ),
        {
          parse_mode: "Markdown",
        },
      );
    }

    const { user, transactions: txs } = overview;

    const txText = txs.length
      ? txs
          .map((tx) => {
            const txDate = tx.date
              ? formatDateTimeUTC(tx.date)
              : t(lang, "N/A", "Unknown");
            const txDescription = escapeMarkdown(
              tx.description || t(lang, "Transaction", "Transaction"),
            );
            const directionEmoji = tx.type === "IN" ? "⬆️" : "⬇️";
            return `${directionEmoji} \`${money(tx.amount)}\`\n${txDescription}\n🕒 ${txDate}`;
          })
          .join("\n\n")
      : t(lang, "None", "None");

    const purchases = await getUserPurchasedConfigs(userId, 5);
    const purchaseText = purchases.length
      ? purchases
          .map((purchase, index) => {
            const configId = purchase._id.toString();
            const soldDate = purchase.soldDate
              ? formatDateTimeUTC(purchase.soldDate)
              : t(lang, "N/A", "Unknown");
            const status = escapeMarkdown(
              formatDeliveryStatusLabel(purchase.deliveryStatus, lang),
            );
            const planCode = escapeMarkdown(
              purchase.planCode || t(lang, "unknown", "Unknown"),
            );
            return `${index + 1}. \`${planCode}\`\nID: \`${configId}\`\n🕒 ${soldDate} | ${status}`;
          })
          .join("\n\n")
      : t(lang, "None", "None");

    const purchaseButtons = purchases.map((purchase, index) => {
      const configId = purchase._id.toString();
      const planCode = String(purchase.planCode || "config");
      return [
        Markup.button.callback(
          `${t(lang, "📎 Download", "📎 Download")} ${index + 1} (${planCode})`,
          `admin_getusercfg_${userId}_${configId}`,
        ),
      ];
    });

    await ctx.reply(
      t(
        lang,
        `👤 **User Overview**\n\nID: \`${userId}\`\nBalance: \`${money(user.balance)}\`\nActive item: \`${escapeMarkdown(user.activeService || "None")}\`\n\n🧾 **Latest 5 transactions**\n\n${txText}\n\n📥 **Latest 5 purchases**\n\n${purchaseText}`,
        `👤 **User overview**\n\nID: \`${userId}\`\nWallet balance: \`${money(user.balance)}\`\nActive item: \`${escapeMarkdown(user.activeService || "None")}\`\n\n🧾 **Latest 5 transactions**\n\n${txText}\n\n📥 **Latest 5 purchased items**\n\n${purchaseText}`,
      ),
      purchases.length
        ? {
            parse_mode: "Markdown",
            ...Markup.inlineKeyboard(purchaseButtons),
          }
        : { parse_mode: "Markdown" },
    );
  });

  bot.command("getuserconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const targetUserId = parts[1];
    const configId = parts[2];

    if (!targetUserId || !configId || parts.length !== 3) {
      return ctx.reply(
        t(
          lang,
          "Usage: /getuserconfig <user_id> <item_id>\nExample: /getuserconfig <user_id> <item_id>",
          "Usage: /getuserconfig <user_id> <item_id>\nExample: /getuserconfig <user_id> <item_id>",
        ),
      );
    }

    if (!/^\d+$/.test(targetUserId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    if (!/^[a-f\d]{24}$/i.test(configId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid config ID format.",
          "❌ Invalid item ID format.",
        ),
      );
    }

    await sendPurchasedConfigToAdminChat({
      ctx,
      targetUserId,
      configId,
      lang,
    });
  });

  bot.action(/^admin_getusercfg_(\d+)_([a-f\d]{24})$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    const lang = langOf(ctx);
    const targetUserId = ctx.match[1];
    const configId = ctx.match[2];

    await ctx.answerCbQuery(
      t(lang, "Preparing file...", "Preparing the item..."),
    );

    await sendPurchasedConfigToAdminChat({
      ctx,
      targetUserId,
      configId,
      lang,
    });
  });

  bot.command("setpayment", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = ctx.message.text || "";
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /setpayment <account_ref>\n\nExample: /setpayment <account_ref>",
          "Usage: /setpayment <account_ref>\n\nExample: /setpayment <account_ref>",
        ),
      );
    }

    const accountRef = text.slice(firstSpace + 1).trim();
    if (!accountRef) {
      return ctx.reply(
        t(
          lang,
          "❌ Payment account reference cannot be empty.",
          "❌ Payment account reference cannot be empty.",
        ),
      );
    }

    await updatePaymentAccountRef(accountRef);

    await ctx.reply(
      t(
        lang,
        `✅ Payment account reference updated to: \`${accountRef}\``,
        `✅ Payment account reference updated to: \`${accountRef}\``,
      ),
      {
        parse_mode: "Markdown",
      },
    );
  });

  bot.command("setpaymentname", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = ctx.message.text || "";
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /setpaymentname <recipient_label>\n\nExample: /setpaymentname <recipient_label>",
          "Usage: /setpaymentname <recipient_label>\n\nExample: /setpaymentname <recipient_label>",
        ),
      );
    }

    const recipientLabel = text.slice(firstSpace + 1).trim();
    if (!recipientLabel) {
      return ctx.reply(
        t(
          lang,
          "❌ Recipient label cannot be empty.",
          "❌ Recipient label cannot be empty.",
        ),
      );
    }

    await updatePaymentRecipientLabel(recipientLabel);

    await ctx.reply(
      t(
        lang,
        `✅ Payment recipient label updated to: \`${recipientLabel}\``,
        `✅ Payment recipient label updated to: \`${recipientLabel}\``,
      ),
      {
        parse_mode: "Markdown",
      },
    );
  });

  bot.command("paymentinfo", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    try {
      const payment = await buildPaymentInfo();
      await ctx.reply(
        `💳 **Payment settings**\n\nAccount reference: \`${payment.accountRef}\`\nRecipient: \`${payment.recipientLabel}\``,
        { parse_mode: "Markdown" },
      );
    } catch (error) {
      if (error.code !== "PAYMENT_CONFIGURATION_MISSING") throw error;
      await ctx.reply(
        "💳 **Payment settings**\n\nPayments are not configured. Set both values with /setpayment <account_ref> and /setpaymentname <recipient_label>.",
        { parse_mode: "Markdown" },
      );
    }
  });

  bot.on("document", async (ctx, next) => {
    const lang = langOf(ctx);
    const caption = String(ctx.message?.caption || "").trim();
    const rewardConfigMatch = caption.match(
      /^\/rewardconfig(?:@\w+)?\s+([\s\S]+)$/i,
    );
    const addConfigMatch = caption.match(/^\/addconfig(?:@\w+)?\s+([\s\S]+)$/i);

    if (rewardConfigMatch) {
      if (!isAdminChat(ctx)) {
        return next();
      }

      const parsed = await parseRewardConfigPayload(rewardConfigMatch[1], lang);
      if (parsed.error) return ctx.reply(parsed.error);

      const document = ctx.message?.document;
      if (!document?.file_id) {
        return ctx.reply(
          t(
            lang,
            "❌ Document not found. Send file as document with rewardconfig caption.",
            "❌ Document not found. Attach a document with the rewardconfig caption.",
          ),
        );
      }

      const fileName = String(document.file_name || "").toLowerCase();
      if (!fileName.endsWith(".txt")) {
        return ctx.reply(
          t(
            lang,
            "❌ Invalid file type. Please upload a .txt file.",
            "❌ Invalid file type. Upload a .txt file only.",
          ),
        );
      }

      let fulfillmentPayload = "";
      try {
        fulfillmentPayload = await downloadTelegramDocumentText(ctx, document.file_id);
      } catch (error) {
        console.error("rewardconfig download error:", error);
        return ctx.reply(
          t(
            lang,
            "❌ Failed to read uploaded file from Telegram.",
            "❌ Could not download the uploaded file from Telegram.",
          ),
        );
      }

      fulfillmentPayload = String(fulfillmentPayload || "").trim();
      if (!fulfillmentPayload) {
        return ctx.reply(
          t(lang, "❌ Uploaded file is empty.", "❌ The uploaded file is empty."),
        );
      }

      const [entry] = parsed.entries;
      const result = await addRewardConfig({
        planCode: entry.planCode,
        configType: "digitalpass",
        fulfillmentPayload,
        key1: entry.key1,
        key2: entry.key2,
        key3: entry.key3,
      });

      if (!result.ok) {
        if (result.code === "PLAN_NOT_FOUND") {
          return ctx.reply(
            t(lang, "❌ Invalid plan code.", "❌ Invalid plan code."),
          );
        }

        if (result.code === "INVALID_CONFIG_FORMAT") {
          return ctx.reply(
            t(
              lang,
              "❌ Uploaded file content is not a valid .txt configuration.",
              "❌ The uploaded .txt file does not contain a valid item payload.",
            ),
          );
        }

        return ctx.reply(
          t(
            lang,
            "❌ Failed to save reward config.",
            "❌ Could not save the reward item.",
          ),
        );
      }

      await ctx.reply(
        t(
          lang,
          `✅ Added reward config for ${result.plan.title} (${result.plan.code}).`,
          `✅ Added a reward item for ${result.plan.title} (${result.plan.code}).`,
        ),
      );
      return;
    }

    if (!isAdminChat(ctx) || !addConfigMatch) {
      if (typeof next === "function") return next();
      return;
    }

    const parsed = await parseMultipleAddConfigPayload(addConfigMatch[1], lang);
    if (parsed.error) return ctx.reply(parsed.error);

    const document = ctx.message?.document;
    if (!document?.file_id) {
      return ctx.reply(
        t(
          lang,
          "❌ Document not found. Send file as document with addconfig caption.",
          "❌ Document not found. Attach a document with the addconfig caption.",
        ),
      );
    }

    const fileName = String(document.file_name || "").toLowerCase();
    if (!fileName.endsWith(".txt")) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid file type. Please upload a .txt file.",
          "❌ Invalid file type. Upload a .txt file only.",
        ),
      );
    }

    let fulfillmentPayload = "";
    try {
      fulfillmentPayload = await downloadTelegramDocumentText(ctx, document.file_id);
    } catch (error) {
      console.error("addconfig download error:", error);
      return ctx.reply(
        t(
          lang,
          "❌ Failed to read uploaded file from Telegram.",
          "❌ Could not download the uploaded file from Telegram.",
        ),
      );
    }

    fulfillmentPayload = String(fulfillmentPayload || "").trim();
    if (!fulfillmentPayload) {
      return ctx.reply(
        t(lang, "❌ Uploaded file is empty.", "❌ The uploaded file is empty."),
      );
    }

    if (!isValidDigitalPassPayload(fulfillmentPayload)) {
      return ctx.reply(
        t(
          lang,
          "❌ Uploaded file content is not a valid .txt configuration.",
          "❌ The uploaded .txt file does not contain a valid item payload.",
        ),
      );
    }

    const { entries, duplicateCount = 0 } = parsed;
    await db.Config.insertMany(
      entries.map((entry) => ({
        configType: "digitalpass",
        planCode: entry.planCode,
        fulfillmentPayload,
        key1: entry.key1,
        key2: entry.key2,
        key3: entry.key3,
        isSold: false,
      })),
    );

    await ctx.reply(
      t(
        lang,
        `✅ Added ${entries.length} .txt config(s) from one file attachment.${duplicateCount ? ` Skipped duplicates in batch: ${duplicateCount}.` : ""}`,
        `✅ Imported ${entries.length} item(s) from the text file.${duplicateCount ? ` Skipped ${duplicateCount} duplicate(s).` : ""}`,
      ),
    );
  });

  bot.command("resendconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const userId = parts[1];

    if (!userId || parts.length !== 2) {
      return ctx.reply(
        t(
          lang,
          "Usage: /resendconfig <user_id>\nExample: /resendconfig <user_id>",
          "Usage: /resendconfig <user_id>\nExample: /resendconfig <user_id>",
        ),
      );
    }

    if (!/^\d+$/.test(userId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    const configRow = await getLatestUndeliveredConfigForUser(userId);
    if (!configRow) {
      return ctx.reply(
        t(
          lang,
          "❌ No pending/failed config delivery found for this user.",
          "❌ No pending or failed deliveries were found for this user.",
        ),
      );
    }

    const planType =
      String(configRow.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "licensekey"
        : "digitalpass";
    const plan = await getPlanByCode(configRow.planCode, { planType });
    const planTitle = plan?.title || configRow.planCode;

    try {
      const configType = String(configRow.configType || "digitalpass").toLowerCase();

      if (configType === "licensekey") {
        await ctx.telegram.sendMessage(
          userId,
          `🚀 License Key Config (${planTitle})\n\n${String(configRow.fulfillmentPayload || "").trim()}`,
        );
      } else {
        if (!isValidDigitalPassPayload(configRow.fulfillmentPayload)) {
          return ctx.reply(
            t(
              lang,
              "❌ This stored config is invalid (not real .txt content) and cannot be resent.",
              "❌ This stored item is invalid (no actual .txt content) and cannot be resent.",
            ),
          );
        }

        const filename = `${configRow.planCode}-${Date.now()}.txt`;
        await ctx.telegram.sendDocument(
          userId,
          {
            source: Buffer.from(configRow.fulfillmentPayload, "utf8"),
            filename,
          },
          {
            caption: buildConfigCaption({
              planTitle,
              planCode: configRow.planCode,
              key1: configRow.key1,
              key2: configRow.key2,
              key3: configRow.key3,
            }),
          },
        );
      }

      await markConfigDelivered({
        configId: configRow._id.toString(),
        attempts: 1,
      });

      await ctx.reply(
        t(
          lang,
          `✅ Config resent to ${userId} for ${planTitle} (${configRow.planCode}).`,
          `✅ Resent ${planTitle} (${configRow.planCode}) to user ${userId}.`,
        ),
      );
    } catch (error) {
      await markConfigDeliveryFailed({
        configId: configRow._id.toString(),
        attempts: 1,
        errorMessage: error?.description || error?.message || error,
      });

      await ctx.reply(
        t(
          lang,
          `❌ Failed to resend config to ${userId}. Error: ${error?.description || error?.message || "Unknown"}`,
          `❌ Could not resend the item to ${userId}: ${error?.description || error?.message || "Unknown"}`,
        ),
      );
    }
  });

  bot.command("plans", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const plans = await getAllPlans({ planType: "digitalpass" });
    if (!plans.length) {
      return ctx.reply(
        t(lang, "❌ No active plans found.", "❌ No active plans found."),
      );
    }

    const lines = plans.map(
      (plan) =>
        `• \`${plan.code}\` | ${plan.title} | \`${formatMoney(plan.priceNum)}\``,
    );

    await ctx.reply(
      t(
        lang,
        `📦 **Active Packages**\n\n${lines.join("\n")}`,
        `📦 **Active plans**\n\n${lines.join("\n")}`,
      ),
      {
        parse_mode: "Markdown",
      },
    );
  });

  bot.command("addlicensekey", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const payload = parseCommandPayload(ctx);
    const firstSpace = payload.indexOf(" ");
    if (!payload || firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /addlicensekey <plan_code> <licensekey_config_string>\nExample: /addlicensekey <plan_code> <fulfillment_payload>",
          "Usage: /addlicensekey <plan_code> <fulfillment_payload>\nExample: /addlicensekey <plan_code> <fulfillment_payload>",
        ),
      );
    }

    const codeRaw = payload.slice(0, firstSpace).trim();
    const licensekeyConfig = payload.slice(firstSpace + 1).trim();

    if (!codeRaw || !licensekeyConfig) {
      return ctx.reply(
        t(
          lang,
          "❌ Plan code and License Key config string are required.",
          "❌ Plan code and License Key payload are required.",
        ),
      );
    }

    const planCode = normalizePlanCode(codeRaw);
    const plan = await getPlanByCode(planCode, { planType: "licensekey" });
    if (!plan) {
      const planCodes = await getAllPlanCodes({ planType: "licensekey" });
      return ctx.reply(
        t(
          lang,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
        ),
      );
    }

    if (!isValidLicenseKeyPayload(licensekeyConfig)) {
      return ctx.reply(
        t(
          lang,
          "❌ License Key config string looks invalid.",
          "❌ The License Key payload appears to be invalid.",
        ),
      );
    }

    await db.Config.create({
      configType: "licensekey",
      planCode,
      fulfillmentPayload: licensekeyConfig,
      isSold: false,
      key1: null,
      key2: null,
      key3: null,
    });

    await ctx.reply(
      t(
        lang,
        `✅ License Key config added for ${plan.title} (${plan.code}).`,
        `✅ Added a License Key item for ${plan.title} (${plan.code}).`,
      ),
    );
  });

  bot.command("addlicensekeybatch", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const payload = parseCommandPayload(ctx);
    const firstSpace = payload.indexOf(" ");
    if (!payload || firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /addlicensekeybatch <plan_code>\\n<licensekey_config_1>\\n<licensekey_config_2>\\n...\\nExample:\\n/addlicensekeybatch <plan_code>\\n<fulfillment_payload>\\n<fulfillment_payload>",
          "Usage: /addlicensekeybatch <plan_code>\\n<payload_1>\\n<payload_2>\\n...\\nExample:\\n/addlicensekeybatch <plan_code>\\n<fulfillment_payload>\\n<fulfillment_payload>",
        ),
      );
    }

    const codeRaw = payload.slice(0, firstSpace).trim();
    const rawConfigs = payload.slice(firstSpace + 1).trim();
    if (!codeRaw || !rawConfigs) {
      return ctx.reply(
        t(
          lang,
          "❌ Plan code and at least one License Key config are required.",
          "❌ Plan code and at least one License Key payload are required.",
        ),
      );
    }

    const planCode = normalizePlanCode(codeRaw);
    const plan = await getPlanByCode(planCode, { planType: "licensekey" });
    if (!plan) {
      const planCodes = await getAllPlanCodes({ planType: "licensekey" });
      return ctx.reply(
        t(
          lang,
          `❌ Invalid plan code.\\nValid plans: ${planCodes.join(", ")}`,
          `❌ Invalid plan code.\\nValid plans: ${planCodes.join(", ")}`,
        ),
      );
    }

    const requestedRows = rawConfigs
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 100);

    if (!requestedRows.length) {
      return ctx.reply(
        t(
          lang,
          "❌ No License Key config lines detected.",
          "❌ No License Key payload lines were found.",
        ),
      );
    }

    const dedupe = new Set();
    const validConfigs = [];
    let invalidCount = 0;
    let duplicateCount = 0;

    for (const row of requestedRows) {
      const normalized = String(row || "").trim();
      if (!normalized) continue;

      if (dedupe.has(normalized)) {
        duplicateCount += 1;
        continue;
      }
      dedupe.add(normalized);

      if (!isValidLicenseKeyPayload(normalized)) {
        invalidCount += 1;
        continue;
      }

      validConfigs.push(normalized);
    }

    if (!validConfigs.length) {
      return ctx.reply(
        t(
          lang,
          "❌ All provided lines are invalid or duplicated License Key configs.",
          "❌ All submitted lines are invalid or duplicates.",
        ),
      );
    }

    await db.Config.insertMany(
      validConfigs.map((fulfillmentPayload) => ({
        configType: "licensekey",
        planCode,
        fulfillmentPayload,
        isSold: false,
        key1: null,
        key2: null,
        key3: null,
      })),
    );

    await ctx.reply(
      t(
        lang,
        `✅ Added ${validConfigs.length} License Key config(s) for ${plan.title} (${plan.code}).${duplicateCount ? ` Duplicates skipped: ${duplicateCount}.` : ""}${invalidCount ? ` Invalid lines skipped: ${invalidCount}.` : ""}`,
        `✅ Added ${validConfigs.length} License Key item(s) for ${plan.title} (${plan.code}).${duplicateCount ? ` Skipped ${duplicateCount} duplicate(s).` : ""}${invalidCount ? ` Skipped ${invalidCount} invalid line(s).` : ""}`,
      ),
    );
  });

  bot.command("rewardlicensekeyconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const payload = parseCommandPayload(ctx);
    const firstSpace = payload.indexOf(" ");
    if (!payload || firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /rewardlicensekeyconfig <plan_code> <licensekey_config_string>\nExample: /rewardlicensekeyconfig <plan_code> <fulfillment_payload>",
          "Usage: /rewardlicensekeyconfig <plan_code> <fulfillment_payload>\nExample: /rewardlicensekeyconfig <plan_code> <fulfillment_payload>",
        ),
      );
    }

    const codeRaw = payload.slice(0, firstSpace).trim();
    const licensekeyConfig = payload.slice(firstSpace + 1).trim();

    if (!codeRaw || !licensekeyConfig) {
      return ctx.reply(
        t(
          lang,
          "❌ Plan code and License Key config string are required.",
          "❌ Plan code and License Key payload are required.",
        ),
      );
    }

    const planCode = normalizePlanCode(codeRaw);
    const plan = await getPlanByCode(planCode, { planType: "licensekey" });
    if (!plan) {
      const planCodes = await getAllPlanCodes({ planType: "licensekey" });
      return ctx.reply(
        t(
          lang,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
          `❌ Invalid plan code.\nValid plans: ${planCodes.join(", ")}`,
        ),
      );
    }

    const result = await addRewardConfig({
      planCode,
      configType: "licensekey",
      fulfillmentPayload: licensekeyConfig,
      key1: null,
      key2: null,
      key3: null,
    });

    if (!result.ok) {
      if (result.code === "PLAN_NOT_FOUND") {
        return ctx.reply(
          t(lang, "❌ Invalid plan code.", "❌ Invalid plan code."),
        );
      }

      if (result.code === "INVALID_CONFIG_FORMAT") {
        return ctx.reply(
          t(
            lang,
            "❌ License Key config string looks invalid.",
            "❌ The License Key payload appears to be invalid.",
          ),
        );
      }

      return ctx.reply(
        t(
          lang,
          "❌ Failed to save License Key reward config.",
          "❌ Could not save the License Key reward.",
        ),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ Added License Key reward config for ${result.plan.title} (${result.plan.code}).`,
        `✅ Added a License Key reward for ${result.plan.title} (${result.plan.code}).`,
      ),
    );
  });

  bot.command("setplanprice", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = (ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const codeRaw = parts[1];
    const priceRaw = parts[2];

    if (!codeRaw || !priceRaw || parts.length !== 3) {
      return ctx.reply(
        t(
          lang,
          "Usage: /setplanprice <plan_code> <price_num>\nExample: /setplanprice <plan_code> 900000",
          "Usage: /setplanprice <plan_code> <price_num>\nExample: /setplanprice <plan_code> <price_num>",
        ),
      );
    }

    if (!/^\d+$/.test(priceRaw)) {
      return ctx.reply(
        t(
          lang,
          "❌ Price must contain digits only.",
          "❌ Price must contain digits only.",
        ),
      );
    }

    const result = await setPlanPrice({
      code: codeRaw,
      priceNum: Number(priceRaw),
      planType: "digitalpass",
    });

    if (!result.ok) {
      if (result.code === "PLAN_NOT_FOUND") {
        return ctx.reply(
          t(
            lang,
            "❌ Plan not found. Use /plans to list available plan codes.",
            "❌ Plan not found. Use /plans to list available plans.",
          ),
        );
      }

      return ctx.reply(
        t(
          lang,
          "❌ Failed to update plan price.",
          "❌ Could not update the plan price.",
        ),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ Updated ${result.plan.title} (${result.plan.code}) price to ${formatMoney(result.plan.priceNum)}.`,
        `✅ Updated ${result.plan.title} (${result.plan.code}) price to ${formatMoney(result.plan.priceNum)}.`,
      ),
    );
  });

  bot.command("addplan", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /addplan <plan_code> <title> | <price_num>\nExample: /addplan <plan_code> <title> | <price_num>",
          "Usage: /addplan <plan_code> <title> | <price_num>\nExample: /addplan <plan_code> <title> | <price_num>",
        ),
      );
    }

    const payload = text.slice(firstSpace + 1).trim();
    const codeSplit = payload.indexOf(" ");
    if (codeSplit === -1) {
      return ctx.reply(
        t(
          lang,
          "❌ Missing title/price.\nUsage: /addplan <plan_code> <title> | <price_num>",
          "❌ Plan title or price is missing.\nUsage: /addplan <plan_code> <title> | <price_num>",
        ),
      );
    }

    const codeRaw = payload.slice(0, codeSplit).trim();
    const detailsRaw = payload.slice(codeSplit + 1).trim();
    const divider = detailsRaw.lastIndexOf("|");

    if (divider === -1) {
      return ctx.reply(
        t(
          lang,
          "❌ Use this format: /addplan <plan_code> <title> | <price_num>",
          "❌ Expected format: /addplan <plan_code> <title> | <price_num>",
        ),
      );
    }

    const title = detailsRaw.slice(0, divider).trim();
    const priceRaw = detailsRaw.slice(divider + 1).trim();

    if (!/^\d+$/.test(priceRaw)) {
      return ctx.reply(
        t(
          lang,
          "❌ Price must contain digits only.",
          "❌ Price must contain digits only.",
        ),
      );
    }

    const result = await upsertPlan({
      code: codeRaw,
      title,
      priceNum: Number(priceRaw),
      planType: "digitalpass",
    });

    if (!result.ok) {
      if (result.code === "INVALID_PLAN_CODE") {
        return ctx.reply(
          t(
            lang,
            "❌ Invalid plan code format.",
            "❌ Invalid plan code format.",
          ),
        );
      }
      if (result.code === "INVALID_PLAN_TITLE") {
        return ctx.reply(
          t(
            lang,
            "❌ Plan title is too short.",
            "❌ Plan title is too short.",
          ),
        );
      }
      if (result.code === "INVALID_PRICE") {
        return ctx.reply(
          t(lang, "❌ Invalid plan price.", "❌ Invalid plan price."),
        );
      }
      if (result.code === "PLAN_CODE_IN_USE_BY_OTHER_TYPE") {
        return ctx.reply(
          t(
            lang,
            "❌ This plan code is already used by another plan type. Use a different code.",
            "❌ This plan code is already used by another plan type. Choose a different code.",
          ),
        );
      }
      return ctx.reply(
        t(lang, "❌ Failed to save plan.", "❌ Failed to save plan."),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ Plan saved: ${result.plan.title} (${result.plan.code}) | ${formatMoney(result.plan.priceNum)}`,
        `✅ Plan saved: ${result.plan.title} (${result.plan.code}) | ${formatMoney(result.plan.priceNum)}`,
      ),
    );
  });

  bot.command("removeplan", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const codeRaw = parts[1];

    if (!codeRaw || parts.length !== 2) {
      return ctx.reply(
        t(
          lang,
          "Usage: /removeplan <plan_code>\nExample: /removeplan <plan_code>",
          "Usage: /removeplan <plan_code>\nExample: /removeplan <plan_code>",
        ),
      );
    }

    const result = await removePlan({ code: codeRaw, planType: "digitalpass" });
    if (!result.ok) {
      if (result.code === "PLAN_NOT_FOUND") {
        return ctx.reply(
          t(
            lang,
            "❌ Plan not found or already removed.",
            "❌ Plan not found or already deleted.",
          ),
        );
      }
      return ctx.reply(
        t(lang, "❌ Failed to remove plan.", "❌ Failed to remove plan."),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ Plan removed: ${result.plan.title} (${result.plan.code}). It is now hidden from sales and admin plan lists.`,
        `✅ Plan removed: ${result.plan.title} (${result.plan.code}). This plan no longer appears in sales or the admin list.`,
      ),
    );
  });

  bot.command("licensekeyplans", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);
    const plans = await getAllPlans({ planType: "licensekey" });
    if (!plans.length) {
      return ctx.reply(
        t(lang, "❌ No active plans found.", "❌ No active plans found."),
      );
    }

    const lines = plans.map(
      (plan) =>
        `• \`${plan.code}\` | ${plan.title} | \`${formatMoney(plan.priceNum)}\``,
    );

    await ctx.reply(
      t(
        lang,
        `🚀 **License Key Plan List**\n\n${lines.join("\n")}`,
        `🚀 **License Key plans**\n\n${lines.join("\n")}`,
      ),
      { parse_mode: "Markdown" },
    );
  });

  bot.command("setlicensekeyplanprice", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);
    const text = (ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const codeRaw = parts[1];
    const priceRaw = parts[2];

    if (!codeRaw || !priceRaw || parts.length !== 3) {
      return ctx.reply(
        t(
          lang,
          "Usage: /setlicensekeyplanprice <plan_code> <price_num>",
          "Usage: /setlicensekeyplanprice <plan_code> <price_num>",
        ),
      );
    }

    const result = await setPlanPrice({
      code: codeRaw,
      priceNum: Number(priceRaw),
      planType: "licensekey",
    });

    if (!result.ok) {
      if (result.code === "PLAN_CODE_IN_USE_BY_OTHER_TYPE") {
        return ctx.reply(
          t(
            lang,
            "❌ This plan code is already used by Digital Pass plans. Use a different License Key code.",
            "❌ This code is already used by a Digital Pass plan. Choose another License Key plan code.",
          ),
        );
      }
      return ctx.reply(
        t(
          lang,
          "❌ Failed to update License Key plan price.",
          "❌ Could not update the License Key plan price.",
        ),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ License Key plan price updated: ${result.plan.title} (${result.plan.code}) -> ${formatMoney(result.plan.priceNum)}.`,
        `✅ License Key plan price updated: ${result.plan.title} (${result.plan.code}) -> ${formatMoney(result.plan.priceNum)}.`,
      ),
    );
  });

  bot.command("addlicensekeyplan", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);
    const text = String(ctx.message.text || "").trim();
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /addlicensekeyplan <plan_code> <title> | <price_num>",
          "Usage: /addlicensekeyplan <plan_code> <title> | <price_num>",
        ),
      );
    }

    const payload = text.slice(firstSpace + 1).trim();
    const codeSplit = payload.indexOf(" ");
    if (codeSplit === -1) {
      return ctx.reply(
        t(lang, "❌ Missing title/price.", "❌ Missing title/price."),
      );
    }

    const codeRaw = payload.slice(0, codeSplit).trim();
    const detailsRaw = payload.slice(codeSplit + 1).trim();
    const divider = detailsRaw.lastIndexOf("|");
    if (divider === -1) {
      return ctx.reply(
        t(
          lang,
          "❌ Use this format: /addlicensekeyplan <plan_code> <title> | <price_num>",
          "❌ Expected format: /addlicensekeyplan <plan_code> <title> | <price_num>",
        ),
      );
    }

    const title = detailsRaw.slice(0, divider).trim();
    const priceRaw = detailsRaw.slice(divider + 1).trim();

    const result = await upsertPlan({
      code: codeRaw,
      title,
      priceNum: Number(priceRaw),
      planType: "licensekey",
    });

    if (!result.ok) {
      return ctx.reply(
        t(
          lang,
          "❌ Failed to save License Key plan.",
          "❌ Could not save the License Key plan.",
        ),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ License Key plan saved: ${result.plan.title} (${result.plan.code}) | ${formatMoney(result.plan.priceNum)}`,
        `✅ License Key plan saved: ${result.plan.title} (${result.plan.code}) | ${formatMoney(result.plan.priceNum)}`,
      ),
    );
  });

  bot.command("removelicensekeyplan", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);
    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const codeRaw = parts[1];

    if (!codeRaw || parts.length !== 2) {
      return ctx.reply(
        t(
          lang,
          "Usage: /removelicensekeyplan <plan_code>",
          "Usage: /removelicensekeyplan <plan_code>",
        ),
      );
    }

    const result = await removePlan({ code: codeRaw, planType: "licensekey" });
    if (!result.ok) {
      return ctx.reply(
        t(
          lang,
          "❌ Failed to remove License Key plan.",
          "❌ Could not remove the License Key plan.",
        ),
      );
    }

    await ctx.reply(
      t(
        lang,
        `✅ License Key plan removed: ${result.plan.title} (${result.plan.code})`,
        `✅ License Key plan removed: ${result.plan.title} (${result.plan.code}).`,
      ),
    );
  });

  bot.command("deleteconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const configId = parts[1];

    if (!configId || parts.length !== 2) {
      return ctx.reply(
        t(
          lang,
          "Usage: /deleteconfig <item_id>\nExample: /deleteconfig <item_id>",
          "Usage: /deleteconfig <item_id>\nExample: /deleteconfig <item_id>",
        ),
      );
    }

    if (!/^[a-f\d]{24}$/i.test(configId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid config ID format.",
          "❌ Invalid item ID format.",
        ),
      );
    }

    const configRow = await db.Config.findById(configId).lean();
    if (!configRow) {
      return ctx.reply(t(lang, "❌ Config not found.", "❌ Item not found."));
    }

    if (configRow.isSold) {
      return ctx.reply(
        t(
          lang,
          "❌ Sold configs cannot be deleted.",
          "❌ Sold items cannot be deleted.",
        ),
      );
    }

    await db.Config.deleteOne({ _id: configId, isSold: false });

    await ctx.reply(
      t(
        lang,
        `✅ Config deleted: ${configId}`,
        `✅ Item deleted: ${configId}`,
      ),
    );
  });

  bot.command("listbadconfigs", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const limitRaw = parts[1];
    const limit = limitRaw && /^\d+$/.test(limitRaw) ? Number(limitRaw) : 20;

    const rows = await collectInvalidConfigs({ limit, includeSold: false });
    if (!rows.length) {
      return ctx.reply(
        t(
          lang,
          "✅ No invalid unsold config rows found.",
          "✅ No invalid unsold items were found.",
        ),
      );
    }

    const lines = rows.map(
      (row) =>
        `• \`${row._id.toString()}\` | \`${row.planCode}\` | len=${String(row.fulfillmentPayload || "").length} | ${formatDateTimeUTC(row.createdAt)}`,
    );

    await ctx.reply(
      t(
        lang,
        `⚠️ **Invalid Config Rows (latest ${rows.length})**\n\n${lines.join("\n")}\n\nUse:\n\`/purgebadconfigs CONFIRM\``,
        `⚠️ **Invalid items (latest ${rows.length})**\n\n${lines.join("\n")}\n\nTo delete:\n\`/purgebadconfigs CONFIRM\``,
      ),
      { parse_mode: "Markdown" },
    );
  });

  bot.command("purgebadconfigs", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = String(ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const confirmToken = parts[1];

    if (confirmToken !== "CONFIRM") {
      return ctx.reply(
        t(
          lang,
          "Usage: /purgebadconfigs CONFIRM",
          "Usage: /purgebadconfigs CONFIRM",
        ),
      );
    }

    const rows = await collectInvalidConfigs({
      limit: 100,
      includeSold: false,
    });
    if (!rows.length) {
      return ctx.reply(
        t(
          lang,
          "✅ No invalid unsold config rows to delete.",
          "✅ No invalid unsold items are available for deletion.",
        ),
      );
    }

    const ids = rows.map((row) => row._id);
    const deleteResult = await db.Config.deleteMany({
      _id: { $in: ids },
      isSold: false,
    });

    await ctx.reply(
      t(
        lang,
        `✅ Purge completed. Deleted: ${deleteResult.deletedCount}`,
        `✅ Cleanup complete. Items deleted: ${deleteResult.deletedCount}`,
      ),
    );
  });

  bot.command("charge", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = (ctx.message.text || "").trim();
    const parts = text.split(/\s+/);
    const targetId = parts[1];
    const amountRaw = parts[2];

    if (!targetId || !amountRaw || parts.length !== 3) {
      return ctx.reply(
        t(
          lang,
          "Use: /charge <user_id> <amount>\nAmount must be numeric and between 50000 and 1000000000.",
          "Usage: /charge <user_id> <amount>\nAmount must be numeric and between 50,000 and 1,000,000,000.",
        ),
      );
    }

    if (!/^\d+$/.test(targetId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    if (!/^\d+$/.test(amountRaw)) {
      return ctx.reply(
        t(
          lang,
          "❌ Amount must contain digits only.",
          "❌ Amount must contain digits only.",
        ),
      );
    }

    const amount = Number(amountRaw);
    if (!Number.isSafeInteger(amount)) {
      return ctx.reply(
        t(lang, "❌ Amount is not a valid integer.", "❌ Invalid amount."),
      );
    }

    if (amount < 50000 || amount > 1000000000) {
      return ctx.reply(
        t(
          lang,
          "❌ Amount must be between 50000 and 1000000000.",
          "❌ Amount must be between 50,000 and 1,000,000,000.",
        ),
      );
    }

    const targetUser = await db.User.findOne({ userId: targetId }).lean();
    if (!targetUser) {
      return ctx.reply(
        t(lang, "❌ User not found.", "❌ No user was found with this ID."),
      );
    }

    await db.User.findOneAndUpdate(
      { userId: targetId },
      { $inc: { balance: amount } },
      { returnDocument: "after" },
    );

    await db.Transaction.create({
      userId: targetId,
      amount,
      type: "IN",
      description: "Manual Admin Charge",
    });

    // Confirm to admin immediately; user notification should not block command speed.
    await ctx.reply(
      t(
        lang,
        `✅ Wallet ${targetId} was credited by ${formatMoney(amount)}.`,
        `✅ Wallet ${targetId} was credited by ${formatMoney(amount)}.`,
      ),
    );

    ctx.telegram
      .sendMessage(targetId, `💳 Your wallet was credited by ${formatMoney(amount)}.`)
      .catch((err) => {
        console.error("charge notify error:", err?.message || err);
      });
  });

  bot.command("notifyuser", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const payload = parseCommandPayload(ctx);
    const firstSpace = payload.indexOf(" ");

    if (!payload || firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /notifyuser <user_id> <message>\nExample: /notifyuser <user_id> Your config is ready.",
          "Usage: /notifyuser <user_id> <message>\nExample: /notifyuser <user_id> Your item is ready.",
        ),
      );
    }

    const userId = payload.slice(0, firstSpace).trim();
    const message = payload.slice(firstSpace + 1).trim();

    if (!/^\d+$/.test(userId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    if (message.length < 2) {
      return ctx.reply(
        t(lang, "❌ Message is too short.", "❌ Message is too short."),
      );
    }

    const isValidMessageLength = await validateNotifyMessageLength({
      ctx,
      lang,
      message,
    });
    if (!isValidMessageLength) return;

    try {
      await ctx.telegram.sendMessage(userId, message);
      await ctx.reply(
        t(
          lang,
          `✅ Notification sent to ${userId}.`,
          `✅ Message sent to ${userId}.`,
        ),
      );
    } catch (error) {
      await ctx.reply(
        t(
          lang,
          `❌ Failed to send message to ${userId}. Error: ${error?.description || error?.message || "Unknown"}`,
          `❌ Could not send a message to ${userId}: ${error?.description || error?.message || "Unknown"}`,
        ),
      );
    }
  });

  bot.command("notifyall", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const payload = parseCommandPayload(ctx);
    const confirmPrefix = "CONFIRM ";
    if (!payload || !payload.startsWith(confirmPrefix)) {
      return ctx.reply(
        t(
          lang,
          "Usage: /notifyall CONFIRM <message>\nExample: /notifyall CONFIRM New discount is live for 24h.",
          "Usage: /notifyall CONFIRM <message>\nExample: /notifyall CONFIRM A new promotion is available for 24 hours.",
        ),
      );
    }

    const message = payload.slice(confirmPrefix.length).trim();
    if (!message) {
      return ctx.reply(
        t(lang, "❌ Message is required.", "❌ Message is required."),
      );
    }

    const isValidMessageLength = await validateNotifyMessageLength({
      ctx,
      lang,
      message,
    });
    if (!isValidMessageLength) return;

    const userIds = await db.User.distinct("userId", {
      userId: { $exists: true, $ne: null },
    });

    await sendBroadcastMessages({
      ctx,
      userIds,
      message,
      lang,
      audienceLabel: t(lang, "all", "all"),
    });
  });

  bot.command("notifyactive", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const payload = parseCommandPayload(ctx);
    const confirmPrefix = "CONFIRM ";
    if (!payload || !payload.startsWith(confirmPrefix)) {
      return ctx.reply(
        t(
          lang,
          "Usage: /notifyactive CONFIRM <days> <message>\nExample: /notifyactive CONFIRM 30 Thank you for being with us.",
          "Usage: /notifyactive CONFIRM <days> <message>\nExample: /notifyactive CONFIRM 30 Thank you for your continued support.",
        ),
      );
    }

    const confirmedPayload = payload.slice(confirmPrefix.length).trim();
    if (!confirmedPayload) {
      return ctx.reply(
        t(
          lang,
          "❌ Missing days/message after CONFIRM.",
          "❌ Days and message must follow CONFIRM.",
        ),
      );
    }

    const parts = confirmedPayload.split(/\s+/);
    const daysRaw = parts[0];
    if (!/^\d+$/.test(daysRaw)) {
      return ctx.reply(
        t(
          lang,
          "❌ Days must be a number.\nUsage: /notifyactive CONFIRM <days> <message>",
          "❌ Days must be numeric.\nUsage: /notifyactive CONFIRM <days> <message>",
        ),
      );
    }

    const days = Number(daysRaw);
    const message = confirmedPayload.slice(daysRaw.length).trim();

    if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
      return ctx.reply(
        t(
          lang,
          "❌ Days must be between 1 and 365.",
          "❌ Days must be between 1 and 365.",
        ),
      );
    }

    if (!message) {
      return ctx.reply(
        t(lang, "❌ Message is required.", "❌ Message is required."),
      );
    }

    const isValidMessageLength = await validateNotifyMessageLength({
      ctx,
      lang,
      message,
    });
    if (!isValidMessageLength) return;

    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const userIds = await db.Transaction.distinct("userId", {
      userId: { $exists: true, $ne: null },
      date: { $gte: since },
    });

    await sendBroadcastMessages({
      ctx,
      userIds,
      message,
      lang,
      audienceLabel: t(lang, `active (${days}d)`, `active (${days}d)`),
    });
  });

  bot.action(/^approve_req_(.+)$/, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admin only.");
    const lang = langOf(ctx);

    const requestId = ctx.match[1];
    const reviewedBy = ctx.from?.id?.toString();

    const result = await approveTopupRequest({ requestId, reviewedBy });
    if (!result.ok) {
      if (result.code === WALLET_ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED) {
        return ctx.answerCbQuery(
          t(lang, "Already processed.", "Already processed."),
        );
      }

      if (result.error) {
        console.error("approve_req error:", result.error);
      }

      return ctx.answerCbQuery(
        t(lang, "Failed to approve top-up.", "Could not approve the top-up."),
      );
    }

    const amountText = formatMoney(result.request.amount);
    await ctx.answerCbQuery(t(lang, "Approved.", "Approved."));
    await safeEditCallbackSummary(
      ctx,
      t(
        lang,
        `✅ **Approved!**\nRequest: \`${result.request._id.toString()}\`\nUser: \`${result.request.userId}\`\nCredited: \`${amountText}\`.`,
        `✅ **Approved!**\nRequest: \`${result.request._id.toString()}\`\nUser: \`${result.request.userId}\`\nCredited: \`${amountText}\`.`,
      ),
      { parse_mode: "Markdown" },
    );

    await ctx.telegram.sendMessage(
      result.request.userId,
      `🎉 **Your wallet has been topped up!**\n💰 Amount: ${amountText}\n💳 New balance: ${money(result.user.balance)}`,
      { parse_mode: "Markdown" },
    );
  });

  bot.action(/^reject_req_(.+)$/, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admin only.");
    const lang = langOf(ctx);

    const requestId = ctx.match[1];
    const reviewedBy = ctx.from?.id?.toString();

    const result = await rejectTopupRequest({ requestId, reviewedBy });
    if (!result.ok) {
      if (result.code === WALLET_ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED) {
        return ctx.answerCbQuery(
          t(lang, "Already processed.", "Already processed."),
        );
      }

      if (result.error) {
        console.error("reject_req error:", result.error);
      }

      return ctx.answerCbQuery(
        t(lang, "Failed to reject.", "Could not reject the request."),
      );
    }

    await safeEditCallbackSummary(
      ctx,
      t(
        lang,
        `❌ **Receipt Rejected**\nRequest: \`${result.request._id.toString()}\`\nUser: \`${result.request.userId}\``,
        `❌ **Receipt rejected**\nRequest: \`${result.request._id.toString()}\`\nUser: \`${result.request.userId}\``,
      ),
      { parse_mode: "Markdown" },
    );
    await ctx.answerCbQuery(t(lang, "Rejected.", "Rejected."));

    await ctx.telegram.sendMessage(
      result.request.userId,
      "❌ Your receipt was rejected by an admin. Please contact support.",
    );
  });

  bot.command("stats", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);
    await ctx.reply(await buildStatsText(lang), {
      parse_mode: "Markdown",
    });
  });

  bot.command("inventory", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = ctx.message.text || "";
    const planCode = normalizePlanCode(text.split(" ")[1]);
    const result = await buildInventoryText(planCode, lang);

    await ctx.reply(
      result.text,
      result.markdown ? { parse_mode: "Markdown" } : {},
    );
  });

  bot.command("ban", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = ctx.message.text || "";
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /ban <user_id>\n\nExample: /ban <user_id>",
          "Usage: /ban <user_id>\n\nExample: /ban <user_id>",
        ),
      );
    }

    const userId = text.slice(firstSpace + 1).trim();
    if (!/^\d+$/.test(userId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    await banUser(userId);
    await ctx.reply(
      t(
        lang,
        `✅ User \`${userId}\` has been banned.`,
        `✅ User \`${userId}\` was banned.`,
      ),
      {
        parse_mode: "Markdown",
      },
    );
  });

  bot.command("unban", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const text = ctx.message.text || "";
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply(
        t(
          lang,
          "Usage: /unban <user_id>\n\nExample: /unban <user_id>",
          "Usage: /unban <user_id>\n\nExample: /unban <user_id>",
        ),
      );
    }

    const userId = text.slice(firstSpace + 1).trim();
    if (!/^\d+$/.test(userId)) {
      return ctx.reply(
        t(
          lang,
          "❌ Invalid user ID format.",
          "❌ Invalid user ID format.",
        ),
      );
    }

    await unbanUser(userId);
    await ctx.reply(
      t(
        lang,
        `✅ User \`${userId}\` has been unbanned.`,
        `✅ User \`${userId}\` was unbanned.`,
      ),
      {
        parse_mode: "Markdown",
      },
    );
  });

  bot.command("banned", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const users = await listBannedUsers(30);
    if (!users.length) {
      return ctx.reply(
        t(lang, "✅ No banned users.", "✅ No banned users."),
      );
    }

    const lines = users.map((item) => {
      const reason = escapeMarkdown(
        item.reason || t(lang, "No reason", "No reason"),
      );
      return `• \`${item.userId}\` | ${reason}`;
    });

    await ctx.reply(
      t(
        lang,
        `🚫 **Banned Users (latest ${users.length})**\n\n${lines.join("\n")}`,
        `🚫 **Banned users (latest ${users.length})**\n\n${lines.join("\n")}`,
      ),
      {
        parse_mode: "Markdown",
      },
    );
  });

  bot.command("pending", async (ctx) => {
    if (!isAdminChat(ctx)) return;
    const lang = langOf(ctx);

    const pendingOrders = await listSubmittedTopupRequests(30);

    if (!pendingOrders.length) {
      return ctx.reply(
        t(
          lang,
          "✅ No pending wallet top-up orders.",
          "✅ No pending wallet top-ups were found.",
        ),
      );
    }

    const lines = pendingOrders.map((item) => {
      const requestId = String(item._id || "");
      const shortRequestId = requestId ? requestId.slice(-6) : "-";
      const statusLabel =
        item.status === "submitted"
          ? "Pending review"
          : item.status || "Unknown";
      const createdAt = formatDateTimeUTC(item.createdAt);
      return `• #${shortRequestId} | \`${item.userId}\` | ${money(item.amount)} | ${statusLabel} | ${createdAt}`;
    });

    await ctx.reply(
      t(
        lang,
        `🧾 **Pending Top-ups (latest ${pendingOrders.length})**\n\n${lines.join("\n")}`,
        `🧾 **Pending wallet top-ups (latest ${pendingOrders.length})**\n\n${lines.join("\n")}`,
      ),
      { parse_mode: "Markdown" },
    );
  });
};
