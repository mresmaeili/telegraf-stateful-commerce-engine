const mongoose = require("mongoose");
const db = require("../../database");
const { getPlanByCode, normalizePlanCode } = require("./planService");
const {
  isValidDigitalPassPayload,
  isValidLicenseKeyPayload,
} = require("../utils/configValidation");

function getUtcDayBounds(date = new Date()) {
  const start = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const dateKey = start.toISOString().slice(0, 10);
  return { start, end, dateKey };
}

function normalizeRewardConfigType(value) {
  const normalized = String(value || "digitalpass")
    .trim()
    .toLowerCase();
  return normalized === "licensekey" ? "licensekey" : "digitalpass";
}

function buildRewardConfigTypeFilter(configType) {
  const normalized = normalizeRewardConfigType(configType);
  if (normalized === "licensekey") {
    return { configType: "licensekey" };
  }

  // Legacy reward rows may not have configType; treat them as Digital Pass.
  return {
    $or: [
      { configType: "digitalpass" },
      { configType: { $exists: false } },
      { configType: null },
    ],
  };
}

function isValidRewardConfigData(fulfillmentPayload, configType) {
  if (configType === "licensekey") {
    return isValidLicenseKeyPayload(fulfillmentPayload);
  }

  return isValidDigitalPassPayload(fulfillmentPayload);
}

