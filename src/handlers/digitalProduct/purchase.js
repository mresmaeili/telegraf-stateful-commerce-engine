const { Markup } = require("telegraf");
const kb = require("../../keyboards/keyboards");
const { formatMoney } = require("../../utils/formatters");
const {
  getPlanByCode,
  normalizePlanCode,
} = require("../../services/planService");
const {
  buyWithWallet,
  ERROR_CODES,
  markConfigDelivered,
  markConfigDeliveryFailed,
} = require("../../services/purchaseService");
const {
  markRewardConfigDelivered,
  markRewardConfigDeliveryFailed,
} = require("../../services/rewardService");

module.exports = (bot) => {
  const safeEditPurchaseTransition = async (ctx, text, keyboard) => {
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

  const buildConfigCaption = ({
    plan,
    planCode,
    fulfillmentPayload,
    key1,
    key2,
    key3,
  }) => {
    let firstKey = key1 || null;
    let secondKey = key2 || null;

    if (!firstKey || !secondKey) {
      const parts = String(fulfillmentPayload || "")
        .split("/")
        .map((item) => item.trim())
        .filter(Boolean);
      if (parts.length === 2) {
        [firstKey, secondKey] = parts;
      }
    }

    const lines = [
      "🎫 Digital Pass item",
      `Plan: ${plan.title}`,
      `Plan Code: ${planCode}`,
    ];

    if (firstKey && secondKey) {
      lines.push(
        "",
        "Fulfillment keys:",
        `Key 1: ${firstKey}`,
        `Key 2: ${secondKey}`,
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

  const sendConfigWithRetry = async ({
    ctx,
    configType,
    planTitle,
    fulfillmentPayload,
    filename,
    caption,
    maxAttempts = 2,
  }) => {
    let delivered = false;
    let attempts = 0;
    let lastError = null;

    while (!delivered && attempts < maxAttempts) {
      attempts += 1;
      try {
        if (configType === "licensekey") {
          await ctx.telegram.sendMessage(
            ctx.chat.id,
            `🚀 License Key Config (${planTitle})\n\n${String(fulfillmentPayload || "").trim()}`,
          );
        } else {
          await ctx.telegram.sendDocument(
            ctx.chat.id,
            {
              source: Buffer.from(fulfillmentPayload, "utf8"),
              filename,
            },
            caption ? { caption } : {},
          );
        }
        delivered = true;
      } catch (error) {
        lastError = error;
      }
    }

    return { delivered, attempts, lastError };
  };

  const persistDeliveryStatus = async ({
    delivered,
    attempts,
    lastError,
    configId,
    onDelivered,
    onFailed,
  }) => {
    if (delivered) {
      await onDelivered({ configId, attempts });
      return true;
    }

    await onFailed({
      configId,
      attempts,
      errorMessage: lastError?.description || lastError?.message || lastError,
    });
    return false;
  };

  const notifyRewardEvaluationIssue = async (ctx, result) => {
    const rewardState = result?.rewardState;
    if (!rewardState || rewardState.status !== "failed") {
      return;
    }

    console.error(
      "reward evaluation issue after purchase:",
      rewardState.error || rewardState.reason,
    );
    await ctx.reply(
    "⚠️ Your purchase succeeded, but the daily reward could not be checked. Contact support if your wallet was charged without receiving the item.",
      kb.backToCustomerMenu(),
    );
  };

  bot.action(/^confirm_(.+)$/, async (ctx) => {
    const planCode = normalizePlanCode(ctx.match[1]);
    const plan = await getPlanByCode(planCode, { planType: "digitalpass" });

    if (!plan) {
      return ctx.answerCbQuery("Invalid plan.");
    }

    await safeEditPurchaseTransition(
      ctx,
      `🛰️ **Buy Digital Pass | Step 2/3: Confirm purchase**\n\n📦 Plan: ${plan.title}\n💰 Price: ${formatMoney(plan.priceNum)}\n\n✅ Continue with this purchase?`,
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [kb.btn("✅ Confirm and pay", `pay_wallet_${planCode}`)],
          [kb.btn("⬅️ Back", "back_plan_list")],
          [kb.btn("❌ Cancel", "cancel_purchase")],
        ]),
      },
    );
  });

  bot.action(/^licensekey_confirm_(.+)$/, async (ctx) => {
    // Always use normalized planCode and plan.code for button
    const rawPlanCode = ctx.match[1];
    const planCode = normalizePlanCode(rawPlanCode);
    console.log("[licensekey_confirm] planCode:", planCode);
    const plan = await getPlanByCode(planCode, { planType: "licensekey" });
    console.log("[licensekey_confirm] plan:", plan);

    if (!plan) {
      console.warn("[licensekey_confirm] Plan not found for code:", planCode);
      return ctx.answerCbQuery("Invalid plan.");
    }

    // Use plan.code for the payment button to avoid double prefix
    await safeEditPurchaseTransition(
      ctx,
      `⚡ **Buy License Key | Step 2/3: Confirm purchase**\n\n📦 Plan: ${plan.title}\n💰 Price: ${formatMoney(plan.priceNum)}\n\n✅ Continue with this purchase?`,
      {
        parse_mode: "Markdown",
        ...Markup.inlineKeyboard([
          [kb.btn("✅ Confirm and pay", `pay_wallet_licensekey_${plan.code}`)],
          [kb.btn("⬅️ Back", "back_licensekey_plan_list")],
          [kb.btn("❌ Cancel", "cancel_purchase")],
        ]),
      },
    );
  });

  bot.action("cancel_purchase", async (ctx) => {
    await ctx.answerCbQuery();
    await safeEditPurchaseTransition(
      ctx,
      "❌ Purchase cancelled.",
      kb.backToCustomerMenu(),
    );
  });

  // License Key handler must be registered before the generic Digital Pass handler!
  bot.action(/^pay_wallet_licensekey_(.+)$/, async (ctx) => {
    const rawPlanCode = ctx.match[1];
    const planCode = normalizePlanCode(rawPlanCode);
    const userId = ctx.from.id.toString();
    console.log(
      "[pay_wallet_licensekey] rawPlanCode:",
      rawPlanCode,
      "normalized:",
      planCode,
      "userId:",
      userId,
    );
    const result = await buyWithWallet({
      userId,
      planCode,
      configType: "licensekey",
    });
    console.log("[pay_wallet_licensekey] result:", result);

    if (!result.ok) {
      if (result.code === ERROR_CODES.INVALID_PLAN) {
        return ctx.answerCbQuery("Invalid plan.");
      }

      if (result.code === ERROR_CODES.USER_NOT_FOUND) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ User record not found. Please run /start and try again.",
        );
      }

      if (result.code === ERROR_CODES.OUT_OF_STOCK) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ No License Key items are available. Please try again later.",
        );
      }

      if (result.code === ERROR_CODES.INSUFFICIENT_BALANCE) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ Insufficient wallet balance. Please add funds and try again.",
        );
      }

      if (result.error) {
        console.error("License Key transaction aborted:", result.error);
      }

      return ctx.reply(
        "❌ Transaction failed. No funds were deducted.",
        kb.backToCustomerMenu(),
      );
    }

    await safeEditPurchaseTransition(
      ctx,
      "✅ Payment successful. Sending the License Key...",
    );

    await ctx.reply(
      `🎉 **License Key purchase complete!**\n\n⚡ **Step 3/3: Fulfillment**\n\n📦 Plan: ${result.plan.title}\n📎 Your License Key is attached below.`,
      {
        parse_mode: "Markdown",
        ...kb.backToCustomerMenu(),
      },
    );

    const primaryDelivery = await sendConfigWithRetry({
      ctx,
      configType: "licensekey",
      planTitle: result.plan.title,
      fulfillmentPayload: result.fulfillmentPayload,
    });

    const primaryDelivered = await persistDeliveryStatus({
      delivered: primaryDelivery.delivered,
      attempts: primaryDelivery.attempts,
      lastError: primaryDelivery.lastError,
      configId: result.configId,
      onDelivered: markConfigDelivered,
      onFailed: markConfigDeliveryFailed,
    });

    if (!primaryDelivered) {
      console.error("licensekey delivery failed:", primaryDelivery.lastError);
      await ctx.reply(
        "⚠️ Purchase completed, but License Key delivery failed. Please contact support.",
        kb.backToCustomerMenu(),
      );
    }

    await notifyRewardEvaluationIssue(ctx, result);

    const reward = result.reward;
    const rewardState = result.rewardState;
    // If reward is granted, deliver as before
    if (rewardState?.granted && reward?.granted) {
      const rewardConfigType =
        String(reward.rewardConfig.configType || "digitalpass").toLowerCase() ===
        "licensekey"
          ? "licensekey"
          : "digitalpass";
      const rewardPlanTitle =
        reward.plan?.title || reward.rewardConfig.planCode;
      const rewardMessage = String(
        reward.settings?.rewardMessage || "🎁 You unlocked a daily reward.",
      ).trim();
      const rewardLimit = Number(reward.settings?.dailyPurchaseLimit || 0);
      const rewardText = [
        rewardMessage,
        "",
        `Today's purchase total: ${formatMoney(reward.totalPurchaseAmount)}`,
        `Reward threshold: ${formatMoney(rewardLimit)}`,
      ]
        .filter(Boolean)
        .join("\n");

      await ctx.reply(rewardText, kb.backToCustomerMenu());

      const rewardFilename = `${reward.rewardConfig.planCode}-${Date.now()}-reward.${rewardConfigType === "licensekey" ? "txt" : "digitalpass"}`;
      const rewardDelivery = await sendConfigWithRetry({
        ctx,
        configType: rewardConfigType,
        planTitle: rewardPlanTitle,
        fulfillmentPayload: reward.rewardConfig.fulfillmentPayload,
        filename: rewardFilename,
        caption:
          rewardConfigType === "digitalpass"
            ? buildConfigCaption({
                plan: { title: rewardPlanTitle },
                planCode: reward.rewardConfig.planCode,
                fulfillmentPayload: reward.rewardConfig.fulfillmentPayload,
                key1: reward.rewardConfig.key1,
                key2: reward.rewardConfig.key2,
                key3: reward.rewardConfig.key3,
              })
            : null,
      });

      const rewardDelivered = await persistDeliveryStatus({
        delivered: rewardDelivery.delivered,
        attempts: rewardDelivery.attempts,
        lastError: rewardDelivery.lastError,
        configId: reward.rewardConfig._id,
        onDelivered: markRewardConfigDelivered,
        onFailed: markRewardConfigDeliveryFailed,
      });

      if (rewardDelivered) {
        return;
      }

      console.error("reward config delivery failed:", rewardDelivery.lastError);
      await ctx.reply(
        rewardConfigType === "licensekey"
          ? "⚠️ Your daily reward was granted, but License Key delivery failed. Contact support to request another delivery."
          : "⚠️ Your daily reward was granted, but item delivery failed. Contact support to request another delivery.",
        kb.backToCustomerMenu(),
      );
      return;
    }

    // If user is eligible but not granted (e.g. already claimed or needs to claim manually), notify with instructions
    if (
      rewardState?.status === "not_granted" &&
      rewardState?.reason === "NOT_GRANTED" &&
      reward?.settings?.enabled &&
      Number(reward?.settings?.dailyPurchaseLimit || 0) > 0 &&
      Number(reward?.totalPurchaseAmount || 0) >=
        Number(reward?.settings?.dailyPurchaseLimit || 0)
    ) {
      await ctx.reply(
        "🎁 You reached the daily reward threshold. Select '🎁 Daily Rewards' from the menu to claim your reward.",
        kb.backToCustomerMenu(),
      );
    }
  });

  // Generic Digital Pass handler (must be after License Key handler)
  bot.action(/^pay_wallet_(.+)$/, async (ctx) => {
    const planCode = normalizePlanCode(ctx.match[1]);
    const userId = ctx.from.id.toString();
    const result = await buyWithWallet({ userId, planCode });

    if (!result.ok) {
      if (result.code === ERROR_CODES.INVALID_PLAN) {
        return ctx.answerCbQuery("Invalid plan.");
      }

      if (result.code === ERROR_CODES.USER_NOT_FOUND) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ User record not found. Please run /start again.",
        );
      }

      if (result.code === ERROR_CODES.OUT_OF_STOCK) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ This item is out of stock. Please try again later.",
        );
      }

      if (result.code === ERROR_CODES.INSUFFICIENT_BALANCE) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ Insufficient wallet balance. Please top up your wallet.",
        );
      }

      if (result.error) {
        console.error("Transaction Aborted:", result.error);
      }

      return ctx.reply(
        "❌ Transaction failed. No funds were deducted.",
        kb.backToCustomerMenu(),
      );
    }

    await safeEditPurchaseTransition(
      ctx,
      "✅ Payment successful. Sending your item...",
    );

    const filename = `${planCode}-${Date.now()}.txt`;

    await ctx.reply(
      `🎉 **Purchase complete!**\n\n🛍 **Step 3/3: Fulfillment**\n\n📦 Plan: ${result.plan.title}\n📎 Your item is attached below.`,
      {
        parse_mode: "Markdown",
        ...kb.backToCustomerMenu(),
      },
    );

    const primaryDelivery = await sendConfigWithRetry({
      ctx,
      configType: "digitalpass",
      planTitle: result.plan.title,
      fulfillmentPayload: result.fulfillmentPayload,
      filename,
      caption: buildConfigCaption(result),
    });

    const primaryDelivered = await persistDeliveryStatus({
      delivered: primaryDelivery.delivered,
      attempts: primaryDelivery.attempts,
      lastError: primaryDelivery.lastError,
      configId: result.configId,
      onDelivered: markConfigDelivered,
      onFailed: markConfigDeliveryFailed,
    });

    if (!primaryDelivered) {
      console.error("config delivery failed:", primaryDelivery.lastError);
      await ctx.reply(
        "⚠️ Purchase completed, but item delivery failed. Please contact support to request another delivery.",
        kb.backToCustomerMenu(),
      );
    }

    await notifyRewardEvaluationIssue(ctx, result);

    const reward = result.reward;
    const rewardState = result.rewardState;
    if (!rewardState?.granted || !reward?.granted) {
      return;
    }

    const rewardConfigType =
      String(reward.rewardConfig.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "licensekey"
        : "digitalpass";
    const rewardPlanTitle = reward.plan?.title || reward.rewardConfig.planCode;
    const rewardMessage = String(
      reward.settings?.rewardMessage || "🎁 You unlocked a daily reward.",
    ).trim();
    const rewardLimit = Number(reward.settings?.dailyPurchaseLimit || 0);
    const rewardText = [
      rewardMessage,
      "",
      `Today's purchase total: ${formatMoney(reward.totalPurchaseAmount)}`,
      `Reward threshold: ${formatMoney(rewardLimit)}`,
    ]
      .filter(Boolean)
      .join("\n");

    await ctx.reply(rewardText, kb.backToCustomerMenu());

    const rewardFilename = `${reward.rewardConfig.planCode}-${Date.now()}-reward.${rewardConfigType === "licensekey" ? "txt" : "digitalpass"}`;
    const rewardDelivery = await sendConfigWithRetry({
      ctx,
      configType: rewardConfigType,
      planTitle: rewardPlanTitle,
      fulfillmentPayload: reward.rewardConfig.fulfillmentPayload,
      filename: rewardFilename,
      caption:
        rewardConfigType === "digitalpass"
          ? buildConfigCaption({
              plan: { title: rewardPlanTitle },
              planCode: reward.rewardConfig.planCode,
              fulfillmentPayload: reward.rewardConfig.fulfillmentPayload,
              key1: reward.rewardConfig.key1,
              key2: reward.rewardConfig.key2,
              key3: reward.rewardConfig.key3,
            })
          : null,
    });

    const rewardDelivered = await persistDeliveryStatus({
      delivered: rewardDelivery.delivered,
      attempts: rewardDelivery.attempts,
      lastError: rewardDelivery.lastError,
      configId: reward.rewardConfig._id,
      onDelivered: markRewardConfigDelivered,
      onFailed: markRewardConfigDeliveryFailed,
    });

    if (rewardDelivered) {
      return;
    }

    console.error("reward config delivery failed:", rewardDelivery.lastError);
    await ctx.reply(
      rewardConfigType === "licensekey"
        ? "⚠️ Your daily reward was granted, but License Key delivery failed. Contact support to request another delivery."
        : "⚠️ Your daily reward was granted, but item delivery failed. Contact support to request another delivery.",
      kb.backToCustomerMenu(),
    );
  });

  bot.action(/^pay_wallet_licensekey_(.+)$/, async (ctx) => {
    const rawPlanCode = ctx.match[1];
    const planCode = normalizePlanCode(rawPlanCode);
    const userId = ctx.from.id.toString();
    console.log(
      "[pay_wallet_licensekey] rawPlanCode:",
      rawPlanCode,
      "normalized:",
      planCode,
      "userId:",
      userId,
    );
    const result = await buyWithWallet({
      userId,
      planCode,
      configType: "licensekey",
    });
    console.log("[pay_wallet_licensekey] result:", result);

    if (!result.ok) {
      if (result.code === ERROR_CODES.INVALID_PLAN) {
        return ctx.answerCbQuery("Invalid plan.");
      }

      if (result.code === ERROR_CODES.USER_NOT_FOUND) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ User record not found. Please run /start again.",
        );
      }

      if (result.code === ERROR_CODES.OUT_OF_STOCK) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ No License Keys are available. Please try again later.",
        );
      }

      if (result.code === ERROR_CODES.INSUFFICIENT_BALANCE) {
        return safeEditPurchaseTransition(
          ctx,
          "❌ Insufficient wallet balance. Please top up your wallet.",
        );
      }

      if (result.error) {
        console.error("License Key transaction aborted:", result.error);
      }

      return ctx.reply(
        "❌ Transaction failed. No funds were deducted.",
        kb.backToCustomerMenu(),
      );
    }

    await safeEditPurchaseTransition(
      ctx,
      "✅ Payment successful. Sending the License Key...",
    );

    await ctx.reply(
      `🎉 **License Key purchase complete!**\n\n⚡ **Step 3/3: Fulfillment**\n\n📦 Plan: ${result.plan.title}\n📎 Your License Key is attached below.`,
      {
        parse_mode: "Markdown",
        ...kb.backToCustomerMenu(),
      },
    );

    const primaryDelivery = await sendConfigWithRetry({
      ctx,
      configType: "licensekey",
      planTitle: result.plan.title,
      fulfillmentPayload: result.fulfillmentPayload,
    });

    const primaryDelivered = await persistDeliveryStatus({
      delivered: primaryDelivery.delivered,
      attempts: primaryDelivery.attempts,
      lastError: primaryDelivery.lastError,
      configId: result.configId,
      onDelivered: markConfigDelivered,
      onFailed: markConfigDeliveryFailed,
    });

    if (!primaryDelivered) {
      console.error("licensekey delivery failed:", primaryDelivery.lastError);
      await ctx.reply(
        "⚠️ Purchase completed, but License Key delivery failed. Please contact support.",
        kb.backToCustomerMenu(),
      );
    }

    await notifyRewardEvaluationIssue(ctx, result);

    const reward = result.reward;
    const rewardState = result.rewardState;
    if (!rewardState?.granted || !reward?.granted) {
      return;
    }

    const rewardConfigType =
      String(reward.rewardConfig.configType || "digitalpass").toLowerCase() === "licensekey"
        ? "licensekey"
        : "digitalpass";
    const rewardPlanTitle = reward.plan?.title || reward.rewardConfig.planCode;
    const rewardMessage = String(
      reward.settings?.rewardMessage || "🎁 You unlocked a daily reward.",
    ).trim();
    const rewardLimit = Number(reward.settings?.dailyPurchaseLimit || 0);
    const rewardText = [
      rewardMessage,
      "",
      `Today's purchase total: ${formatMoney(reward.totalPurchaseAmount)}`,
      `Reward threshold: ${formatMoney(rewardLimit)}`,
    ]
      .filter(Boolean)
      .join("\n");

    await ctx.reply(rewardText, kb.backToCustomerMenu());

    const rewardFilename = `${reward.rewardConfig.planCode}-${Date.now()}-reward.${rewardConfigType === "licensekey" ? "txt" : "digitalpass"}`;
    const rewardDelivery = await sendConfigWithRetry({
      ctx,
      configType: rewardConfigType,
      planTitle: rewardPlanTitle,
      fulfillmentPayload: reward.rewardConfig.fulfillmentPayload,
      filename: rewardFilename,
      caption:
        rewardConfigType === "digitalpass"
          ? buildConfigCaption({
              plan: { title: rewardPlanTitle },
              planCode: reward.rewardConfig.planCode,
              fulfillmentPayload: reward.rewardConfig.fulfillmentPayload,
              key1: reward.rewardConfig.key1,
              key2: reward.rewardConfig.key2,
              key3: reward.rewardConfig.key3,
            })
          : null,
    });

    const rewardDelivered = await persistDeliveryStatus({
      delivered: rewardDelivery.delivered,
      attempts: rewardDelivery.attempts,
      lastError: rewardDelivery.lastError,
      configId: reward.rewardConfig._id,
      onDelivered: markRewardConfigDelivered,
      onFailed: markRewardConfigDeliveryFailed,
    });

    if (rewardDelivered) {
      return;
    }

    console.error("reward config delivery failed:", rewardDelivery.lastError);
    await ctx.reply(
      rewardConfigType === "licensekey"
        ? "⚠️ Your daily reward was granted, but License Key delivery failed. Contact support to request another delivery."
        : "⚠️ Your daily reward was granted, but item delivery failed. Contact support to request another delivery.",
      kb.backToCustomerMenu(),
    );
  });
};
