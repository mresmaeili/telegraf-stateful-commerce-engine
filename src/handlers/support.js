const config = require("../../config");
const { Markup } = require("telegraf");
const kb = require("../keyboards/keyboards");
const { formatDateTimeUTC } = require("../utils/formatters");
const {
  getOrCreateActiveTicket,
  addSupportMessage,
  setTicketStatus,
  closeTicket,
  getTicketById,
  listActiveTickets,
  listTicketMessages,
  formatMediaCaption,
  checkTicketRateLimit,
  updateTicketRateLimit,
} = require("../services/supportService");

const isAdminChat = (ctx) => {
  const chatId = ctx.chat?.id?.toString();
  const userId = ctx.from?.id?.toString();
  return (
    chatId === config.ADMIN_GROUP_ID ||
    (userId && config.ADMIN_USER_IDS.includes(userId))
  );
};

const isAdminGroupChat = (ctx) => {
  const chatId = ctx.chat?.id?.toString();
  return chatId === config.ADMIN_GROUP_ID;
};

function ensureSession(ctx) {
  if (!ctx.session) ctx.session = {};
  return ctx.session;
}

function normalizeTelegramUserId(rawUserId) {
  const normalized = String(rawUserId || "").trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Invalid user ID format: ${rawUserId}`);
  }
  return normalized;
}

function extractTicketIdFromText(text) {
  const raw = String(text || "");
  const match = raw.match(
    /Support Ticket\s*#([a-f0-9]{24})/i,
  );
  return match ? match[1] : null;
}

function extractTicketIdFromMessage(message) {
  if (!message) return null;
  return (
    extractTicketIdFromText(message.text) ||
    extractTicketIdFromText(message.caption)
  );
}

function normalizeTicketId(rawTicketId) {
  return String(rawTicketId || "")
    .trim()
    .replace(/^#/, "");
}

function formatShortTicketId(ticketId) {
  const raw = String(ticketId || "").trim();
  if (!raw) return "-";
  return raw.slice(-6);
}

async function sendSupportTextWithFallback(ctx, rawUserId, text, sourceTag) {
  const userId = normalizeTelegramUserId(rawUserId);

  try {
    return await ctx.telegram.sendMessage(
      userId,
      text,
      kb.backToCustomerMenu(),
    );
  } catch (error) {
    console.error(
      `[support:${sourceTag}] sendMessageWithKeyboardFailed user=${userId}`,
      {
        errorCode: error.code,
        errorMessage: error.message,
        errorDescription: error.description,
        errorStatus: error.status,
      },
    );
  }

  // Fallback: some clients reject the payload when reply markup is malformed.
  return ctx.telegram.sendMessage(userId, text);
}

const formatSupportStatus = (status) => {
  const value = String(status || "").toLowerCase();
  if (value === "waiting_admin") return "⏳ Waiting for an admin";
  if (value === "waiting_user") return "⌛ Waiting for the user";
  if (value === "open") return "🆕 Open";
  if (value === "closed") return "✅ Closed";
  return value || "-";
};

const trimPreviewText = (value, maxLen = 120) => {
  const raw = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return "(No text)";
  if (raw.length <= maxLen) return raw;
  return `${raw.slice(0, maxLen - 3)}...`;
};

const formatMessagePreviewLine = (message, index) => {
  const role = message.senderType === "admin" ? "Admin" : "User";
  const timestamp = formatDateTimeUTC(message.createdAt);

  if (message.mediaType === "photo") {
    return `${index}) [${timestamp}] ${role}: 📸 ${trimPreviewText(message.text, 80)}`;
  }

  if (message.mediaType === "document") {
    const fileName = message.fileName ? ` (${message.fileName})` : "";
    return `${index}) [${timestamp}] ${role}: 📎 Document ${fileName} ${trimPreviewText(message.text, 60)}`;
  }

  return `${index}) [${timestamp}] ${role}: ${trimPreviewText(message.text, 120)}`;
};

const buildTicketDetailsText = ({ ticket, messages }) => {
  const lines = [
    `📨 Support ticket #${ticket._id.toString()}`,
    `User: ${ticket.userId}`,
    `Status: ${formatSupportStatus(ticket.status)}`,
    `Assigned admin: ${ticket.assignedAdmin || "Unassigned"}`,
    `Last activity: ${formatDateTimeUTC(ticket.lastMessageAt)}`,
    "",
    "Latest messages:",
  ];

  if (!messages.length) {
    lines.push("- No messages have been recorded.");
  } else {
    messages.forEach((message, idx) => {
      lines.push(formatMessagePreviewLine(message, idx + 1));
    });
  }

  lines.push(
    "",
    "Reply directly to the ticket message with text or media.",
  );

  return lines.join("\n");
};

