const db = require("../../database");

/**
 * Get or create the default referral config
 */
async function getOrCreateDefaultConfig() {
  try {
    let config = await db.ReferralConfig.findOne({ key: "default" });
    if (!config) {
      config = new db.ReferralConfig({
        key: "default",
        milestoneTreshold: 5,
        rewardConfigType: "digitalpass", // Default: Digital Pass configs
        enabled: true,
      });
      await config.save();
    }
    return { ok: true, config };
  } catch (error) {
    console.error("[getOrCreateDefaultConfig] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Get the current referral config
 */
async function getConfig() {
  try {
    const config = await db.ReferralConfig.findOne({ key: "default" });
    if (!config) {
      return await getOrCreateDefaultConfig();
    }
    return { ok: true, config };
  } catch (error) {
    console.error("[getConfig] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Update the referral config (admin only)
 * Params: { milestoneTreshold, rewardConfigType, enabled }
 */
async function updateConfig(updates) {
  try {
    // Validate inputs
    if (updates.milestoneTreshold && updates.milestoneTreshold <= 0) {
      return { ok: false, error: "milestoneTreshold must be > 0" };
    }
    if (
      updates.rewardConfigType &&
      !["digitalpass", "licensekey"].includes(updates.rewardConfigType)
    ) {
      return { ok: false, error: "rewardConfigType must be 'digitalpass' or 'licensekey'" };
    }

    const config = await db.ReferralConfig.findOneAndUpdate(
      { key: "default" },
      { ...updates, updatedAt: new Date() },
      { returnDocument: "after", upsert: true },
    );

    return { ok: true, config };
  } catch (error) {
    console.error("[updateConfig] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Calculate which milestones should be rewarded for a given total invites
 * Returns array of milestone numbers: [5, 10, 15, ...]
 */
async function calculateMilestonesForTotal(totalInvites) {
  try {
    const configResult = await getConfig();
    if (!configResult.ok) return { ok: false, error: configResult.error };

    const { milestoneTreshold } = configResult.config;
    const milestones = [];

    // Calculate all milestones that should be reached
    for (let m = milestoneTreshold; m <= totalInvites; m += milestoneTreshold) {
      milestones.push(m);
    }

    return { ok: true, milestones };
  } catch (error) {
    console.error("[calculateMilestonesForTotal] Error:", error);
    return { ok: false, error };
  }
}

module.exports = {
  getOrCreateDefaultConfig,
  getConfig,
  updateConfig,
  calculateMilestonesForTotal,
  normalizeRewardConfigType,
  buildRewardConfigTypeFilter,
};

/**
 * Helper to normalize config type
 */
function normalizeRewardConfigType(value) {
  const normalized = String(value || "digitalpass")
    .trim()
    .toLowerCase();
  return normalized === "licensekey" ? "licensekey" : "digitalpass";
}

/**
 * Helper to build filter for config type (handles legacy records)
 */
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
