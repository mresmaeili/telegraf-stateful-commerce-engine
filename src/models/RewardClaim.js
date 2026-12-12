// RewardClaim schema – records each time a user receives a reward (daily or referral)
const mongoose = require('mongoose');

const RewardClaimSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true },
    rewardConfigId: { type: mongoose.Schema.Types.ObjectId, ref: 'RewardConfig', required: true },
    source: { type: String, enum: ['daily', 'referral'], required: true }, // new field to differentiate
    claimedAt: { type: Date, default: Date.now },
    dateKey: { type: String, required: true }, // YYYY-MM-DD for easy aggregation
    totalPurchaseAmount: { type: Number, default: 0 }, // used for daily‑gift accounting
  },
  { timestamps: true },
);

module.exports = mongoose.model('RewardClaim', RewardClaimSchema);
