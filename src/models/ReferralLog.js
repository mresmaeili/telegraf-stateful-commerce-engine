// ReferralLog schema – audit trail of each referral event
const mongoose = require('mongoose');

const ReferralLogSchema = new mongoose.Schema(
  {
    referrerId: { type: String, required: true },
    referredUserId: { type: String, required: true },
    referralCode: { type: String, required: true },
    joinedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

module.exports = mongoose.model('ReferralLog', ReferralLogSchema);
