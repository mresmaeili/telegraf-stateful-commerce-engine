const replyMessage = require('./replyMessage');
const kb = require('../keyboards/keyboards');

/**
 * Wrap an async handler with admin permission guard and loading spinner.
 * @param {(ctx) => boolean} isAdminContext – returns true for admins.
 * @param {string} loadingKey – key in messages.js for spinner text.
 * @param {Function} handler – async (ctx) => { text, keyboard } or void.
 */
function withAdminGuard(isAdminContext, loadingKey, handler) {
  return async (ctx) => {
    // Permission guard
    if (!isAdminContext(ctx)) {
      await replyMessage(ctx, 'ADMIN_FORBIDDEN', {}, kb.mainMenu());
      return;
    }
    // Send temporary loading message
    const msgs = require('../messages');
    const loadingText = msgs[loadingKey] || '⏳ Loading...';
    const loadingMsg = await ctx.reply(loadingText, { parse_mode: 'Markdown' });
    try {
      const result = await handler(ctx);
      // If handler already replied, just delete spinner
      if (result === undefined) {
        await ctx.deleteMessage(loadingMsg.message_id);
        return;
      }
      const { text, keyboard } = result;
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        loadingMsg.message_id,
        null,
        text,
        { parse_mode: 'Markdown', ...(keyboard ? { reply_markup: keyboard } : {}) },
      );
    } catch (err) {
      console.error('[admin handler error]', err);
      const errText = msgs['GENERIC_INTERNAL_ERROR'] || '❌ An unexpected error occurred.';
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        loadingMsg.message_id,
        null,
        errText,
        { parse_mode: 'Markdown', ...kb.mainMenu() },
      );
    }
  };
}

module.exports = { withAdminGuard };
