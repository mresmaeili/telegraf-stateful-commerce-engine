const { getAffiliateStats } = require("../../services/affiliateService");
const referralConfigService = require("../../services/referralConfigService");
const { isAdminChat } = require("./shared");
const { formatDateISO } = require("../../utils/formatters");

module.exports = (bot) => {
  // Show affiliate stats for a user
  bot.command("affiliatestats", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    const args = ctx.message.text.split(" ").slice(1);
    const userId = args[0];

    if (!userId) {
      return ctx.reply(
        "📖 Usage: /affiliatestats <user_id>\n\nExample: /affiliatestats <user_id>",
      );
    }

    try {
      const result = await getAffiliateStats(userId);

      if (!result.ok) {
        return ctx.reply(`❌ ${result.error || "Referral record not found."}`);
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
                const configId = m.rewardConfigId
                  ? `[${m.rewardConfigId.toString().slice(-8)}]`
                  : "[NO CONFIG]";
                return `  ✅ ${m.milestone} referrals → ${configType} ${m.planCode || "N/A"} ${configId}`;
              })
              .join("\n")
          : "  ⏳ No referral rewards have been claimed yet.";

      const message = `📊 **Referral statistics for user ${userId}**

👤 **Referral code:** \`${stats.referralCode}\`

👥 **Total referrals:** ${stats.totalInvites}
📦 **Total rewards earned:** ${stats.totalRewardsEarned}

🏆 **Rewards claimed:**
${milestonesDisplay}

⏭️ **Next milestone:** ${nextMilestone} referrals
${invitesNeeded > 0 ? `⏳ ${invitesNeeded} more referral(s) needed` : "✅ Next milestone reached!"}

⚙️ **Settings:**
  • Every ${stats.config.milestoneTreshold} referrals: 1 ${stats.config.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass"}

👥 **Referred users:**
${stats.referredUsersList
  .slice(0, 15)
  .map(
    (ref) =>
      `  • \`${ref.userId}\` - Joined: ${formatDateISO(ref.joinedAt)}`,
  )
  .join("\n")}
${stats.referredUsersList.length > 15 ? `\n  ... and ${stats.referredUsersList.length - 15} more` : ""}`;

      await ctx.reply(message, { parse_mode: "Markdown" });
    } catch (error) {
      console.error("[affiliatestats] Error:", error);
      await ctx.reply("❌ An internal error occurred.");
    }
  });

  // Set referral config
  bot.command("setrefconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    const args = ctx.message.text.split(" ").slice(1);
    const threshold = args[0];
    const configType = args[1];

    if (!threshold || !configType) {
      return ctx.reply(
        `📖 **Usage:** /setrefconfig <threshold> <configtype>

**Parameters:**
- threshold: referrals required per milestone (e.g. 5, 10, 15)
- configtype: reward type (digitalpass or licensekey)

**Examples:**
/setrefconfig 5 digitalpass
/setrefconfig 10 licensekey

**Current settings:**
/showrefconfig`,
      );
    }

    try {
      const thresholdNum = parseInt(threshold, 10);

      if (isNaN(thresholdNum) || thresholdNum < 1) {
        return ctx.reply("❌ Threshold must be a positive number (at least 1).");
      }

      const normalizedConfigType = configType.toLowerCase();
      if (!["digitalpass", "licensekey"].includes(normalizedConfigType)) {
        return ctx.reply("❌ Config type must be digitalpass or licensekey.");
      }

      const result = await referralConfigService.updateConfig({
        milestoneTreshold: thresholdNum,
        rewardConfigType: normalizedConfigType,
      });

      if (!result.ok) {
        return ctx.reply(`❌ Error: ${result.error}`);
      }

      const configTypeLabel =
        normalizedConfigType === "licensekey" ? "License Key" : "Digital Pass";
      const message = `✅ **Referral settings updated**

📋 **New settings:**
  • Every ${thresholdNum} referrals = 1 reward
  • Reward type: ${configTypeLabel}

⚠️ **New settings apply to new users only.**
Existing referral records are unchanged.

💡 View current settings:
/showrefconfig`;

      await ctx.reply(message, { parse_mode: "Markdown" });

      console.log(
        `[setrefconfig] Admin ${ctx.from.id} updated config: threshold=${thresholdNum}, type=${normalizedConfigType}`,
      );
    } catch (error) {
      console.error("[setrefconfig] Error:", error);
      await ctx.reply("❌ An internal error occurred.");
    }
  });

  // Show current referral config
  bot.command("showrefconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    try {
      const result = await referralConfigService.getConfig();

      if (!result.ok) {
        return ctx.reply(`❌ Error: ${result.error}`);
      }

      const config = result.config;
      const configTypeLabel =
        config.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass";
      const status = config.enabled ? "✅ Enabled" : "❌ Disabled";

      const message = `⚙️ **Current referral settings**

📋 **Configuration:**
  • Every ${config.milestoneTreshold} referrals = 1 reward
  • Reward type: ${configTypeLabel}
  • Status: ${status}

💡 Update settings with:
/setrefconfig <threshold> <configtype>

