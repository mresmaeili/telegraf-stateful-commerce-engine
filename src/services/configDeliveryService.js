const db = require("../../database");
const { Markup } = require("telegraf");
const { formatDateISO } = require("../utils/formatters");

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 5000;

/**
 * Deliver one inventory item to a user and record delivery status.
 */
async function deliverConfigToUser(ctx, userId, rewardConfig) {
  try {
    if (!ctx || !ctx.telegram) {
      throw new Error("Telegram context not available for delivery");
    }

    const configType = rewardConfig.configType === "licensekey" ? "License Key" : "Digital Pass";
    const filename = `${configType}_${rewardConfig.planCode}_${Date.now()}.txt`;

    // Send the fulfillment payload as a document.
    await ctx.telegram.sendDocument(userId, {
      source: Buffer.from(rewardConfig.fulfillmentPayload, "utf8"),
      filename,
    });

    // Send text message with details
    const message = `✅ **${configType} item delivered**

📋 **Plan:** \`${rewardConfig.planCode}\`
🔑 **Product type:** ${configType}
📅 **Delivered:** ${formatDateISO(new Date())}

${rewardConfig.key1 ? `🔑 **Key 1:** \`${rewardConfig.key1}\`` : ""}
${rewardConfig.key2 ? `🔑 **Key 2:** \`${rewardConfig.key2}\`` : ""}

✨ Save the attached file for your records.`;

    await ctx.telegram.sendMessage(userId, message, {
      parse_mode: "Markdown",
    });

    // Update RewardConfig as delivered
    await db.RewardConfig.updateOne(
      { _id: rewardConfig._id },
      {
        $set: {
          deliveryStatus: "delivered",
          lastDeliveryAt: new Date(),
          lastDeliveryError: null,
        },
        $inc: { deliveryAttempts: 1 },
      },
    );

    console.log(
      `[configDeliveryService] Config ${rewardConfig._id} delivered to user ${userId}`,
    );

    return { ok: true, delivered: true };
  } catch (error) {
    const errorMessage = String(error?.description || error?.message || error);
    console.error(
      `[configDeliveryService] Failed to deliver config to ${userId}:`,
      errorMessage,
    );
    return { ok: false, error: errorMessage, delivered: false };
  }
}

/**
 * Mark a config as failed delivery
 * Increments attempt counter and marks as failed after max retries
 */
async function markConfigDeliveryFailed(configId, errorMessage, attempts = 1) {
  try {
    const isMaxRetries = attempts >= MAX_RETRIES;
    const status = isMaxRetries ? "failed" : "pending";

    await db.RewardConfig.updateOne(
      { _id: configId },
      {
        $set: {
          deliveryStatus: status,
          lastDeliveryError: String(errorMessage).slice(0, 500),
          lastDeliveryAt: new Date(),
        },
        $inc: { deliveryAttempts: 1 },
      },
    );

    if (isMaxRetries) {
      console.warn(
        `[configDeliveryService] Config ${configId} marked as failed after ${attempts} attempts`,
      );
    }

    return { ok: true, isMaxRetries };
  } catch (error) {
    console.error(
      "[configDeliveryService] Error marking delivery failed:",
      error,
    );
    return { ok: false, error };
  }
}

/**
 * Process pending config deliveries
 * Retrieves pending configs and attempts delivery
 * Respects rate limits with per-message delays
 */
async function processPendingDeliveries(ctx, limit = 10) {
  if (!ctx || !ctx.telegram) {
    return { ok: false, error: "Telegram context required for delivery" };
  }

  try {
    // Find pending configs, oldest first
    const pendingConfigs = await db.RewardConfig.find({
      deliveryStatus: "pending",
      deliveryAttempts: { $lt: MAX_RETRIES },
    })
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean();

    if (pendingConfigs.length === 0) {
      return {
        ok: true,
        processed: 0,
        delivered: 0,
        failed: 0,
        message: "No pending configs",
      };
    }

    console.log(
      `[configDeliveryService] Processing ${pendingConfigs.length} pending configs`,
    );

    let delivered = 0;
    let failed = 0;

    for (const config of pendingConfigs) {
      try {
        const userId = config.claimedTo;
        if (!userId) {
          console.warn(
            `[configDeliveryService] Config ${config._id} has no claimedTo user`,
          );
          await markConfigDeliveryFailed(config._id, "No user assigned", 999);
          failed++;
          continue;
        }

        // Fetch full config (not lean) for delivery
        const fullConfig = await db.RewardConfig.findById(config._id);
        if (!fullConfig) {
          console.warn(
            `[configDeliveryService] Config ${config._id} not found`,
          );
          failed++;
          continue;
        }

        const result = await deliverConfigToUser(ctx, userId, fullConfig);

        if (result.ok) {
          delivered++;
        } else {
          await markConfigDeliveryFailed(
            config._id,
            result.error,
            config.deliveryAttempts + 1,
          );
          failed++;
        }

        // Rate limiting: 100ms delay between sends to avoid Telegram rate limits
        await new Promise((resolve) => setTimeout(resolve, 100));
      } catch (error) {
        console.error(
          "[configDeliveryService] Error processing config:",
          error,
        );
        await markConfigDeliveryFailed(
          config._id,
          String(error?.message || error),
          config.deliveryAttempts + 1,
        );
        failed++;
      }
    }

    console.log(
      `[configDeliveryService] Delivery batch complete: ${delivered} delivered, ${failed} failed`,
    );

    return {
      ok: true,
      processed: pendingConfigs.length,
      delivered,
      failed,
      batch: pendingConfigs.map((c) => ({
        configId: c._id.toString().slice(-8),
        userId: c.claimedTo,
        planCode: c.planCode,
      })),
    };
  } catch (error) {
    console.error("[configDeliveryService] Error processing pending:", error);
    return { ok: false, error, processed: 0 };
  }
}

/**
 * Get delivery status for a user's earned configs
 */
async function getUserConfigStatus(userId) {
  try {
    const configs = await db.RewardConfig.find({ claimedTo: userId }).lean();

    return {
      ok: true,
      configs: configs.map((c) => ({
        id: c._id.toString().slice(-8),
        configType: c.configType,
        planCode: c.planCode,
        deliveryStatus: c.deliveryStatus,
        deliveryAttempts: c.deliveryAttempts,
        claimedAt: c.claimedAt,
        lastDeliveryAt: c.lastDeliveryAt,
        lastDeliveryError: c.lastDeliveryError,
        hasCredentials: Boolean(c.key1 && c.key2),
      })),
    };
  } catch (error) {
    console.error("[configDeliveryService] Error getting user status:", error);
    return { ok: false, error };
  }
}

/**
 * Manually resend a config to user
 * Resets delivery status to pending for retry
 */
async function manuallyResendConfig(configId, userId) {
  try {
    const config = await db.RewardConfig.findById(configId);

    if (!config) {
      return { ok: false, error: "Config not found" };
    }

    if (config.claimedTo !== userId) {
      return { ok: false, error: "Unauthorized" };
    }

    // Reset to pending for retry
    await db.RewardConfig.updateOne(
      { _id: configId },
      {
        $set: {
          deliveryStatus: "pending",
          lastDeliveryError: null,
          deliveryAttempts: 0,
        },
      },
    );

    return { ok: true, message: "Config marked for resend" };
  } catch (error) {
    console.error("[configDeliveryService] Error resending config:", error);
    return { ok: false, error };
  }
}

module.exports = {
  deliverConfigToUser,
  markConfigDeliveryFailed,
  processPendingDeliveries,
  getUserConfigStatus,
  manuallyResendConfig,
  MAX_RETRIES,
};
