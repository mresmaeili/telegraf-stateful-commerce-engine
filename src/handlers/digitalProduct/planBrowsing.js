const { buildPlanSelectionMarkup } = require("../../utils/replyMarkup");
const { getAvailablePlans } = require("../../services/inventoryService");

module.exports = (bot) => {
  const safeEditMenuTransition = async (ctx, text, keyboard) => {
    const isCaptionMessage = Boolean(
      ctx.callbackQuery?.message?.photo ||
      ctx.callbackQuery?.message?.document ||
      ctx.callbackQuery?.message?.video ||
      ctx.callbackQuery?.message?.animation,
    );

    try {
      if (isCaptionMessage) {
        await ctx.editMessageCaption(text, keyboard);
      } else {
        await ctx.editMessageText(text, keyboard);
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
        await ctx.reply(text, keyboard);
        return false;
      }

      throw error;
    }
  };

  bot.hears("🛰️ Buy Digital Pass", async (ctx) => {
    const plans = await getAvailablePlans({ configType: "digitalpass" });

    if (!plans.length) {
      return ctx.reply("❌ No Digital Pass plans are currently available.");
    }

    await ctx.reply(
      "🛰️ **Buy Digital Pass | Step 1/3: Choose a plan**",
      buildPlanSelectionMarkup(plans, {
        confirmPrefix: "confirm",
        unavailablePrefix: "unavailable",
      }),
    );
  });

  bot.hears("⚡ Buy License Key", async (ctx) => {
    const plans = await getAvailablePlans({ configType: "licensekey" });

    if (!plans.length) {
      return ctx.reply("❌ No License Key plans are currently available.");
    }

    await ctx.reply(
      "⚡ **Buy License Key | Step 1/3: Choose a plan**",
      buildPlanSelectionMarkup(plans, {
        confirmPrefix: "licensekey_confirm",
        unavailablePrefix: "licensekey_unavailable",
      }),
    );
  });

  bot.action("back_plan_list", async (ctx) => {
    await ctx.answerCbQuery();
    const plans = await getAvailablePlans({ configType: "digitalpass" });

    if (!plans.length) {
      return safeEditMenuTransition(
        ctx,
        "❌ No Digital Pass plans are currently available.",
      );
    }

    await safeEditMenuTransition(
      ctx,
      "🛰️ **Buy Digital Pass | Step 1/3: Choose a plan**",
      buildPlanSelectionMarkup(plans, {
        confirmPrefix: "confirm",
        unavailablePrefix: "unavailable",
      }),
    );
  });

  bot.action("back_licensekey_plan_list", async (ctx) => {
    await ctx.answerCbQuery();
    const plans = await getAvailablePlans({ configType: "licensekey" });

    if (!plans.length) {
      return safeEditMenuTransition(
        ctx,
        "❌ No License Key plans are currently available.",
      );
    }

    await safeEditMenuTransition(
      ctx,
      "⚡ **Buy License Key | Step 1/3: Choose a plan**",
      buildPlanSelectionMarkup(plans, {
        confirmPrefix: "licensekey_confirm",
        unavailablePrefix: "licensekey_unavailable",
      }),
    );
  });

  bot.action(/^unavailable_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery("This plan is currently unavailable.", {
      show_alert: true,
    });
  });

  bot.action(/^licensekey_unavailable_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery("This License Key plan is currently unavailable.", {
      show_alert: true,
    });
  });
};
