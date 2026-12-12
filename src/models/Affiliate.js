// Affiliate schema
const mongoose = require('mongoose');

const AffiliateSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true },
    referralCode: { type: String, required: true, unique: true },
    referralLink: { type: String, required: true },
    referredUsers: [
      {
        referredUserId: { type: String, required: true },
        joinedAt: { type: Date, default: Date.now },
      },
    ],
    totalInvites: { type: Number, default: 0 },
    rewardedMilestones: [
      {
        milestone: { type: Number, required: true },
        rewardedAt: { type: Date, default: Date.now },
        rewardConfigId: { type: mongoose.Schema.Types.ObjectId, ref: 'RewardConfig' },
        configType: { type: String, enum: ['digitalpass', 'licensekey'] },
        planCode: { type: String },
      },
    ],
  },
  { timestamps: true },
);

module.exports = mongoose.model('Affiliate', AffiliateSchema);