**Examples:**
/setrefconfig 5 digitalpass
/setrefconfig 10 licensekey`;

      await ctx.reply(message, { parse_mode: "Markdown" });
    } catch (error) {
      console.error("[showrefconfig] Error:", error);
      await ctx.reply("❌ An internal error occurred.");
    }
  });

  // ===== UNIFIED REWARD CONFIG COMMAND =====
  // Comprehensive reward configuration for both referral and daily gifts
  bot.command("rewardconfig", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    const args = ctx.message.text.split(" ").slice(1);
    const action = args[0];

    try {
      // No action: show current settings
      if (!action) {
        const refConfigResult = await referralConfigService.getConfig();
        const { getRewardSettings } = require("../../services/rewardService");
        const rewardSettingsResult = await getRewardSettings();

        const refConfig = refConfigResult.ok ? refConfigResult.config : null;
        const rewardSettings = rewardSettingsResult;

        const refConfigTypeLabel =
          refConfig?.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass";
        const rewardSettingsTypeLabel =
          rewardSettings?.rewardConfigType === "licensekey" ? "License Key" : "Digital Pass";

        const message = `🎯 **Reward management**

🔗 **Referral rewards:**
  • Status: ${refConfig?.enabled ? "✅ Enabled" : "❌ Disabled"}
  • Every ${refConfig?.milestoneTreshold || 5} referrals = 1 reward
  • Reward type: ${refConfigTypeLabel}

🎁 **Daily rewards:**
  • Status: ${rewardSettings?.enabled ? "✅ Enabled" : "❌ Disabled"}
  • Daily purchase threshold: ${rewardSettings?.dailyPurchaseLimit || 0}
  • Reward type: ${rewardSettingsTypeLabel}

📝 **Configuration commands:**

Update referral rewards:
/rewardconfig ref threshold <count>
/rewardconfig ref type <digitalpass|licensekey>

Update daily rewards:
/rewardconfig daily limit <amount>
/rewardconfig daily type <digitalpass|licensekey>
/rewardconfig daily toggle

**Examples:**
/rewardconfig ref threshold 5
/rewardconfig ref type digitalpass
/rewardconfig daily limit 50000
/rewardconfig daily toggle`;

        return ctx.reply(message, { parse_mode: "Markdown" });
      }

      // Change referral reward threshold
      if (action === "ref" && args[1] === "threshold") {
        const newThreshold = args[2];
        if (!newThreshold || isNaN(parseInt(newThreshold, 10))) {
          return ctx.reply("❌ Example: /rewardconfig ref threshold 5");
        }

        const result = await referralConfigService.updateConfig({
          milestoneTreshold: parseInt(newThreshold, 10),
        });

        if (!result.ok) {
          return ctx.reply(`❌ Error: ${result.error}`);
        }

        return ctx.reply(`✅ Referral threshold set to **${newThreshold}**.`, {
          parse_mode: "Markdown",
        });
      }

      // Change referral reward type
      if (action === "ref" && args[1] === "type") {
        const newType = args[2];
        if (!newType || !["digitalpass", "licensekey"].includes(newType.toLowerCase())) {
          return ctx.reply("❌ Example: /rewardconfig ref type digitalpass (or licensekey)");
        }

        const result = await referralConfigService.updateConfig({
          rewardConfigType: newType.toLowerCase(),
        });

        if (!result.ok) {
          return ctx.reply(`❌ Error: ${result.error}`);
        }

        const typeLabel = newType.toLowerCase() === "licensekey" ? "License Key" : "Digital Pass";
        return ctx.reply(
          `✅ Referral reward type set to **${typeLabel}**.`,
          { parse_mode: "Markdown" },
        );
      }

      // Change daily reward type
      if (action === "daily" && args[1] === "type") {
        const newType = args[2];
        if (!newType || !["digitalpass", "licensekey"].includes(newType.toLowerCase())) {
          return ctx.reply("❌ Example: /rewardconfig daily type digitalpass (or licensekey)");
        }

        const {
          updateRewardSettings,
        } = require("../../services/rewardService");
        const result = await updateRewardSettings({
          rewardConfigType: newType.toLowerCase(),
        });

        if (!result.ok) {
          return ctx.reply(`❌ Error: ${result.error}`);
        }

        const typeLabel = newType.toLowerCase() === "licensekey" ? "License Key" : "Digital Pass";
        return ctx.reply(`✅ Daily reward type set to **${typeLabel}**.`, {
          parse_mode: "Markdown",
        });
      }

      // Change daily reward limit
      if (action === "daily" && args[1] === "limit") {
        const newLimit = args[2];
        if (!newLimit || isNaN(parseInt(newLimit, 10))) {
          return ctx.reply("❌ Example: /rewardconfig daily limit <amount>");
        }

        const {
          updateRewardSettings,
        } = require("../../services/rewardService");
        const result = await updateRewardSettings({
          dailyPurchaseLimit: parseInt(newLimit, 10),
        });

        if (!result.ok) {
          return ctx.reply(`❌ Error: ${result.error}`);
        }

        return ctx.reply(`✅ Daily threshold set to **${newLimit}**.`, {
          parse_mode: "Markdown",
        });
      }

      // Toggle daily rewards on/off
      if (action === "daily" && args[1] === "toggle") {
        const {
          getRewardSettings,
          updateRewardSettings,
        } = require("../../services/rewardService");
        const current = await getRewardSettings();
        const newState = !current.enabled;

        const result = await updateRewardSettings({
          enabled: newState,
        });

        if (!result.ok) {
          return ctx.reply(`❌ Error: ${result.error}`);
        }

        const statusLabel = newState ? "✅ Enabled" : "❌ Disabled";
        return ctx.reply(`✅ Daily rewards are now **${statusLabel}**.`, {
          parse_mode: "Markdown",
        });
      }

      // Invalid action
      ctx.reply("❌ Invalid command. Use /rewardconfig for help.");
    } catch (error) {
      console.error("[rewardconfig] Error:", error);
      ctx.reply("❌ An internal error occurred.");
    }
  });
};
