// Centralized keyboards for the unified rewards experience
const { Markup } = require('telegraf');

module.exports = {
  // Main hub entry (shown from main menu)
  hub: Markup.inlineKeyboard([
    [Markup.button.callback('🎁 Daily rewards', 'rewards_daily')],
    [Markup.button.callback('👥 Referral rewards', 'rewards_referral')],
    [Markup.button.callback('📦 Delivered items', 'rewards_my_configs')],
  ]),

  // Daily‑gift specific actions
  daily: Markup.inlineKeyboard([
    [Markup.button.callback('🎁 Claim reward', 'rewards_daily_claim')],
    [Markup.button.callback('⬅️ Back', 'rewards_back')],
  ]),

  // Referral‑gift specific actions
  referral: Markup.inlineKeyboard([
    [Markup.button.callback('🔗 My referral link', 'rewards_ref_link')],
    [Markup.button.callback('📊 My statistics', 'rewards_ref_stats')],
    [Markup.button.callback('⬅️ Back', 'rewards_back')],
  ]),

  // Back button used from any sub‑view
  back: Markup.inlineKeyboard([
    [Markup.button.callback('⬅️ Back', 'rewards_back')],
  ]),
};
