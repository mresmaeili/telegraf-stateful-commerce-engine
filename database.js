const mongoose = require("mongoose");

// MongoDB connection event logging
mongoose.connection.on("connected", () => {
  console.log("[MongoDB] Connected to database");
});
mongoose.connection.on("error", (err) => {
  console.error("[MongoDB] Connection error:", err);
});
mongoose.connection.on("disconnected", () => {
  console.warn("[MongoDB] Disconnected from database");
});
const config = require("./config");

const mongoConnectOptions = {
  // Assumes a long-running bot process with moderate concurrency.
  maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE || 50),
  minPoolSize: Number(process.env.MONGO_MIN_POOL_SIZE || 5),
  serverSelectionTimeoutMS: Number(
    process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || 5000,
  ),
  connectTimeoutMS: Number(process.env.MONGO_CONNECT_TIMEOUT_MS || 10000),
  socketTimeoutMS: Number(process.env.MONGO_SOCKET_TIMEOUT_MS || 30000),
  maxIdleTimeMS: Number(process.env.MONGO_MAX_IDLE_TIME_MS || 300000),
  waitQueueTimeoutMS: Number(process.env.MONGO_WAIT_QUEUE_TIMEOUT_MS || 5000),
};

mongoose
  .connect(config.MONGO_URI, mongoConnectOptions)
  .then(() => undefined)
  .catch((err) => {
    console.error("❌ DB Error:", err);
    process.exit(1);
  });

// 1. User Schema
const userSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true },
    balance: { type: Number, default: 0 },
    activeService: { type: String, default: "None" },
    hasReceivedTest: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// Inventory schema
const configSchema = new mongoose.Schema(
  {
    configType: {
      type: String,
      enum: ["digitalpass", "licensekey"],
      default: "digitalpass",
      index: true,
    },
    planCode: { type: String, required: true, index: true },
    fulfillmentPayload: { type: String, required: true },
    key1: { type: String, default: null },
    key2: { type: String, default: null },
    key3: { type: String, default: null },
    isSold: { type: Boolean, default: false, index: true },
    soldTo: { type: String, default: null },
    soldDate: { type: Date, default: null },
    deliveryStatus: {
      type: String,
      enum: ["pending", "delivered", "failed"],
      default: "pending",
      index: true,
    },
    deliveryAttempts: { type: Number, default: 0 },
    lastDeliveryError: { type: String, default: null },
    lastDeliveryAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Plan catalog
const planSchema = new mongoose.Schema(
  {
    planType: {
      type: String,
      enum: ["digitalpass", "licensekey"],
      default: "digitalpass",
      index: true,
    },
    code: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    priceNum: { type: Number, required: true, min: 1 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

// 3. Financial Transaction Schema
const transactionSchema = new mongoose.Schema({
  userId: { type: String, index: true },
  amount: Number,
  type: { type: String, enum: ["IN", "OUT"] }, // IN = topup, OUT = purchase
  category: {
    type: String,
    enum: ["topup", "purchase", "other"],
    default: "other",
    index: true,
  },
  description: String,
  date: { type: Date, default: Date.now },
});

// 4. Payment Settings Schema
const paymentSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: "default" },
    accountRef: { type: String, default: "" },
    recipientLabel: { type: String, default: "" },
  },
  { timestamps: true },
);

// 5.5 Reward Settings Schema
const rewardSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: "default" },
    enabled: { type: Boolean, default: false },
    dailyPurchaseLimit: { type: Number, default: 0 },
    rewardMessage: { type: String, default: "" },
    rewardConfigType: {
      type: String,
      enum: ["digitalpass", "licensekey"],
      default: "digitalpass",
      index: true,
    },
  },
  { timestamps: true },
);

// 5.6 Reward Config Schema
const rewardConfigSchema = new mongoose.Schema(
  {
    configType: {
      type: String,
      enum: ["digitalpass", "licensekey"],
      default: "digitalpass",
      index: true,
    },
    planCode: { type: String, required: true, index: true },
    fulfillmentPayload: { type: String, required: true },
    key1: { type: String, default: null },
    key2: { type: String, default: null },
    key3: { type: String, default: null },
    isClaimed: { type: Boolean, default: false, index: true },
    claimedTo: { type: String, default: null, index: true },
    claimedDateKey: { type: String, default: null, index: true },
    claimedAt: { type: Date, default: null },
    deliveryStatus: {
      type: String,
      enum: ["pending", "delivered", "failed"],
      default: "pending",
      index: true,
    },
    deliveryAttempts: { type: Number, default: 0 },
    lastDeliveryError: { type: String, default: null },
    lastDeliveryAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// 5.7 Reward Claim Schema
const rewardClaimSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    dateKey: { type: String, required: true, index: true },
    totalPurchaseAmount: { type: Number, default: 0 },
    rewardConfigId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RewardConfig",
      default: null,
    },
    claimedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// rewardClaimSchema.index({ userId: 1, dateKey: 1 }, { unique: true });

// 5. Banned User Schema
const bannedUserSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    reason: { type: String, default: "Manual admin ban" },
  },
  { timestamps: true },
);

