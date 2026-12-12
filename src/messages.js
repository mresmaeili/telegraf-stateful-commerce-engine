module.exports = {
  GENERIC_INTERNAL_ERROR: "❌ An unexpected error occurred. Please try again.",
  AFFILIATE_LOAD_ERROR: "❌ Could not load referral information.",
  AFFILIATE_RECORD_LOAD_ERROR: "❌ Could not load the referral record.",
  AFFILIATE_MESSAGE: "Referral information is unavailable.",
  WALLET_TOPUP_INSTRUCTIONS:
    "💳 **Wallet | Step 2/2: Payment**\n\n💰 Amount due: `{amount}`\n\n📋 **Payment details:**\n1️⃣ Pay the exact amount using the configured payment provider.\n\nReference: `{accountRef}`\n\nRecipient: **{recipientLabel}**\n\n2️⃣ Then send a screenshot of your receipt below.",
  WALLET_TOPUP_CUSTOM_PROMPT:
    "💳 **Wallet top-up | Custom amount**\n\n✍️ Enter the top-up amount using digits only.\n\n💡 Valid range: **50,000** to **10,000,000**\n\n📝 Example: `10000000`",
  WALLET_TOPUP_AMOUNT_INVALID: "❌ The selected amount is invalid.",
  WALLET_TOPUP_TOO_SMALL:
    "❌ The amount is too small.\n\n💡 Minimum: **50,000**\n📝 Entered: {amount}",
  WALLET_TOPUP_TOO_BIG:
    "❌ The amount is too large.\n\n💡 Maximum: **10,000,000,000**\n📝 Entered: {amount}",
  WALLET_TOPUP_SUCCESS: "✅ Amount selected.",
  WALLET_TOPUP_RECEIPT_ERROR:
    "❌ Could not prepare the top-up. Please try again.",
  WALLET_TOPUP_GENERIC_ERROR:
    "❌ A system error occurred. Please try again in five minutes.",
  DIGITAL_PASS_PLAN_LIST_HEADER:
    "📡 **Available plans**\n\n{planList}\n\n🔽 Select a plan to view details.",
  DIGITAL_PASS_NO_PLANS_FOUND:
    "⚠️ No plans are available. Please try again later.",
  DIGITAL_PASS_DAILY_REWARD_STATUS: "🎁 **Daily reward status**\n\n{statusLines}",
  DIGITAL_PASS_DAILY_REWARD_CLAIMED: "✅ Daily reward claimed.",
  DIGITAL_PASS_DAILY_REWARD_ALREADY_CLAIMED:
    "⚠️ You have already claimed today's reward.",
  DIGITAL_PASS_DAILY_REWARD_NOT_ELIGIBLE:
    "❌ Make at least {limit} in purchases to claim a daily reward.",
};