const buildTicketMenuForContext = (ctx, ticketId) =>
  isAdminGroupChat(ctx)
    ? kb.supportTicketGroupMenu(ticketId)
    : kb.supportTicketAdminMenu(ticketId);

const buildClosedTicketMenu = (ticketId) =>
  Markup.inlineKeyboard([
    [Markup.button.callback("👁 Details", `support_view_${ticketId}`)],
  ]);

const addBackToSupportListRow = (menu) => {
  const rows = Array.isArray(menu?.reply_markup?.inline_keyboard)
    ? menu.reply_markup.inline_keyboard
    : [];

  return Markup.inlineKeyboard([
    ...rows,
    [
      Markup.button.callback(
        "⬅ Back to tickets",
        "admin_dashboard_support",
      ),
    ],
  ]);
};

module.exports = (bot) => {
  const relayAdminTextReply = async ({
    ctx,
    ticketId,
    text,
    successText,
    sourceTag,
  }) => {
    const ticket = await getTicketById(ticketId);
    if (!ticket || ticket.status === "closed") {
      return ctx.reply("❌ Ticket not found or already closed.");
    }

    await addSupportMessage({
      ticketId,
      senderType: "admin",
      senderId: ctx.from.id.toString(),
      text,
    });

    await setTicketStatus(ticketId, "waiting_user", ctx.from.id.toString());

    await sendSupportTextWithFallback(
      ctx,
      ticket.userId,
      `💬 Support reply\n\n${text}`,
      sourceTag,
    );
    return ctx.reply(
      `${successText}\n🆔 Ticket: #${formatShortTicketId(ticket._id)}`,
    );
  };

  const startSupportCapture = async (ctx) => {
    if (isAdminChat(ctx)) return;

    const userId = ctx.from.id.toString();
    const rateLimitCheck = await checkTicketRateLimit(userId);

    if (!rateLimitCheck.allowed) {
      return ctx.reply(rateLimitCheck.reason);
    }

    const session = ensureSession(ctx);
    session.awaitingSupportMessage = true;

    await ctx.reply(
      "📞 Support\nSend a message and an admin will reply here.",
      kb.backToCustomerMenu(),
    );
  };

  bot.command("support", startSupportCapture);
  bot.hears("📞 Support", startSupportCapture);

  bot.command("tickets", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    const tickets = await listActiveTickets(20);
    if (!tickets.length) {
      return ctx.reply("✅ There are no active support tickets.");
    }

    const lines = tickets.map(
      (t) =>
        `• #${t._id.toString()} | User: ${t.userId} | Status: ${formatSupportStatus(t.status)} | Latest: ${formatDateTimeUTC(t.lastMessageAt)}`,
    );

    await ctx.reply(`📨 Active support tickets\n\n${lines.join("\n")}`);
  });

  bot.command("viewticket", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    const text = (ctx.message.text || "").trim();
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply("Usage: /viewticket <ticket_id>");
    }

    const ticketId = normalizeTicketId(text.slice(firstSpace + 1));
    const ticket = await getTicketById(ticketId);
    if (!ticket) {
      return ctx.reply("❌ Ticket not found.");
    }

    const messages = await listTicketMessages(ticket._id.toString(), 5);
    const details = buildTicketDetailsText({ ticket, messages });

    await ctx.reply(
      details,
      ticket.status === "closed"
        ? buildClosedTicketMenu(ticket._id.toString())
        : buildTicketMenuForContext(ctx, ticket._id.toString()),
    );
  });

  bot.command("close_ticket", async (ctx) => {
    if (!isAdminChat(ctx)) return;

    const text = (ctx.message.text || "").trim();
    const firstSpace = text.indexOf(" ");
    if (firstSpace === -1) {
      return ctx.reply("Usage: /close_ticket <ticket_id>");
    }

    const ticketId = normalizeTicketId(text.slice(firstSpace + 1));
    const ticket = await closeTicket(ticketId, ctx.from.id.toString());
    if (!ticket) {
      return ctx.reply("❌ Ticket not found.");
    }

    await ctx.reply(`✅ Ticket #${ticket._id.toString()} closed.`);
    try {
      const userId = parseInt(ticket.userId, 10);
      if (!Number.isFinite(userId)) {
        throw new Error(`Invalid user ID format: ${ticket.userId}`);
      }
      await ctx.telegram.sendMessage(
        userId,
        "✅ Your support ticket was closed. Send another message if you still need help.",
        kb.backToCustomerMenu(),
      );
    } catch (error) {
      console.error(
        `[support:close_ticket] notifyUserAboutClosureFailed user=${ticket.userId}`,
        {
          errorCode: error.code,
          errorMessage: error.message,
          errorDescription: error.description,
        },
      );
    }
  });

  bot.action(/^support_close_([a-f0-9]{24})$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const ticketId = ctx.match[1];
    const ticket = await closeTicket(ticketId, ctx.from.id.toString());
    if (!ticket) {
      return ctx.answerCbQuery("Ticket not found");
    }

    await ctx.answerCbQuery("Ticket closed");
    const callbackMessage = ctx.callbackQuery?.message;
    const callbackText = String(
      callbackMessage?.text || callbackMessage?.caption || "",
    );
    const isTicketDetailsMessage = callbackText.includes(
      `Support ticket #${ticket._id.toString()}`,
    );

    if (isTicketDetailsMessage) {
      const messages = await listTicketMessages(ticket._id.toString(), 5);
      const details = buildTicketDetailsText({ ticket, messages });

      try {
        if (callbackMessage?.text) {
          await ctx.editMessageText(details, buildClosedTicketMenu(ticketId));
        } else {
          await ctx.editMessageReplyMarkup(
            buildClosedTicketMenu(ticketId).reply_markup,
          );
        }
      } catch (error) {
        const msg = String(error?.description || error?.message || "");
        if (!msg.includes("message is not modified")) {
          console.error(
            "[support:support_close] updateMessageAfterCloseFailed",
            {
              errorMessage: error?.message,
              errorDescription: error?.description,
            },
          );
        }
      }
    } else {
      try {
        await ctx.editMessageReplyMarkup(
          buildClosedTicketMenu(ticketId).reply_markup,
        );
      } catch (error) {
        const msg = String(error?.description || error?.message || "");
        if (!msg.includes("message is not modified")) {
          console.error(
            "[support:support_close] updateKeyboardAfterCloseFailed",
            {
              errorMessage: error?.message,
              errorDescription: error?.description,
            },
          );
        }
      }
    }

    await ctx.reply(`✅ Ticket #${ticket._id.toString()} closed.`);
    try {
      const userId = parseInt(ticket.userId, 10);
      if (!Number.isFinite(userId)) {
        throw new Error(`Invalid user ID format: ${ticket.userId}`);
      }
      await ctx.telegram.sendMessage(
        userId,
        "✅ Your support ticket was closed. Send another message if you still need help.",
        kb.backToCustomerMenu(),
      );
    } catch (error) {
      console.error(
        `[support:support_close] notifyUserAboutClosureFailed user=${ticket.userId}`,
        {
          errorCode: error.code,
          errorMessage: error.message,
          errorDescription: error.description,
        },
      );
    }
  });

  bot.action(/^support_view_([a-f0-9]{24})$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");

    const ticketId = normalizeTicketId(ctx.match[1]);
    const ticket = await getTicketById(ticketId);
    if (!ticket) {
      return ctx.answerCbQuery("Ticket not found");
    }

    const messages = await listTicketMessages(ticket._id.toString(), 5);

    await ctx.answerCbQuery("Ticket reopened");
    const details = buildTicketDetailsText({ ticket, messages });
    const baseMenu =
      ticket.status === "closed"
        ? buildClosedTicketMenu(ticket._id.toString())
        : buildTicketMenuForContext(ctx, ticket._id.toString());

    const callbackMessage = ctx.callbackQuery?.message;
    const callbackText = String(
      callbackMessage?.text || callbackMessage?.caption || "",
    );
    const openedFromSupportList = callbackText.includes("Support tickets");
    const detailsMenu = openedFromSupportList
      ? addBackToSupportListRow(baseMenu)
      : baseMenu;

    try {
      if (callbackMessage?.text) {
        await ctx.editMessageText(details, detailsMenu);
        return;
      }
    } catch (error) {
      const msg = String(error?.description || error?.message || "");
      if (msg.includes("message is not modified")) {
        return;
      }

      console.error("[support:support_view] editDetailsMessageFailed", {
        errorMessage: error?.message,
        errorDescription: error?.description,
      });
    }

    await ctx.reply(details, detailsMenu);
  });

  bot.action(/^support_reply_([a-f0-9]{24})$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    return ctx.answerCbQuery("Reply directly to the support ticket message.", {
      show_alert: true,
    });
  });

  bot.action(/^support_reply_media_([a-f0-9]{24})$/i, async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    return ctx.answerCbQuery("Reply directly to the support ticket message.", {
      show_alert: true,
    });
  });

  bot.action("support_reply_cancel", async (ctx) => {
    if (!isAdminChat(ctx)) return ctx.answerCbQuery("Admins only");
    return ctx.answerCbQuery("Reply directly to the support ticket message.", {
      show_alert: true,
    });
  });

  bot.on("text", async (ctx, next) => {
    const text = (ctx.message.text || "").trim();
    const session = ensureSession(ctx);

    // Customer menu buttons - don't treat as support messages
    const customerMenuButtons = [
      "🛰️ Buy Digital Pass",
      "⚡ Buy License Key",
      "💳 My Wallet",
      "🖥 My Account",
      "🏷 Plans",
      "📞 Support",
      "🔗 Setup Guide",
    ];

    const ticketIdFromReply = extractTicketIdFromMessage(
      ctx.message.reply_to_message,
    );

    if (isAdminChat(ctx) && ticketIdFromReply && !text.startsWith("/")) {
      try {
        return await relayAdminTextReply({
          ctx,
          ticketId: ticketIdFromReply,
          text,
          successText: "✅ Reply sent.",
          sourceTag: "Reply-To Handler",
        });
      } catch (error) {
        console.error(
          `[support:reply_to] sendReplyFailed ticket=${ticketIdFromReply}`,
          {
            errorCode: error.code,
            errorMessage: error.message,
            errorDescription: error.description,
            errorStatus: error.status,
            errorResponse: error.response,
          },
        );
        return ctx.reply(
          `⚠️ Reply was saved, but delivery failed: ${error.message}\n\nError code: ${error.code || "N/A"}\nStatus: ${error.status || "N/A"}`,
        );
      }
    }

    if (
      !isAdminChat(ctx) &&
      session.awaitingSupportMessage &&
      !text.startsWith("/") &&
      !customerMenuButtons.includes(text)
    ) {
      const userId = ctx.from.id.toString();
      const { ticket, isNew } = await getOrCreateActiveTicket(userId);

      if (isNew) {
        await updateTicketRateLimit(userId);
      }

      await addSupportMessage({
        ticketId: ticket._id.toString(),
        senderType: "user",
        senderId: userId,
        text,
      });

      await setTicketStatus(ticket._id.toString(), "waiting_admin");
      session.awaitingSupportMessage = false;

      const username = ctx.from.username
        ? `@${ctx.from.username}`
        : "(No username)";
      const adminText = `📩 Support ticket #${ticket._id.toString()}\nUser: ${userId} ${username}\nStatus: Waiting for an admin\n\nMessage:\n${text}\n\nReply directly to this message to respond.`;

      try {
        await ctx.telegram.sendMessage(
          config.ADMIN_GROUP_ID,
          adminText,
          kb.supportTicketGroupMenu(ticket._id.toString()),
        );
      } catch (error) {
        console.error(`[support:user_text] notifyAdminGroupFailed`, {
          errorMessage: error.message,
        });
      }

      return ctx.reply(
        "✅ Your message was sent to support. An admin will reply here.",
        kb.backToCustomerMenu(),
      );
    }

    if (
      !isAdminChat(ctx) &&
      session.awaitingSupportMessage &&
      customerMenuButtons.includes(text)
    ) {
      session.awaitingSupportMessage = false;
      return next();
    }

    return next();
  });

  // Photo relay handlers
  bot.on("photo", async (ctx, next) => {
    const session = ensureSession(ctx);

    // User capture: relay photo to admin
    if (!isAdminChat(ctx) && session.awaitingSupportMessage) {
      const userId = ctx.from.id.toString();
      const { ticket, isNew } = await getOrCreateActiveTicket(userId);
      const caption = ctx.message.caption || "(No caption)";

      if (isNew) {
        await updateTicketRateLimit(userId);
      }

      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      await addSupportMessage({
        ticketId: ticket._id.toString(),
        senderType: "user",
        senderId: userId,
        text: caption,
        mediaType: "photo",
        fileId: photo.file_id,
      });

      await setTicketStatus(ticket._id.toString(), "waiting_admin");
      session.awaitingSupportMessage = false;

      const username = ctx.from.username
        ? `@${ctx.from.username}`
        : "(No username)";
      const adminCaption = `📩 Support ticket #${ticket._id.toString()}\nUser: ${userId} ${username}\nStatus: Waiting for an admin\n\n📸 User photo:\n${caption}\n\nReply directly to this message to respond.`;

      try {
        await ctx.telegram.sendPhoto(config.ADMIN_GROUP_ID, photo.file_id, {
          caption: adminCaption,
          ...kb.supportTicketGroupMenu(ticket._id.toString()),
        });
      } catch (error) {
        console.error(`[support:user_photo] notifyAdminGroupFailed`, {
          errorMessage: error.message,
        });
      }

      return ctx.reply(
        "✅ Your photo was sent to support. An admin will reply here.",
        kb.backToCustomerMenu(),
      );
    }

    return next();
  });

  // Document relay handlers
  bot.on("document", async (ctx, next) => {
    const session = ensureSession(ctx);

    // User capture: relay document to admin
    if (!isAdminChat(ctx) && session.awaitingSupportMessage) {
      const userId = ctx.from.id.toString();
      const { ticket, isNew } = await getOrCreateActiveTicket(userId);
      const caption = ctx.message.caption || "(No caption)";

      if (isNew) {
        await updateTicketRateLimit(userId);
      }

      const doc = ctx.message.document;
      await addSupportMessage({
        ticketId: ticket._id.toString(),
        senderType: "user",
        senderId: userId,
        text: caption,
        mediaType: "document",
        fileId: doc.file_id,
        fileName: doc.file_name,
        fileSize: doc.file_size,
      });

      await setTicketStatus(ticket._id.toString(), "waiting_admin");
      session.awaitingSupportMessage = false;

      const username = ctx.from.username
        ? `@${ctx.from.username}`
        : "(No username)";
      const adminCaption = `📩 Support ticket #${ticket._id.toString()}\nUser: ${userId} ${username}\nStatus: Waiting for an admin\n\n📎 Document: ${doc.file_name} (${(doc.file_size / 1024).toFixed(2)} KB)\n${caption}\n\nReply directly to this message to respond.`;

      try {
        await ctx.telegram.sendDocument(config.ADMIN_GROUP_ID, doc.file_id, {
          caption: adminCaption,
          ...kb.supportTicketGroupMenu(ticket._id.toString()),
        });
      } catch (error) {
        console.error(`[support:user_document] notifyAdminGroupFailed`, {
          errorMessage: error.message,
        });
      }

      return ctx.reply(
        "✅ Your document was sent to support. An admin will reply here.",
        kb.backToCustomerMenu(),
      );
    }

    return next();
  });
};