// 6. Pending Order Schema
const pendingOrderSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    type: { type: String, required: true },
    amount: { type: Number, required: true },
  },
  { timestamps: true },
);

// 7. Top-up Request Schema
const topupRequestSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    amount: { type: Number, required: true },
    receiptPhotoId: { type: String, required: true },
    status: {
      type: String,
      enum: ["submitted", "approved", "rejected"],
      default: "submitted",
      index: true,
    },
    reviewedBy: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// 8. Support Ticket Schema
const supportTicketSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ["open", "waiting_admin", "waiting_user", "closed"],
      default: "open",
      index: true,
    },
    assignedAdmin: { type: String, default: null },
    lastMessageAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

// TTL index: auto-delete closed tickets 30 days after being closed
supportTicketSchema.index(
  { updatedAt: 1 },
  {
    expireAfterSeconds: 2592000,
    partialFilterExpression: { status: "closed" },
  },
);

// 9. Support Message Schema
const supportMessageSchema = new mongoose.Schema(
  {
    ticketId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SupportTicket",
      required: true,
      index: true,
    },
    senderType: {
      type: String,
      enum: ["user", "admin", "system"],
      required: true,
    },
    senderId: { type: String, default: null },
    text: { type: String, default: null },
    mediaType: { type: String, enum: ["photo", "document"], default: null },
    fileId: { type: String, default: null },
    fileName: { type: String, default: null },
    fileSize: { type: Number, default: null },
  },
  { timestamps: true },
);

// 10. Support Rate Limit Schema
const supportRateLimitSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    lastTicketCreatedAt: { type: Date, default: null },
    ticketCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

// 11. Affiliate Schema (Updated for config-based milestone rewards)
const affiliateSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    referralCode: { type: String, required: true, unique: true, index: true },
    referralLink: { type: String, required: true, unique: true },
    referredUsers: [
      {
        referredUserId: { type: String, required: true, index: true },
        joinedAt: { type: Date, default: Date.now },
      },
    ],
    totalInvites: { type: Number, default: 0 },
    rewardedMilestones: [
      {
        milestone: { type: Number, required: true },
        rewardedAt: { type: Date, default: Date.now },
        rewardConfigId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "RewardConfig",
          default: null,
        },
      },
    ],
  },
  { timestamps: true },
);

// 12. Affiliate Settings Schema
const affiliateSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: "default" },
  },
  { timestamps: true },
);

// 13. Referral Log Schema
const referralLogSchema = new mongoose.Schema(
  {
    referrerId: { type: String, required: true, index: true },
    referredUserId: { type: String, required: true, index: true },
    referralCode: { type: String, required: true, index: true },
    joinedAt: { type: Date, default: Date.now },
    firstPurchaseDate: { type: Date, default: null },
    status: {
      type: String,
      enum: ["pending", "converted"],
      default: "pending",
      index: true,
    },
  },
  { timestamps: true },
);

module.exports = {
  User: mongoose.model("User", userSchema),
  Config: mongoose.model("Config", configSchema),
  Plan: mongoose.model("Plan", planSchema),
  Transaction: mongoose.model("Transaction", transactionSchema),
  PaymentSettings: mongoose.model("PaymentSettings", paymentSettingsSchema),
  RewardSettings: mongoose.model("RewardSettings", rewardSettingsSchema),
  RewardConfig: mongoose.model("RewardConfig", rewardConfigSchema),
  RewardClaim: mongoose.model("RewardClaim", rewardClaimSchema),
  BannedUser: mongoose.model("BannedUser", bannedUserSchema),
  PendingOrder: mongoose.model("PendingOrder", pendingOrderSchema),
  TopupRequest: mongoose.model("TopupRequest", topupRequestSchema),
  SupportTicket: mongoose.model("SupportTicket", supportTicketSchema),
  SupportMessage: mongoose.model("SupportMessage", supportMessageSchema),
  SupportRateLimit: mongoose.model("SupportRateLimit", supportRateLimitSchema),
  Affiliate: mongoose.model("Affiliate", affiliateSchema),
  AffiliateSettings: mongoose.model(
    "AffiliateSettings",
    affiliateSettingsSchema,
  ),
  ReferralLog: mongoose.model("ReferralLog", referralLogSchema),
  testConfigs: [], // Optional: if you still use the manual test feature
};
