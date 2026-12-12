const { Markup } = require("telegraf");
const kb = require("../keyboards/keyboards");
const akb = require("../keyboards/affiliateKeyboards");
const config = require("../../config");
const { formatDateISO } = require("../utils/formatters");
const {
  getOrCreateAffiliateRecord,
  getAffiliateStats,
} = require("../services/affiliateService");
const {
  getUserConfigStatus,
  manuallyResendConfig,
} = require("../services/configDeliveryService");
const {
  evaluateDailyReward,
  getRewardSettings,
} = require("../services/rewardService");

module.exports = (bot) => {
  // ===== REFERRAL GIFT BUTTON =====
  // Open the referral rewards menu.
  bot.hears("👥 Referral Rewards", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();

      // Get referral info
      const affiliateResult = await getOrCreateAffiliateRecord(
        userId,
        config.BOT_USERNAME,
      );

      if (!affiliateResult.ok) {
        return replyMessage(ctx, "AFFILIATE_LOAD_ERROR", {}, kb.mainMenu());
      }

      // Build referral menu message
      const stats = affiliateResult.affiliate;
      let message = `👥 **Referral rewards**\n\n`;
      message += `🔗 **Your referrals:**\n`;
      message += `   👥 Total referrals: ${stats.totalInvites}\n`;
      message += `   📦 Reward items received: ${stats.rewardedMilestones?.length || 0}\n\n`;
      message += `Choose an option:`;

      await ctx.reply(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("🔗 My referral link", "show_ref_link_hub")],
          [Markup.button.callback("📊 My referral statistics", "show_stats_hub")],
          [
            Markup.button.callback(
              "📥 My rewards",
              "show_earned_configs",
            ),
          ],
          [Markup.button.callback("🏠 Main menu", "back_main_menu_hub")],
        ]),
      });
    } catch (error) {
      console.error("[referral gift button] Error:", error);
      await replyMessage(ctx, "GENERIC_INTERNAL_ERROR", {}, kb.mainMenu());
    }
  });

  // ===== LEGACY HANDLERS (backward compatibility) =====
  // Show referral link (old button)
  bot.hears("🔗 My link", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getOrCreateAffiliateRecord(
        userId,
        config.BOT_USERNAME,
      );

      if (!result.ok) {
        return ctx.reply("❌ Could not load the referral record.", kb.mainMenu());
      }

      const referralLink = result.affiliate.referralLink;
      const referralCode = result.affiliate.referralCode;

      const message = `🔗 **Your referral link**\n\n📌 Code: \`${referralCode}\`\n\n🌐 Link:\n\`${referralLink}\`\n\nShare this link. You receive referral credit when someone starts the bot with it.`;

      await ctx.reply(message, {
        parse_mode: "Markdown",
        ...akb.referralLinkKeyboard(referralLink),
      });
    } catch (error) {
      console.error("[affiliate hears 🔗] Error:", error);
      await replyMessage(ctx, "GENERIC_INTERNAL_ERROR", {}, kb.mainMenu());
    }
  });

  // Show affiliate stats and milestone rewards
  bot.hears("📊 Referral statistics", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getAffiliateStats(userId);

      if (!result.ok) {
        return ctx.reply(
          "❌ Referral record not found. Run /start first.",
          kb.mainMenu(),
        );
      }

      const stats = result.stats;
      const nextMilestone =
        stats.config.milestoneTreshold * (stats.rewardedMilestones.length + 1);
      const invitesNeeded = Math.max(0, nextMilestone - stats.totalInvites);

      const milestonesDisplay =
        stats.rewardedMilestones.length > 0
          ? stats.rewardedMilestones
              .map((m) => {
                const configType =
                  m.configType === "licensekey" ? "🔵 License Key" : "🟢 Digital Pass";
                return `  ✅ ${m.milestone} referrals → ${configType} (${m.planCode || "N/A"})`;
              })
              .join("\n")
          : "  ⏳ No reward items received yet.";

      const message = `📊 **Your referral statistics**

👥 **Total referrals:** ${stats.totalInvites}
📦 **Reward items earned:** ${stats.totalRewardsEarned}

🏆 **Reward items received:**
${milestonesDisplay}

⏭️ **Next milestone:** ${nextMilestone} referrals
${invitesNeeded > 0 ? `⏳ ${invitesNeeded} more referrals needed` : "✅ Next milestone reached!"}

⚙️ **Settings:**
  • 1 reward item for every ${stats.config.milestoneTreshold} referrals (${stats.config.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass"})`;

      await ctx.reply(message, {
        parse_mode: "Markdown",
        ...akb.backToAffiliateMenu(),
      });
    } catch (error) {
      console.error("[affiliate hears 📊] Error:", error);
      await replyMessage(ctx, "GENERIC_INTERNAL_ERROR", {}, kb.mainMenu());
    }
  });

  // Back to affiliate menu
  bot.action("back_affiliate_menu", async (ctx) => {
    try {
      await ctx.editMessageText(
        "🔗 Referrals\n\nChoose an option:",
        {
          parse_mode: "Markdown",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("🔗 My link", "show_ref_link")],
            [Markup.button.callback("📊 Referral statistics", "show_stats")],
            [Markup.button.callback("🏠 Main menu", "back_main_menu")],
          ]),
        },
      );
    } catch (error) {
      console.error("[back_affiliate_menu] Error:", error);
      await ctx.answerCbQuery("❌ Could not update the message.");
    }
  });

  // Show referral link callback
  bot.action("show_ref_link", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getOrCreateAffiliateRecord(
        userId,
        config.BOT_USERNAME,
      );

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Error");
      }

      const referralLink = result.affiliate.referralLink;
      const referralCode = result.affiliate.referralCode;

      const message = `🔗 **Your referral link**\n\n📌 Code: \`${referralCode}\`\n\n🌐 Link:\n\`${referralLink}\``;

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...akb.referralLinkKeyboard(referralLink),
      });
    } catch (error) {
      console.error("[show_ref_link] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Show stats callback
  bot.action("show_stats", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getAffiliateStats(userId);

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Error");
      }

      const stats = result.stats;
      const nextMilestone =
        stats.config.milestoneTreshold * (stats.rewardedMilestones.length + 1);
      const invitesNeeded = Math.max(0, nextMilestone - stats.totalInvites);

      const milestonesDisplay =
        stats.rewardedMilestones.length > 0
          ? stats.rewardedMilestones
              .map((m) => {
                const configType =
                  m.configType === "licensekey" ? "🔵 License Key" : "🟢 Digital Pass";
                return `  ✅ ${m.milestone} referrals → ${configType} (${m.planCode || "N/A"})`;
              })
              .join("\n")
          : "  ⏳ No reward items received yet.";

      const message = `📊 **Your referral statistics**

👥 **Total referrals:** ${stats.totalInvites}
📦 **Reward items earned:** ${stats.totalRewardsEarned}

🏆 **Reward items received:**
${milestonesDisplay}

⏭️ **Next milestone:** ${nextMilestone} referrals
${invitesNeeded > 0 ? `⏳ ${invitesNeeded} more referrals needed` : "✅ Next milestone reached!"}

⚙️ **Settings:**
  • 1 reward item for every ${stats.config.milestoneTreshold} referrals (${stats.config.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass"})`;

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...akb.backToAffiliateMenu(),
      });
    } catch (error) {
      console.error("[show_stats] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Copy referral link (show as modal)
  bot.action("copy_ref_link", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getOrCreateAffiliateRecord(
        userId,
        config.BOT_USERNAME,
      );

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Error");
      }

      const referralLink = result.affiliate.referralLink;
      await ctx.answerCbQuery(`📋 Link: ${referralLink}`, true);
    } catch (error) {
      console.error("[copy_ref_link] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Show earned configs
  bot.hears("📥 My rewards", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getUserConfigStatus(userId);

      if (!result.ok) {
        return ctx.reply(
          "❌ An error occurred. Please try again.",
          kb.mainMenu(),
        );
      }

      const { configs } = result;

      if (configs.length === 0) {
        const message = `📦 **Reward items**

⏳ You have not received any reward items yet.

💡 Invite friends and reach **5 referrals** to earn an item.`;

        return ctx.reply(message, {
          parse_mode: "Markdown",
          ...akb.backToAffiliateMenu(),
        });
      }

      let configList = configs
        .map((c) => {
          const icon =
            c.deliveryStatus === "delivered"
              ? "✅"
              : c.deliveryStatus === "failed"
                ? "❌"
                : "⏳";
          const configTypeLabel = c.configType === "licensekey" ? "License Key" : "Digital Pass";
          const status =
            c.deliveryStatus === "delivered"
              ? "Delivered"
              : c.deliveryStatus === "failed"
                ? "Delivery failed"
                : "Pending delivery";

          return `${icon} **${configTypeLabel}** (${c.planCode})\n   📅 ${formatDateISO(c.claimedAt)} • ${status}`;
        })
        .join("\n\n");

      const failedConfigs = configs.filter(
        (c) => c.deliveryStatus === "failed",
      );

      let keyboard = [
        [Markup.button.callback("🏠 Back", "back_affiliate_menu")],
      ];

      if (failedConfigs.length > 0) {
        keyboard.unshift([
          Markup.button.callback(
            `🔄 Retry delivery (${failedConfigs.length})`,
            "resend_failed_configs",
          ),
        ]);
      }

      const message = `📦 **Your reward items**

${configList}

${failedConfigs.length > 0 ? `\n⚠️ Delivery failed for **${failedConfigs.length} item(s)**. Use the button above to retry.` : ""}`;

      await ctx.reply(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard(keyboard),
      });
    } catch (error) {
      console.error("[affiliate hears 📥] Error:", error);
      await replyMessage(ctx, "GENERIC_INTERNAL_ERROR", {}, kb.mainMenu());
    }
  });

  // Resend failed configs callback
  bot.action("resend_failed_configs", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getUserConfigStatus(userId);

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Could not load rewards.");
      }

      const failedConfigs = result.configs.filter(
        (c) => c.deliveryStatus === "failed",
      );

      if (failedConfigs.length === 0) {
        return ctx.answerCbQuery("✅ There are no failed deliveries.");
      }

      let resent = 0;
      for (const config of failedConfigs) {
        const resendResult = await manuallyResendConfig(config.id, userId);
        if (resendResult.ok) {
          resent++;
        }
      }

      await ctx.answerCbQuery(
        `✅ ${resent} item(s) queued for redelivery.`,
        false,
      );

      // Refresh the display
      const updatedResult = await getUserConfigStatus(userId);
      if (updatedResult.ok) {
        const { configs } = updatedResult;

        let configList = configs
          .map((c) => {
            const icon =
              c.deliveryStatus === "delivered"
                ? "✅"
                : c.deliveryStatus === "failed"
                  ? "❌"
                  : "⏳";
            const configTypeLabel = c.configType === "licensekey" ? "License Key" : "Digital Pass";
            const status =
              c.deliveryStatus === "delivered"
                ? "Delivered"
                : c.deliveryStatus === "failed"
                  ? "Delivery failed"
                  : "Pending delivery";

            return `${icon} **${configTypeLabel}** (${c.planCode})\n   📅 ${formatDateISO(c.claimedAt)} • ${status}`;
          })
          .join("\n\n");

        const newFailedCount = configs.filter(
          (c) => c.deliveryStatus === "failed",
        ).length;

        let keyboard = [
          [Markup.button.callback("🏠 Back", "back_affiliate_menu")],
        ];

        if (newFailedCount > 0) {
          keyboard.unshift([
            Markup.button.callback(
              `🔄 Retry delivery (${newFailedCount})`,
              "resend_failed_configs",
            ),
          ]);
        }

        const message = `📦 **Your reward items**

${configList}

${newFailedCount > 0 ? `\n⚠️ Delivery failed for **${newFailedCount} item(s)**. Use the button above to retry.` : ""}`;

        await ctx.editMessageText(message, {
          parse_mode: "Markdown",
          ...Markup.inlineKeyboard(keyboard),
        });
      }
    } catch (error) {
      console.error("[resend_failed_configs] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // ===== UNIFIED HUB CALLBACKS =====

  // Show referral link from hub
  bot.action("show_ref_link_hub", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getOrCreateAffiliateRecord(
        userId,
        config.BOT_USERNAME,
      );

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Error");
      }

      const referralLink = result.affiliate.referralLink;
      const referralCode = result.affiliate.referralCode;

      const message = `🔗 **Your referral link**\n\n📌 Code: \`${referralCode}\`\n\n🌐 Link:\n\`${referralLink}\`\n\nShare this link. You receive referral credit when someone starts the bot with it.`;

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.url("📋 Open referral link", referralLink)],
          [Markup.button.callback("🔄 Copy link text", "copy_ref_link")],
          [Markup.button.callback("⬅️ Back", "back_rewards_hub")],
        ]),
      });
    } catch (error) {
      console.error("[show_ref_link_hub] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Show stats from hub
  bot.action("show_stats_hub", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getAffiliateStats(userId);

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Error");
      }

      const stats = result.stats;
      const nextMilestone =
        stats.config.milestoneTreshold * (stats.rewardedMilestones.length + 1);
      const invitesNeeded = Math.max(0, nextMilestone - stats.totalInvites);

      const milestonesDisplay =
        stats.rewardedMilestones.length > 0
          ? stats.rewardedMilestones
              .map((m) => {
                const configType =
                  m.configType === "licensekey" ? "🔵 License Key" : "🟢 Digital Pass";
                return `  ✅ ${m.milestone} referrals → ${configType} (${m.planCode || "N/A"})`;
              })
              .join("\n")
          : "  ⏳ No reward items received yet.";

      const message = `📊 **Your referral statistics**

👥 **Total referrals:** ${stats.totalInvites}
📦 **Reward items earned:** ${stats.totalRewardsEarned}

🏆 **Reward items received:**
${milestonesDisplay}

⏭️ **Next milestone:** ${nextMilestone} referrals
${invitesNeeded > 0 ? `⏳ ${invitesNeeded} more referrals needed` : "✅ Next milestone reached!"}

⚙️ **Settings:**
  • 1 reward item for every ${stats.config.milestoneTreshold} referrals (${stats.config.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass"})`;

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("⬅️ Back", "back_rewards_hub")],
        ]),
      });
    } catch (error) {
      console.error("[show_stats_hub] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Show earned configs from hub
  bot.action("show_earned_configs", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await getUserConfigStatus(userId);

      if (!result.ok) {
        return ctx.answerCbQuery("❌ Could not load rewards.");
      }

      const { configs } = result;

      if (configs.length === 0) {
        return ctx.answerCbQuery("📭 You have not received any reward items yet.");
      }

      let configList = configs
        .map((c) => {
          const icon =
            c.deliveryStatus === "delivered"
              ? "✅"
              : c.deliveryStatus === "failed"
                ? "❌"
                : "⏳";
          const configTypeLabel = c.configType === "licensekey" ? "License Key" : "Digital Pass";
          const status =
            c.deliveryStatus === "delivered"
              ? "Delivered"
              : c.deliveryStatus === "failed"
                ? "Delivery failed"
                : "Pending delivery";

          return `${icon} **${configTypeLabel}** (${c.planCode})\n   📅 ${formatDateISO(c.claimedAt)} • ${status}`;
        })
        .join("\n\n");

      const failedConfigs = configs.filter(
        (c) => c.deliveryStatus === "failed",
      );

      let keyboard = [
        [Markup.button.callback("⬅️ Back", "back_rewards_hub")],
      ];

      if (failedConfigs.length > 0) {
        keyboard.unshift([
          Markup.button.callback(
            `🔄 Retry delivery (${failedConfigs.length})`,
            "resend_failed_configs",
          ),
        ]);
      }

      const message = `📦 **Your reward items**

${configList}

${failedConfigs.length > 0 ? `\n⚠️ Delivery failed for **${failedConfigs.length} item(s)**. Use the button above to retry.` : ""}`;

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard(keyboard),
      });
    } catch (error) {
      console.error("[show_earned_configs] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Show daily gift status from hub
  bot.action("show_daily_gift_status", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const result = await evaluateDailyReward({ userId });

      if (!result.ok || !result.settings?.enabled) {
        return ctx.answerCbQuery("❌ Daily rewards are disabled.");
      }

      const { claimsToday, totalPurchaseAmount, settings } = result;
      const canClaim =
        settings.enabled && totalPurchaseAmount >= settings.dailyPurchaseLimit;

      let message = `🎁 **Daily reward status**

💰 **Today's purchase total:** ${totalPurchaseAmount}
📊 **Threshold:** ${settings.dailyPurchaseLimit}
✅ **Claims today:** ${claimsToday}

${canClaim ? "🎉 You can claim a reward!" : "⏳ The threshold has not been reached yet."}`;

      let keyboard = [
        [Markup.button.callback("⬅️ Back", "back_rewards_hub")],
      ];

      if (canClaim) {
        keyboard.unshift([
          Markup.button.callback("🎁 Claim reward", "claim_daily_reward"),
        ]);
      }

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard(keyboard),
      });
    } catch (error) {
      console.error("[show_daily_gift_status] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Back to referral gift menu
  bot.action("back_rewards_hub", async (ctx) => {
    try {
      const userId = ctx.from.id.toString();
      const affiliateResult = await getOrCreateAffiliateRecord(
        userId,
        config.BOT_USERNAME,
      );

      if (!affiliateResult.ok) {
        return ctx.answerCbQuery("❌ Error");
      }

      const stats = affiliateResult.affiliate;
      let message = `👥 **Referral rewards**\n\n`;
      message += `🔗 **Your referrals:**\n`;
      message += `   👥 Total referrals: ${stats.totalInvites}\n`;
      message += `   📦 Reward items received: ${stats.rewardedMilestones?.length || 0}\n\n`;
      message += `Choose an option:`;

      await ctx.editMessageText(message, {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("🔗 My referral link", "show_ref_link_hub")],
          [Markup.button.callback("📊 My referral statistics", "show_stats_hub")],
          [
            Markup.button.callback(
              "📥 My rewards",
              "show_earned_configs",
            ),
          ],
          [Markup.button.callback("🏠 Main menu", "back_main_menu_hub")],
        ]),
      });
    } catch (error) {
      console.error("[back_rewards_hub] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });

  // Back to main menu from referral gift
  bot.action("back_main_menu_hub", async (ctx) => {
    try {
      await ctx.editMessageText("⌚ Returning to the main menu...", {
        parse_mode: "Markdown",
        reply_markup: { remove_keyboard: true },
      });
      await ctx.reply("✨ Main menu", kb.mainMenu());
    } catch (error) {
      console.error("[back_main_menu_hub] Error:", error);
      await ctx.answerCbQuery("❌ Error");
    }
  });
};