async function getRewardSettings() {
  const settings = await db.RewardSettings.findOneAndUpdate(
    { key: "default" },
    {
      $setOnInsert: {
        key: "default",
        enabled: false,
        dailyPurchaseLimit: 0,
        rewardMessage: "",
        rewardConfigType: "digitalpass",
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  ).lean();

  return settings;
}

async function updateRewardSettings({
  enabled,
  dailyPurchaseLimit,
  rewardMessage,
  rewardConfigType,
}) {
  const currentSettings = await getRewardSettings();
  const hasExplicitEnabled = typeof enabled === "boolean";

  const nextLimit =
    dailyPurchaseLimit === undefined || dailyPurchaseLimit === null
      ? Number(currentSettings?.dailyPurchaseLimit || 0)
      : Number(dailyPurchaseLimit);
  if (!Number.isSafeInteger(nextLimit) || nextLimit < 0) {
    return { ok: false, code: "INVALID_LIMIT" };
  }

  const normalizedMessage =
    rewardMessage === undefined || rewardMessage === null
      ? String(currentSettings?.rewardMessage || "").trim()
      : String(rewardMessage).trim();

  const nextRewardConfigType =
    rewardConfigType === undefined || rewardConfigType === null
      ? normalizeRewardConfigType(currentSettings?.rewardConfigType)
      : normalizeRewardConfigType(rewardConfigType);

  const settings = await db.RewardSettings.findOneAndUpdate(
    { key: "default" },
    {
      $set: {
        enabled: hasExplicitEnabled
          ? enabled
          : Boolean(currentSettings?.enabled),
        dailyPurchaseLimit: nextLimit,
        rewardMessage: normalizedMessage,
        rewardConfigType: nextRewardConfigType,
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  ).lean();

  return { ok: true, settings };
}

async function addRewardConfig({
  planCode,
  fulfillmentPayload,
  key1 = null,
  key2 = null,
  key3 = null,
  configType = "digitalpass",
}) {
  const normalizedPlanCode = normalizePlanCode(planCode);
  if (!normalizedPlanCode) {
    return { ok: false, code: "INVALID_PLAN_CODE" };
  }

  const normalizedRewardType = normalizeRewardConfigType(configType);
  const plan = await getPlanByCode(normalizedPlanCode, {
    planType: normalizedRewardType,
  });
  if (!plan) {
    return { ok: false, code: "PLAN_NOT_FOUND" };
  }

  const normalizedConfigData = String(fulfillmentPayload || "").trim();
  if (!normalizedConfigData) {
    return { ok: false, code: "EMPTY_CONFIG" };
  }

  if (!isValidRewardConfigData(normalizedConfigData, normalizedRewardType)) {
    return { ok: false, code: "INVALID_CONFIG_FORMAT" };
  }

  const rewardConfig = await db.RewardConfig.create({
    configType: normalizedRewardType,
    planCode: normalizedPlanCode,
    fulfillmentPayload: normalizedConfigData,
    key1,
    key2,
    key3,
    isClaimed: false,
    claimedTo: null,
    claimedDateKey: null,
    claimedAt: null,
    deliveryStatus: "pending",
    deliveryAttempts: 0,
    lastDeliveryError: null,
    lastDeliveryAt: null,
  });

  return { ok: true, plan, rewardConfig: rewardConfig.toObject() };
}

async function getRewardOverview() {
  const [
    settings,
    availableCount,
    totalCount,
    todayClaims,
    digitalpassAvailableCount,
    licensekeyAvailableCount,
  ] = await Promise.all([
    getRewardSettings(),
    db.RewardConfig.countDocuments({ isClaimed: false }),
    db.RewardConfig.countDocuments({}),
    db.RewardClaim.countDocuments({ dateKey: getUtcDayBounds().dateKey }),
    db.RewardConfig.countDocuments({
      isClaimed: false,
      ...buildRewardConfigTypeFilter("digitalpass"),
    }),
    db.RewardConfig.countDocuments({ isClaimed: false, configType: "licensekey" }),
  ]);

  const selectedType = normalizeRewardConfigType(settings?.rewardConfigType);
  const selectedTypeAvailableCount =
    selectedType === "licensekey" ? licensekeyAvailableCount : digitalpassAvailableCount;

  return {
    settings,
    availableCount,
    selectedTypeAvailableCount,
    totalCount,
    todayClaims,
    availableByType: {
      digitalpass: digitalpassAvailableCount,
      licensekey: licensekeyAvailableCount,
    },
  };
}

async function listRewardConfigs({ page = 1, pageSize = 10 } = {}) {
  const safePageSize = Math.max(1, Math.min(50, Number(pageSize) || 10));
  const filter = { isClaimed: false };
  const total = await db.RewardConfig.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const currentPage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const skip = (currentPage - 1) * safePageSize;

  const rows = await db.RewardConfig.find(filter)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(safePageSize)
    .lean();

  return {
    rows,
    total,
    totalPages,
    currentPage,
    pageSize: safePageSize,
  };
}

async function listRewardClaims({ page = 1, pageSize = 10 } = {}) {
  const safePageSize = Math.max(1, Math.min(50, Number(pageSize) || 10));
  const total = await db.RewardClaim.countDocuments({});
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const currentPage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const skip = (currentPage - 1) * safePageSize;

  const rows = await db.RewardClaim.find({})
    .sort({ claimedAt: -1 })
    .skip(skip)
    .limit(safePageSize)
    .populate("rewardConfigId")
    .lean();

  return {
    rows,
    total,
    totalPages,
    currentPage,
    pageSize: safePageSize,
  };
}

async function getTodayPurchaseTotal(userId) {
  const { start, end } = getUtcDayBounds();
  const rows = await db.Transaction.aggregate([
    {
      $match: {
        userId: String(userId),
        type: "OUT",
        date: {
          $gte: start,
          $lt: end,
        },
        $or: [
          { category: "purchase" },
          {
            category: { $exists: false },
            description: {
              $regex: /^(Digital Pass|License Key) Purchase /,
            },
          },
          {
            category: null,
            description: {
              $regex: /^(Digital Pass|License Key) Purchase /,
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
      },
    },
  ]);

  return rows.length ? Number(rows[0].total || 0) : 0;
}

async function evaluateDailyReward({ userId }) {
  const settings = await getRewardSettings();
  const dailyPurchaseLimit = Number(settings?.dailyPurchaseLimit || 0);
  const rewardConfigType = normalizeRewardConfigType(
    settings?.rewardConfigType,
  );

  if (!settings?.enabled || dailyPurchaseLimit <= 0) {
    return {
      ok: true,
      granted: false,
      reason: "DISABLED",
      settings,
    };
  }

  const totalPurchaseAmount = await getTodayPurchaseTotal(userId);
  if (totalPurchaseAmount < dailyPurchaseLimit) {
    return {
      ok: true,
      granted: false,
      reason: "BELOW_LIMIT",
      totalPurchaseAmount,
      settings,
    };
  }

  const { dateKey } = getUtcDayBounds();
  const maxClaims = Math.floor(totalPurchaseAmount / dailyPurchaseLimit);

  // Transaction isolation for claim check and creation
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    // Re-check claimsToday inside the transaction for isolation
    const claimsToday = await db.RewardClaim.countDocuments({
      userId: String(userId),
      dateKey,
    }).session(session);

    if (claimsToday >= maxClaims) {
      await session.abortTransaction();
      session.endSession();
      return {
        ok: true,
        granted: false,
        reason: "ALREADY_CLAIMED",
        totalPurchaseAmount,
        settings,
        claimsToday,
        maxClaims,
      };
    }

    const rewardConfig = await db.RewardConfig.findOneAndUpdate(
      { isClaimed: false, ...buildRewardConfigTypeFilter(rewardConfigType) },
      {
        $set: {
          isClaimed: true,
          claimedTo: String(userId),
          claimedDateKey: dateKey,
          claimedAt: new Date(),
          deliveryStatus: "pending",
          deliveryAttempts: 0,
          lastDeliveryError: null,
          lastDeliveryAt: null,
        },
      },
      {
        returnDocument: "after",
        session,
        sort: { createdAt: 1 },
      },
    );

    if (!rewardConfig) {
      await session.abortTransaction();
      session.endSession();
      return {
        ok: true,
        granted: false,
        reason: "NO_REWARD_CONFIG",
        totalPurchaseAmount,
        settings,
        claimsToday,
        maxClaims,
      };
    }

    const [claim] = await db.RewardClaim.create(
      [
        {
          userId: String(userId),
          dateKey,
          totalPurchaseAmount,
          rewardConfigId: rewardConfig._id,
          claimedAt: new Date(),
        },
      ],
      { session },
    );

    await session.commitTransaction();
    session.endSession();

    const claimedRewardConfigType = normalizeRewardConfigType(
      rewardConfig.configType,
    );
    const plan = await getPlanByCode(rewardConfig.planCode, {
      planType: claimedRewardConfigType,
    });

    return {
      ok: true,
      granted: true,
      reason: "CLAIMED",
      totalPurchaseAmount,
      settings,
      plan,
      rewardConfig: rewardConfig.toObject(),
      claim: claim.toObject(),
      claimsToday: claimsToday + 1,
      maxClaims,
    };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    return {
      ok: false,
      reason: "CLAIM_FAILED",
      message: "An error occurred while claiming the reward.",
      error,
    };
  }
}

async function markRewardConfigDelivered({ configId, attempts = 1 }) {
  try {
    await db.RewardConfig.updateOne(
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
  } catch (error) {
    console.error("Error in markRewardConfigDelivered:", error);
  }
}

async function markRewardConfigDeliveryFailed({
  configId,
  attempts = 1,
  errorMessage,
}) {
  await db.RewardConfig.updateOne(
    { _id: configId },
    {
      $set: {
        deliveryStatus: "failed",
        lastDeliveryError: String(
          errorMessage || "Unknown delivery error",
        ).slice(0, 500),
      },
      $inc: { deliveryAttempts: Math.max(1, Number(attempts) || 1) },
    },
  );
}

async function getRewardConfigById(configId) {
  return db.RewardConfig.findById(configId).lean();
}

module.exports = {
  getRewardSettings,
  updateRewardSettings,
  addRewardConfig,
  getRewardOverview,
  listRewardConfigs,
  listRewardClaims,
  getTodayPurchaseTotal,
  evaluateDailyReward,
  markRewardConfigDelivered,
  markRewardConfigDeliveryFailed,
  getRewardConfigById,
  getUtcDayBounds,
};
