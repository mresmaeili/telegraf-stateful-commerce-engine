// ReferralConfig schema
const mongoose = require('mongoose');

const ReferralConfigSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    milestoneTreshold: { type: Number, default: 5 },
    rewardConfigType: { type: String, enum: ['digitalpass', 'licensekey'], default: 'digitalpass' },
    enabled: { type: Boolean, default: true },
  },
  { timestamps: true },
);

module.exports = mongoose.model('ReferralConfig', ReferralConfigSchema);
