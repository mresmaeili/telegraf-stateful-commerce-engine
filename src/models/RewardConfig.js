// RewardConfig schema – pool of config rewards to be claimed
const mongoose = require('mongoose');

const RewardConfigSchema = new mongoose.Schema(
  {
    configType: { type: String, enum: ['digitalpass', 'licensekey'], required: true },
    planCode: { type: String }, // optional identifier for the plan
    isClaimed: { type: Boolean, default: false },
    claimedTo: { type: String }, // userId who claimed
    claimedAt: { type: Date },
    claimedDateKey: { type: String }, // YYYY-MM-DD
    deliveryStatus: { type: String, enum: ['pending', 'delivered', 'failed'], default: 'pending' },
    deliveryAttempts: { type: Number, default: 0 },
    lastDeliveryError: { type: String },
    lastDeliveryAt: { type: Date },
  },
  { timestamps: true },
);

module.exports = mongoose.model('RewardConfig', RewardConfigSchema);
