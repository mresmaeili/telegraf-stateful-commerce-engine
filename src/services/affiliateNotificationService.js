/**
 * Affiliate Notification Service
 * Sends Telegram notifications for referral events
 */

/**
 * Notify referrer that someone joined via their referral link
 */
async function notifyNewReferral(ctx, referrerId, referredUserId) {
  try {
    if (!ctx || !ctx.telegram) {
      const msg = "No Telegram context for new referral notification.";
      console.warn("[affiliateNotifications]", msg);
      return { ok: false, error: msg };
    }

    const message = `🎉 **Someone joined using your referral link**

👤 **User ID:** \`${referredUserId}\`

📊 View your referral statistics in the **📊 Referral statistics** menu.`;

    await ctx.telegram.sendMessage(referrerId, message, {
      parse_mode: "Markdown",
    });

    console.log(
      `[affiliateNotifications] Sent new referral notification to ${referrerId}`,
    );
    return { ok: true };
  } catch (error) {
    const userMessage = formatNotificationError(
      error,
      "Could not send the new referral notification.",
    );
    console.error(
      "[affiliateNotifications] Error sending new referral notification:",
      error,
    );
    return { ok: false, error: userMessage };
  }
}

/**
 * Notify referrer that they unlocked a milestone reward
 */
async function notifyMilestoneUnlocked(ctx, referrerId, milestone, configType) {
  try {
    if (!ctx || !ctx.telegram) {
      const msg = "No Telegram context for milestone notification.";
      console.warn("[affiliateNotifications]", msg);
      return { ok: false, error: msg };
    }

    const configEmoji = configType === "licensekey" ? "🔵" : "🟢";
    const configLabel = configType === "licensekey" ? "License Key" : "Digital Pass";

    const message = `🏆 **Referral milestone reached**

${configEmoji} You reached **${milestone} referrals** and earned a **${configLabel}** item.

📋 Open the referral menu and choose **📥 My rewards** to retrieve it.`;

    await ctx.telegram.sendMessage(referrerId, message, {
      parse_mode: "Markdown",
    });

    console.log(
      `[affiliateNotifications] Sent milestone notification to ${referrerId} for milestone ${milestone}`,
    );
    return { ok: true };
  } catch (error) {
    const userMessage = formatNotificationError(
      error,
      "Could not send the reward notification.",
    );
    console.error(
      "[affiliateNotifications] Error sending milestone notification:",
      error,
    );
    return { ok: false, error: userMessage };
  }
}

/**
 * Notify the user that reward delivery failed.
 * Offers option to manually retry
 */
async function notifyConfigDeliveryFailed(
  ctx,
  userId,
  configType,
  planCode,
  attempt,
) {
  try {
    if (!ctx || !ctx.telegram) {
      const msg = "No Telegram context for delivery failed notification.";
      console.warn("[affiliateNotifications]", msg);
      return { ok: false, error: msg };
    }

    const configLabel = configType === "licensekey" ? "License Key" : "Digital Pass";
    const message = `⚠️ **Item delivery failed**

The **${configLabel}** item for plan \`${planCode}\` could not be delivered on attempt **${attempt}**.

💡 Retry from the referral menu using **📥 My rewards**.`;

    await ctx.telegram.sendMessage(userId, message, {
      parse_mode: "Markdown",
    });

    console.log(
      `[affiliateNotifications] Sent delivery failed notification to ${userId}`,
    );
    return { ok: true };
  } catch (error) {
    const userMessage = formatNotificationError(
      error,
      "Could not send the delivery failure notification.",
    );
    console.error(
      "[affiliateNotifications] Error sending delivery failed notification:",
      error,
    );
    return { ok: false, error: userMessage };
  }
}

/**
 * Send Telegram notification with error handling
 * Generic function for custom messages
 */
async function sendNotification(ctx, userId, message, parseMode = "Markdown") {
  try {
    if (!ctx || !ctx.telegram) {
      const msg = "No Telegram context for notification.";
      console.warn("[affiliateNotifications]", msg);
      return { ok: false, error: msg };
    }

    await ctx.telegram.sendMessage(userId, message, {
      parse_mode: parseMode,
    });

    return { ok: true };
  } catch (error) {
    const userMessage = formatNotificationError(error, "Could not send the notification.");
    console.error(
      "[affiliateNotifications] Error sending notification:",
      error,
    );
    return { ok: false, error: userMessage };
  }
}
// Helper to format user-friendly error messages for notification failures
function formatNotificationError(error, fallback) {
  if (!error) return fallback;
  if (typeof error === "string") return error;
  if (error.description && typeof error.description === "string") {
    // Telegram API error
    if (
      /blocked by the user|chat not found|user is deactivated/i.test(
        error.description,
      )
    ) {
      return "❌ The user cannot receive messages (blocked or deactivated).";
    }
    if (/too many requests|429/i.test(error.description)) {
      return "⏳ Telegram rate limit reached. Try again later.";
    }
    return error.description;
  }
  if (error.message && typeof error.message === "string") {
    return error.message;
  }
  return fallback;
}

module.exports = {
  notifyNewReferral,
  notifyMilestoneUnlocked,
  notifyConfigDeliveryFailed,
  sendNotification,
};
