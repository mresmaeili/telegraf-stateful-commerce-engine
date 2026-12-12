const mongoose = require("mongoose");
const db = require("../../database");
const { getPlanByCode, normalizePlanCode } = require("./planService");
const { evaluateDailyReward } = require("./rewardService");
const {
  isValidDigitalPassPayload,
  isValidLicenseKeyPayload,
} = require("../utils/configValidation");

const ERROR_CODES = {
  INVALID_PLAN: "INVALID_PLAN",
  USER_NOT_FOUND: "USER_NOT_FOUND",
  OUT_OF_STOCK: "OUT_OF_STOCK",
  INSUFFICIENT_BALANCE: "INSUFFICIENT_BALANCE",
  TRANSACTION_FAILED: "TRANSACTION_FAILED",
};

function normalizeDeliveryError(errorMessage) {
  return String(errorMessage || "Unknown delivery error").slice(0, 500);
}

function normalizeOperationalError(errorMessage) {
  return String(
    errorMessage?.description ||
      errorMessage?.message ||
      errorMessage ||
      "Unknown operational error",
  ).slice(0, 500);
}

async function buyWithWallet({ userId, planCode, configType = "digitalpass" }) {
  const normalizedConfigType =
    String(configType || "digitalpass").toLowerCase() === "licensekey" ? "licensekey" : "digitalpass";
  const normalizedPlanCode = normalizePlanCode(planCode);
  // Debug: log plan lookup filter
  console.log("[buyWithWallet] Looking up plan with:", {
    code: normalizedPlanCode,
    planType: normalizedConfigType,
    isActive: true,
  });
  const plan = await getPlanByCode(normalizedPlanCode, {
    planType: normalizedConfigType,
  });
  console.log("[buyWithWallet] Plan lookup result:", plan);
  if (!plan) {
    console.warn(
      "[buyWithWallet] Plan not found for code:",
      normalizedPlanCode,
      "type:",
      normalizedConfigType,
    );
    return { ok: false, code: ERROR_CODES.INVALID_PLAN };
  }

  const configTypeFilter =
    normalizedConfigType === "digitalpass"
      ? { $or: [{ configType: "digitalpass" }, { configType: { $exists: false } }] }
      : { configType: "licensekey" };

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const user = await db.User.findOne({ userId }).session(session);
    let availableConfig = null;
    let cursorId = null;

    // Scan inventory in chunks to avoid missing valid rows behind malformed early entries.
    while (!availableConfig) {
      const chunkFilter = {
        planCode: normalizedPlanCode,
        isSold: false,
        ...configTypeFilter,
        ...(cursorId ? { _id: { $gt: cursorId } } : {}),
      };

      const availableConfigs = await db.Config.find(chunkFilter)
        .sort({ _id: 1 })
        .limit(100)
        .session(session);

      if (!availableConfigs.length) {
        break;
      }

      availableConfig = availableConfigs.find((row) => {
        if (normalizedConfigType === "licensekey") {
          return isValidLicenseKeyPayload(row.fulfillmentPayload);
        }
        return isValidDigitalPassPayload(row.fulfillmentPayload);
      });

      cursorId = availableConfigs[availableConfigs.length - 1]._id;
    }

    if (!user) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, code: ERROR_CODES.USER_NOT_FOUND };
    }

    if (!availableConfig) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, code: ERROR_CODES.OUT_OF_STOCK };
    }

    if (user.balance < plan.priceNum) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, code: ERROR_CODES.INSUFFICIENT_BALANCE };
    }

    user.balance -= plan.priceNum;
    user.activeService =
      normalizedConfigType === "licensekey"
        ? `✅ [License Key] ${plan.title}`
        : `✅ ${plan.title}`;
    await user.save({ session });

    availableConfig.isSold = true;
    availableConfig.soldTo = userId;
    availableConfig.soldDate = new Date();
    availableConfig.deliveryStatus = "pending";
    availableConfig.deliveryAttempts = 0;
    availableConfig.lastDeliveryError = null;
    availableConfig.lastDeliveryAt = null;
    await availableConfig.save({ session });

    await db.Transaction.create(
      [
        {
          userId,
          amount: plan.priceNum,
          type: "OUT",
          category: "purchase",
          description:
            normalizedConfigType === "licensekey"
              ? `License Key Purchase ${plan.title}`
              : `Digital Pass Purchase ${plan.title}`,
        },
      ],
      { session },
    );

    await session.commitTransaction();
    session.endSession();

    let reward = null;
    let rewardState = {
      status: "not_evaluated",
      granted: false,
      reason: "NOT_EVALUATED",
      error: null,
    };
    try {
      reward = await evaluateDailyReward({ userId });

      if (reward?.ok === false) {
        rewardState = {
          status: "failed",
          granted: false,
          reason: String(reward.reason || "EVALUATION_FAILED"),
          error: normalizeOperationalError(reward.error || reward.reason),
        };
      } else {
        const granted = Boolean(reward?.granted);
        rewardState = {
          status: granted ? "granted" : "not_granted",
          granted,
          reason: String(
            reward?.reason || (granted ? "CLAIMED" : "NOT_GRANTED"),
          ),
          error: null,
        };
      }
    } catch (error) {
      rewardState = {
        status: "failed",
        granted: false,
        reason: "EVALUATION_EXCEPTION",
        error: normalizeOperationalError(error),
      };
      console.error("reward evaluation error:", rewardState.error);
    }

    return {
      ok: true,
      plan,
      planCode: normalizedPlanCode,
      configId: availableConfig._id.toString(),
      configType: normalizedConfigType,
      fulfillmentPayload: availableConfig.fulfillmentPayload,
      key1: availableConfig.key1 || null,
      key2: availableConfig.key2 || null,
      key3: availableConfig.key3 || null,
      reward,
      rewardState,
    };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    return { ok: false, code: ERROR_CODES.TRANSACTION_FAILED, error };
  }
}

async function markConfigDelivered({ configId, attempts = 1 }) {
  await db.Config.updateOne(
    { _id: configId },
    {
      $set: {
        deliveryStatus: "delivered",
        lastDeliveryAt: new Date(),
        lastDeliveryError: null,
      },
      $inc: { deliveryAttempts: Math.max(1, Number(attempts) || 1) },
    },
  );
}

async function markConfigDeliveryFailed({
  configId,
  attempts = 1,
  errorMessage,
}) {
  await db.Config.updateOne(
    { _id: configId },
    {
      $set: {
        deliveryStatus: "failed",
        lastDeliveryError: normalizeDeliveryError(errorMessage),
      },
      $inc: { deliveryAttempts: Math.max(1, Number(attempts) || 1) },
    },
  );
}

async function getLatestUndeliveredConfigForUser(userId) {
  return db.Config.findOne({
    soldTo: String(userId),
    isSold: true,
    $or: [
      { deliveryStatus: { $exists: false } },
      { deliveryStatus: "pending" },
      { deliveryStatus: "failed" },
    ],
  })
    .sort({ soldDate: -1, createdAt: -1 })
    .lean();
}

module.exports = {
  ERROR_CODES,
  buyWithWallet,
  markConfigDelivered,
  markConfigDeliveryFailed,
  getLatestUndeliveredConfigForUser,
  isValidDigitalPassPayload,
  isValidLicenseKeyPayload,
};
