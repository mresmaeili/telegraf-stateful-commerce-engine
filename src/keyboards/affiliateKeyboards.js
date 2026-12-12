const { Markup } = require("telegraf");

module.exports = {
  /**
   * Main affiliate menu
   */
  affiliateMainMenu: () => {
    return Markup.keyboard([
      ["🔗 My referral link", "📊 Referral statistics"],
      ["📥 My rewards"],
      ["🏠 Main menu"],
    ]).resize();
  },

  /**
   * Inline keyboard for showing referral link with copy button
   */
  referralLinkKeyboard: (referralLink) => {
    return Markup.inlineKeyboard([
      [Markup.button.url("📋 Open referral link", referralLink)],
      [Markup.button.callback("🔄 Copy link text", "copy_ref_link")],
      [Markup.button.callback("🏠 Back", "back_affiliate_menu")],
    ]);
  },

  /**
   * Back to affiliate menu button
   */
  backToAffiliateMenu: () => {
    return {
      parse_mode: "Markdown",
      ...Markup.inlineKeyboard([
        [Markup.button.callback("🏠 Referral menu", "back_affiliate_menu")],
      ]),
    };
  },

  /**
   * Back to main menu button
   */
  backToMainMenu: () => {
    return {
      parse_mode: "Markdown",
      ...Markup.inlineKeyboard([
        [Markup.button.callback("🏠 Main menu", "back_main_menu")],
      ]),
    };
  },
};
