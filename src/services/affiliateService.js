const db = require("../../database");
const mongoose = require("mongoose");
const referralConfigService = require("./referralConfigService");

/**
 * Generate a unique referral code (8 alphanumeric characters)
 */
function generateReferralCode() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0<user_id>";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

/**
 * Create a new affiliate record for a user
 */
async function createAffiliateRecord(userId, botUsername) {
  try {
    // Check if affiliate already exists
    const existing = await db.Affiliate.findOne({ userId });
    if (existing) {
      return { ok: true, affiliate: existing };
    }

    // Generate unique referral code
    let referralCode;
    let isUnique = false;
    while (!isUnique) {
      referralCode = generateReferralCode();
      const count = await db.Affiliate.countDocuments({ referralCode });
      isUnique = count === 0;
    }

    // Build referral link
    const referralLink = `https://t.me/${botUsername}?start=ref_${referralCode}`;

    // Create affiliate record
    const affiliate = new db.Affiliate({
      userId,
      referralCode,
      referralLink,
      referredUsers: [],
      totalInvites: 0,
      rewardedMilestones: [],
    });

    await affiliate.save();
    return { ok: true, affiliate };
  } catch (error) {
    console.error("[createAffiliateRecord] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Get affiliate record for a user (create if not exists)
 */
async function getOrCreateAffiliateRecord(userId, botUsername) {
  try {
    let affiliate = await db.Affiliate.findOne({ userId });

    if (!affiliate) {
      const result = await createAffiliateRecord(userId, botUsername);
      return result;
    }

    return { ok: true, affiliate };
  } catch (error) {
    console.error("[getOrCreateAffiliateRecord] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Record a new referral when a user signs up
 * Automatically checks for and grants rewards at milestone intervals
 */
async function recordReferral(referrerId, newUserId, referralCode) {
  // Validate referral code format
  if (!/^[A-Z0-9]{8}$/.test(referralCode)) {
    return { ok: false, error: "Referral code format invalid" };
  }
  // Fraud detection: prevent self-referral
  if (String(referrerId) === String(newUserId)) {
    return {
      ok: false,
      error: "Self-referrals are not allowed.",
    };
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    // Verify the referral code belongs to the referrer
    const affiliate = await db.Affiliate.findOne({
      userId: referrerId,
      referralCode,
    }).session(session);

    if (!affiliate) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, error: "Invalid referral code" };
    }

    // Check if this referred user already exists in the record
    const alreadyReferred = affiliate.referredUsers.some(
      (ref) => ref.referredUserId === newUserId,
    );

    if (alreadyReferred) {
      await session.abortTransaction();
      session.endSession();
      return { ok: true, message: "User already referred" };
    }

    // Add to referredUsers array
    affiliate.referredUsers.push({
      referredUserId: newUserId,
      joinedAt: new Date(),
    });

    affiliate.totalInvites = affiliate.referredUsers.length;
    await affiliate.save({ session });

    // Log the referral
    await db.ReferralLog.create(
      [
        {
          referrerId,
          referredUserId: newUserId,
          referralCode,
          joinedAt: new Date(),
        },
      ],
      { session },
    );

    await session.commitTransaction();
    session.endSession();

    // Now check for newly earned milestones and auto-grant rewards
    const rewardResult = await autoGrantRewardsForMilestones(referrerId);

    return {
      ok: true,
      affiliate,
      newMilestonesReached: rewardResult.ok ? rewardResult.newMilestones : [],
      rewardError: rewardResult.ok ? null : rewardResult.error,
    };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error("[recordReferral] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Check affiliate's total invites against current config and auto-grant rewards
 * This ensures idempotency: only rewards milestones not yet in rewardedMilestones array
 * Rewards are RewardConfig entries instead of wallet credit
 */
async function autoGrantRewardsForMilestones(userId) {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    // Get current config
    const configResult = await referralConfigService.getConfig();
    if (!configResult.ok) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, error: "Failed to get referral config" };
    }

    const config = configResult.config;
    const affiliate = await db.Affiliate.findOne({ userId }).session(session);

    if (!affiliate) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, error: "Affiliate record not found" };
    }

    // Get config type filter helper
    const { buildRewardConfigTypeFilter } = referralConfigService;
    const configTypeFilter = buildRewardConfigTypeFilter(
      config.rewardConfigType,
    );

    const { milestoneTreshold, rewardConfigType, enabled } = config;

    if (!enabled) {
      await session.abortTransaction();
      session.endSession();
      return {
        ok: true,
        newMilestones: [],
        message: "Referral rewards disabled",
      };
    }

    const totalInvites = affiliate.totalInvites;
    const newMilestones = [];
    const rewardedMilestoneNumbers = affiliate.rewardedMilestones.map(
      (m) => m.milestone,
    );

    // Check each potential milestone
    for (let m = milestoneTreshold; m <= totalInvites; m += milestoneTreshold) {
      // Only reward if not already rewarded (idempotency)
      if (!rewardedMilestoneNumbers.includes(m)) {
        // Find and claim available reward config
        const rewardConfig = await db.RewardConfig.findOneAndUpdate(
          { isClaimed: false, ...configTypeFilter },
          {
            $set: {
              isClaimed: true,
              claimedTo: String(userId),
              claimedDateKey: new Date().toISOString().slice(0, 10),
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
          // No configs available, log error but continue
          console.warn(
            `[autoGrantRewardsForMilestones] No ${rewardConfigType} config available for user ${userId} milestone ${m}`,
          );
          continue;
        }

        // Add milestone reward entry
        affiliate.rewardedMilestones.push({
          milestone: m,
          rewardedAt: new Date(),
          rewardConfigId: rewardConfig._id,
        });
        newMilestones.push(m);

        // Create RewardClaim record for tracking
        await db.RewardClaim.create(
          [
            {
              userId,
              dateKey: new Date().toISOString().slice(0, 10),
              totalPurchaseAmount: 0,
              rewardConfigId: rewardConfig._id,
              claimedAt: new Date(),
            },
          ],
          { session },
        );

        // Log transaction for accounting
        await db.Transaction.create(
          [
            {
              userId,
              amount: 0,
              type: "IN",
              category: "other",
              description: `Referral Reward - Milestone ${m} (${m} invites) - Config ID: ${rewardConfig._id}`,
            },
          ],
          { session },
        );
      }
    }

    // Save affiliate with updated rewardedMilestones
    await affiliate.save({ session });
    await session.commitTransaction();
    session.endSession();

    return { ok: true, newMilestones };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error("[autoGrantRewardsForMilestones] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Recalculate rewards for a user (useful if config changes)
 * WARNING: Can result in duplicate rewards if called carelessly
 * Only recalculate if you've verified the user's state
 */
async function recalculateRewards(userId) {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const affiliate = await db.Affiliate.findOne({ userId }).session(session);
    if (!affiliate) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, error: "Affiliate record not found" };
    }

    // Clear rewardedMilestones and recalculate
    affiliate.rewardedMilestones = [];
    await affiliate.save({ session });

    await session.commitTransaction();
    session.endSession();

    // Now auto-grant rewards with fresh state
    const rewardResult = await autoGrantRewardsForMilestones(userId);
    return rewardResult;
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error("[recalculateRewards] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Get affiliate statistics
 */
async function getAffiliateStats(userId) {
  try {
    const affiliate = await db.Affiliate.findOne({ userId }).populate({
      path: "rewardedMilestones.rewardConfigId",
      model: "RewardConfig",
    });
    if (!affiliate) {
      return { ok: false, error: "No affiliate record" };
    }

    // Get current config for milestone info
    const configResult = await referralConfigService.getConfig();
    const config = configResult.ok
      ? configResult.config
      : {
          milestoneTreshold: 5,
          rewardConfigType: "digitalpass",
        };

    const stats = {
      referralCode: affiliate.referralCode,
      referralLink: affiliate.referralLink,
      totalInvites: affiliate.totalInvites,
      rewardedMilestones: affiliate.rewardedMilestones.map((m) => ({
        milestone: m.milestone,
        rewardedAt: m.rewardedAt,
        rewardConfigId: m.rewardConfigId?._id || null,
        configType: m.rewardConfigId?.configType || config.rewardConfigType,
        planCode: m.rewardConfigId?.planCode || null,
      })),
      totalRewardsEarned: affiliate.rewardedMilestones.length,
      config: {
        milestoneTreshold: config.milestoneTreshold,
        rewardConfigType: config.rewardConfigType,
      },
      referredUsersList: affiliate.referredUsers.map((ref) => ({
        userId: ref.referredUserId,
        joinedAt: ref.joinedAt,
      })),
    };

    return { ok: true, stats };
  } catch (error) {
    console.error("[getAffiliateStats] Error:", error);
    return { ok: false, error };
  }
}

/**
 * Extract referral code from start payload
 * Format: /start ref_ABC123XY
 */
function extractReferralCodeFromPayload(payload) {
  if (!payload) return null;
  const match = String(payload).match(/^ref_([A-Z0-9]+)$/i);
  return match ? match[1] : null;
}

/**
 * Resolve referrer ID from referral code
 */
async function getReferrerIdFromCode(referralCode) {
  // Validate referral code format
  if (!/^[A-Z0-9]{8}$/.test(referralCode)) {
    return null;
  }
  try {
    const affiliate = await db.Affiliate.findOne({ referralCode });
    return affiliate ? affiliate.userId : null;
  } catch (error) {
    console.error("[getReferrerIdFromCode] Error:", error);
    return null;
  }
}

module.exports = {
  createAffiliateRecord,
  getOrCreateAffiliateRecord,
  recordReferral,
  autoGrantRewardsForMilestones,
  recalculateRewards,
  getAffiliateStats,
  extractReferralCodeFromPayload,
  getReferrerIdFromCode,
};
