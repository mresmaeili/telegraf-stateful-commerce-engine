const config = require("../../../config");
const kb = require("../../keyboards/keyboards");
const { formatMoney, formatDateISO } = require("../../utils/formatters");
const {
  getUserById,
  getUserPurchasedConfigs,
  getPurchasedConfigByIdForUser,
} = require("../../services/userService");
const {
  getRewardSettings,
  getTodayPurchaseTotal,
} = require("../../services/rewardService");
const { Markup } = require("telegraf");
const { getAdminLang } = require("../admin/langState");

module.exports = (bot) => {
  const safeRenderMenuTransition = async (
    ctx,
    text,
    followUpKeyboard = null,
  ) => {
    const isCaptionMessage = Boolean(
      ctx.callbackQuery?.message?.photo ||
      ctx.callbackQuery?.message?.document ||
      ctx.callbackQuery?.message?.video ||
      ctx.callbackQuery?.message?.animation,
    );

    try {
      if (isCaptionMessage) {
        await ctx.editMessageCaption(text);
      } else {
        await ctx.editMessageText(text);
      }

      if (followUpKeyboard) {
        await ctx.reply(text, { reply_markup: followUpKeyboard.reply_markup });
      }

      return true;
    } catch (error) {
      const description = error?.description || error?.message || "";
      if (
        String(description).includes(
          "there is no text in the message to edit",
        ) ||
        String(description).includes("message is not modified")
      ) {
        if (followUpKeyboard) {
          await ctx.reply(text, {
            reply_markup: followUpKeyboard.reply_markup,
          });
        } else {
          await ctx.reply(text);
        }
        return false;
      }

      throw error;
    }
  };

  const buildConfigCaption = ({
    configType,
    planCode,
    fulfillmentPayload,
    key1,
    key2,
    key3,
  }) => {
    let username = key1 || null;
    let password = key2 || null;
    let secret = key3 || null;

    // Legacy fallback for old records stored as <key_1>/<key_2>/<key_3> string.
    if (!username || !password || !secret) {
      const parts = String(fulfillmentPayload || "")
        .split("/")
        .map((item) => item.trim())
        .filter(Boolean);
      if (parts.length === 3) {
        [username, password, secret] = parts;
      }
    }

    const configTitle =
      String(configType || "digitalpass").toLowerCase() === "licensekey"
        ? "🚀 License Key Config"
        : "🎫 Digital Pass Config";
    const lines = [configTitle, `Plan Code: ${planCode || "N/A"}`];

    if (username && password && secret) {
      lines.push(
        "",
        "Credentials:",
        `Username: ${username}`,
        `Password: ${password}`,
        `Secret: ${secret}`,
      );
    } else {
      lines.push(
        "",
        "Config Info:",
        "Credentials are included in the attached file.",
      );
    }

    return lines.join("\n");
  };

  const buildPurchaseHistoryKeyboard = (purchases) => {
    const rows = purchases.map((purchase, index) => [
      Markup.button.callback(
        `📥 Download purchase ${index + 1}`,
        `download_purchase_${purchase._id.toString()}`,
      ),
    ]);

    rows.push([Markup.button.callback("⬅ Back to account", "back_to_account")]);
    return Markup.inlineKeyboard(rows);
  };

  const isAdminContext = (ctx) => {
    const chatId = ctx.chat?.id?.toString();
    const userId = ctx.from?.id?.toString();
    return (
      chatId === config.ADMIN_GROUP_ID ||
      (userId && config.ADMIN_USER_IDS.includes(userId))
    );
  };

  const buildDailyRewardStatusText = async (userId, opts = {}) => {
    const [settings, todaySpend] = await Promise.all([
      getRewardSettings(),
      getTodayPurchaseTotal(userId),
    ]);

    const dailyLimit = Number(settings?.dailyPurchaseLimit || 0);
    const enabled = Boolean(settings?.enabled) && dailyLimit > 0;
    const currentSpend = Number(todaySpend || 0);
    const remaining = Math.max(0, dailyLimit - currentSpend);
    const rewardMessage = String(settings?.rewardMessage || "").trim();

    // Get the gigabyte amount from the current reward plan title
    let gigLabel = "-";
    try {
      if (settings?.rewardConfigType && settings.enabled) {
        const rewardType = settings.rewardConfigType;
        const db = require("../../../database");
        const { getPlanByCode } = require("../../services/planService");
        const rewardConfig = await db.RewardConfig.findOne({
          isClaimed: false,
          configType: rewardType,
        })
          .sort({ createdAt: -1 })
          .lean();
        if (rewardConfig && rewardConfig.planCode) {
          const plan = await getPlanByCode(rewardConfig.planCode, {
            planType: rewardType,
          });
          if (plan && plan.title) {
            gigLabel = plan.title;
          }
        }
      }
    } catch (e) {}

    // Multi-claim logic
    let canClaim = false;
    let claimsToday = 0;
    let maxClaims = 0;
    if (enabled && currentSpend >= dailyLimit) {
      const db = require("../../../database");
      const { getUtcDayBounds } = require("../../services/rewardService");
      const { dateKey } = getUtcDayBounds();
      claimsToday = await db.RewardClaim.countDocuments({
        userId: String(userId),
        dateKey,
      });
      maxClaims = Math.floor(currentSpend / dailyLimit);
      if (claimsToday < maxClaims) {
        canClaim = true;
      }
    }

    const lines = [
      "🎁 **Daily reward status**",
      "",
      `Status: ${enabled ? "Enabled" : "Disabled"}`,
      `Reward item: ${gigLabel}`,
      `Daily purchase threshold: ${formatMoney(dailyLimit)}`,
      `Today's purchase total: ${formatMoney(currentSpend)}`,
    ];

    if (enabled) {
      lines.push(`Remaining until reward: ${formatMoney(remaining)}`);
    } else {
      lines.push("Daily rewards are currently disabled by an admin.");
    }

    if (rewardMessage) {
      lines.push("", `Reward message: ${rewardMessage}`);
    }

    lines.push(
      "",
      "Eligibility: today's purchase total must reach the configured threshold.",
    );

    if (enabled && currentSpend >= dailyLimit) {
      if (canClaim) {
        lines.push(
          `\n🎉 You are eligible for a reward! (${maxClaims - claimsToday} claim(s) remaining)`,
        );
      } else {
        lines.push(
          `\n✅ You have claimed all ${maxClaims} reward(s) for today.`,
        );
      }
    }

    return { text: lines.join("\n"), canClaim };
  };

  const dailyRewardMenu = (canClaim = false) => {
    if (canClaim) {
      return kb.claimDailyRewardBtn();
    }
    return Markup.inlineKeyboard([
      [Markup.button.callback("🔄 Refresh", "refresh_daily_reward_status")],
      [Markup.button.callback("🏠 Main menu", "back_main_menu")],
    ]);
  };

  bot.action("back_main_menu", async (ctx) => {
    await ctx.answerCbQuery();
    await safeRenderMenuTransition(
      ctx,
      isAdminContext(ctx)
        ? "🏠 Back to the main menu."
        : "🏠 Back to the main menu",
      isAdminContext(ctx)
        ? await kb.adminMainMenu(getAdminLang(ctx.chat.id))
        : await kb.mainMenu(),
    );
  });

  bot.hears("🖥 My Account", async (ctx) => {
    const user = await getUserById(ctx.from.id.toString());
    const balance = formatMoney(user?.balance || 0);

    const msg = await ctx.reply(
      `🖥 **My Account**\n\nUser ID: \`${ctx.from.id}\`\nWallet balance: \`${balance}\``,
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("📥 Purchase history", "purchase_history")],
          [Markup.button.callback("🏠 Main menu", "back_main_menu")],
        ]),
      },
    );
  });

  bot.hears("🔗 Setup Guide", async (ctx) => {
    await ctx.reply(
      "🔗 **Setup Guide**\n1) Purchase a plan.\n2) Receive your fulfillment payload.\n3) Import the payload into the supported application.\n4) Follow the provider's setup instructions.",
      { parse_mode: "Markdown" },
    );
  });

  // Daily gift - Show daily reward status
  bot.hears("🎁 Daily Rewards", async (ctx) => {
    try {
      const userId = String(ctx.from?.id || "");
      const { text, canClaim } = await buildDailyRewardStatusText(userId);
      await ctx.reply(text, {
        parse_mode: "Markdown",
        ...dailyRewardMenu(canClaim),
      });
    } catch (error) {
      console.error("[daily gift] Error:", error);
      await ctx.reply("❌ An internal error occurred. Please try again.");
    }
  });

  bot.action("refresh_daily_reward_status", async (ctx) => {
    await ctx.answerCbQuery("Updated");
    const userId = String(ctx.from?.id || "");
    const { text, canClaim } = await buildDailyRewardStatusText(userId);
    try {
      await ctx.editMessageText(text, {
        parse_mode: "Markdown",
        ...dailyRewardMenu(canClaim),
      });
    } catch (error) {
      const description = String(error?.description || error?.message || "");
      if (description.includes("message is not modified")) {
        return;
      }
      await ctx.reply(text, {
        parse_mode: "Markdown",
        ...dailyRewardMenu(canClaim),
      });
    }
  });

  // Handler for claiming daily reward
  const {
    evaluateDailyReward,
    markRewardConfigDelivered,
    markRewardConfigDeliveryFailed,
  } = require("../../services/rewardService");
  bot.action("claim_daily_reward", async (ctx) => {
    const userId = String(ctx.from?.id || "");
    await ctx.answerCbQuery("Checking eligibility and sending reward...");
    try {
      const result = await evaluateDailyReward({ userId });
      if (!result.ok) {
        return ctx.reply(
          "❌ Could not check reward eligibility. Please try again or contact support.",
          kb.backToCustomerMenu(),
        );
      }
      if (!result.granted) {
        let msg = "❌ You are not eligible for a reward.";
        if (result.reason === "ALREADY_CLAIMED") {
          msg = `✅ You have claimed all ${result.maxClaims} reward(s) for today.`;
        }
        if (result.reason === "NO_REWARD_CONFIG")
          msg =
            "❌ No reward items are available. Please try again later.";
        if (result.reason === "BELOW_LIMIT")
          msg = "❌ Your purchase total has not reached the threshold.";
        if (result.reason === "DISABLED") msg = "❌ Daily rewards are disabled.";
        return ctx.reply(msg, kb.backToCustomerMenu());
      }

      // Deliver reward config
      const rewardConfigType = String(
        result.rewardConfig.configType || "digitalpass",
      ).toLowerCase();
      const rewardPlanTitle =
        result.plan?.title || result.rewardConfig.planCode;
      const rewardFilename = `${result.rewardConfig.planCode}-${Date.now()}-reward.${rewardConfigType === "licensekey" ? "txt" : "digitalpass"}`;
      let delivered = false;
      let attempts = 0;
      let lastError = null;
      try {
        if (rewardConfigType === "licensekey") {
          await ctx.reply(
            `🚀 License Key Config (${rewardPlanTitle})\n\n${String(result.rewardConfig.fulfillmentPayload || "").trim()}`,
          );
          delivered = true;
        } else {
          await ctx.replyWithDocument(
            {
              source: Buffer.from(result.rewardConfig.fulfillmentPayload, "utf8"),
              filename: rewardFilename,
            },
            {
              caption: `🎁 Daily reward | ${rewardPlanTitle}`,
            },
          );
          delivered = true;
        }
      } catch (err) {
        lastError = err;
      }
      attempts = 1;
      if (delivered) {
        await markRewardConfigDelivered({
          configId: result.rewardConfig._id,
          attempts,
        });
        await ctx.reply("🎉 Reward delivered successfully!", kb.backToCustomerMenu());
      } else {
        await markRewardConfigDeliveryFailed({
          configId: result.rewardConfig._id,
          attempts,
          errorMessage: lastError?.message || lastError,
        });
        await ctx.reply(
          "⚠️ Reward delivery failed. Please contact support.",
          kb.backToCustomerMenu(),
        );
      }
    } catch (err) {
      console.error("claim_daily_reward error:", err);
      await ctx.reply(
        "❌ Reward delivery failed. Please try again or contact support.",
        kb.backToCustomerMenu(),
      );
    }
  });

  // Purchase History Handler
  bot.action("purchase_history", async (ctx) => {
    try {
      await ctx.answerCbQuery();
      const userId = ctx.from.id.toString();
      const purchases = await getUserPurchasedConfigs(userId, 5);

      if (!purchases.length) {
        return await ctx.editMessageText(
          "📥 **Purchase history**\n\nYou have no purchases yet.",
          {
            parse_mode: "Markdown",
            ...Markup.inlineKeyboard([
              [Markup.button.callback("⬅ Back to account", "back_to_account")],
            ]),
          },
        );
      }

      const purchaseText = purchases
        .map((purchase, idx) => {
          const date = purchase.soldDate
            ? formatDateISO(purchase.soldDate)
            : "Unknown";
          const status =
            purchase.deliveryStatus === "delivered"
              ? "✅ Delivered"
              : purchase.deliveryStatus === "failed"
                ? "❌ Failed"
                : "⏳ Pending";
          return `${idx + 1}. \`${purchase.planCode || "Unknown"}\` | ${date} | ${status}`;
        })
        .join("\n");

      await ctx.editMessageText(
        `📥 **Purchase history**\n\n${purchaseText}\n\n💡 Showing the latest 5 purchases. Use a button below to download an item.`,
        {
          parse_mode: "Markdown",
          ...buildPurchaseHistoryKeyboard(purchases),
        },
      );
    } catch (err) {
      console.error("purchase_history error:", err);
      await ctx.answerCbQuery("Could not load purchase history.");
    }
  });

  bot.action(/^download_purchase_(.+)$/, async (ctx) => {
    try {
      await ctx.answerCbQuery("Preparing your item...");

      const userId = ctx.from.id.toString();
      const configId = ctx.match[1];
      const purchasedConfig = await getPurchasedConfigByIdForUser({
        userId,
        configId,
      });

      if (!purchasedConfig) {
        return ctx.reply(
          "❌ This purchase was not found or does not belong to your account.",
          kb.backToCustomerMenu(),
        );
      }

      const safePlanCode = (purchasedConfig.planCode || "config").replace(
        /[^a-zA-Z0-9_-]/g,
        "_",
      );
      const configType = String(
        purchasedConfig.configType || "digitalpass",
      ).toLowerCase();

      if (configType === "licensekey") {
        await ctx.reply(
          `🚀 License Key Config (${purchasedConfig.planCode || "N/A"})\n\n${String(purchasedConfig.fulfillmentPayload || "").trim()}`,
        );
      } else {
        const filename = `${safePlanCode}-${purchasedConfig._id.toString()}.txt`;
        await ctx.replyWithDocument(
          {
            source: Buffer.from(purchasedConfig.fulfillmentPayload, "utf8"),
            filename,
          },
          {
            caption: buildConfigCaption({
              configType,
              planCode: purchasedConfig.planCode,
              fulfillmentPayload: purchasedConfig.fulfillmentPayload,
              key1: purchasedConfig.key1,
              key2: purchasedConfig.key2,
              key3: purchasedConfig.key3,
            }),
          },
        );
      }
    } catch (err) {
      console.error("download_purchase error:", err);
      await ctx.reply(
        "❌ Could not deliver the item. Please try again or contact support.",
        kb.backToCustomerMenu(),
      );
    }
  });

  bot.action("back_to_account", async (ctx) => {
    try {
      await ctx.answerCbQuery();
      const user = await getUserById(ctx.from.id.toString());
      const balance = formatMoney(user?.balance || 0);

      await ctx.editMessageText(
        `🖥 **My Account**\n\nUser ID: \`${ctx.from.id}\`\nWallet balance: \`${balance}\``,
        {
          parse_mode: "Markdown",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("📥 Purchase history", "purchase_history")],
            [Markup.button.callback("🏠 Main menu", "back_main_menu")],
          ]),
        },
      );
    } catch (err) {
      console.error("back_to_account error:", err);
      await ctx.answerCbQuery("Error");
    }
  });
};
