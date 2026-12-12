const mongoose = require("mongoose");
const db = require("../../database");

const ACTIVE_STATUSES = ["open", "waiting_admin", "waiting_user"];

async function getOrCreateActiveTicket(userId) {
  let ticket = await db.SupportTicket.findOne({
    userId,
    status: { $in: ACTIVE_STATUSES },
  }).sort({ updatedAt: -1 });

  if (!ticket) {
    ticket = await db.SupportTicket.create({
      userId,
      status: "open",
      lastMessageAt: new Date(),
    });
    return { ticket, isNew: true };
  }

  return { ticket, isNew: false };
}

async function addSupportMessage({
  ticketId,
  senderType,
  senderId,
  text,
  mediaType,
  fileId,
  fileName,
  fileSize,
}) {
  if (!mongoose.Types.ObjectId.isValid(ticketId)) return null;

  const message = await db.SupportMessage.create({
    ticketId,
    senderType,
    senderId: senderId || null,
    text: text || null,
    mediaType: mediaType || null,
    fileId: fileId || null,
    fileName: fileName || null,
    fileSize: fileSize || null,
  });

  await db.SupportTicket.findByIdAndUpdate(ticketId, {
    $set: { lastMessageAt: new Date() },
  });

  return message;
}

function formatMediaCaption(message, ticketId) {
  let caption = `📎 Media from Ticket #${ticketId}`;
  if (message.senderType === "admin") {
    caption = `💬 Support Media from Admin`;
  }
  if (message.fileName) {
    caption += `\nFile: ${message.fileName}`;
  }
  if (message.fileSize) {
    const sizeMB = (message.fileSize / 1024 / 1024).toFixed(2);
    caption += ` (${sizeMB} MB)`;
  }
  if (message.text) {
    caption += `\n\n${message.text}`;
  }
  return caption;
}

async function setTicketStatus(ticketId, status, assignedAdmin = null) {
  if (!mongoose.Types.ObjectId.isValid(ticketId)) return null;

  const update = {
    status,
    lastMessageAt: new Date(),
  };

  if (assignedAdmin !== null) {
    update.assignedAdmin = assignedAdmin;
  }

  return db.SupportTicket.findByIdAndUpdate(
    ticketId,
    { $set: update },
    { returnDocument: "after" },
  );
}

async function closeTicket(ticketId, adminId = null) {
  return setTicketStatus(ticketId, "closed", adminId);
}

async function getTicketById(ticketId) {
  if (!mongoose.Types.ObjectId.isValid(ticketId)) return null;
  return db.SupportTicket.findById(ticketId);
}

async function listActiveTickets(limit = 20) {
  return db.SupportTicket.find({ status: { $in: ACTIVE_STATUSES } })
    .sort({ lastMessageAt: -1 })
    .limit(limit)
    .lean();
}

async function listTicketMessages(ticketId, limit = 5) {
  if (!mongoose.Types.ObjectId.isValid(ticketId)) return [];

  const normalizedLimit = Math.max(1, Math.min(Number(limit) || 5, 20));
  const rows = await db.SupportMessage.find({ ticketId })
    .sort({ createdAt: -1 })
    .limit(normalizedLimit)
    .lean();

  return rows.reverse();
}

// Rate limit constants (in milliseconds)
const TICKET_COOLDOWN_MS = 30 * 1000; // 30 seconds
const MAX_ACTIVE_TICKETS_PER_USER = 3;

async function checkTicketRateLimit(userId) {
  // Check active ticket count
  const activeCount = await db.SupportTicket.countDocuments({
    userId,
    status: { $in: ACTIVE_STATUSES },
  });

  if (activeCount >= MAX_ACTIVE_TICKETS_PER_USER) {
    return {
      allowed: false,
      reason: `❌ You have ${activeCount} active support tickets. The limit is ${MAX_ACTIVE_TICKETS_PER_USER}.`,
    };
  }

  // Check cooldown window
  const rateLimit = await db.SupportRateLimit.findOne({ userId });
  if (rateLimit?.lastTicketCreatedAt) {
    const timeSinceLastTicket =
      Date.now() - new Date(rateLimit.lastTicketCreatedAt).getTime();
    if (timeSinceLastTicket < TICKET_COOLDOWN_MS) {
      const secondsRemaining = Math.ceil(
        (TICKET_COOLDOWN_MS - timeSinceLastTicket) / 1000,
      );
      return {
        allowed: false,
        reason: `⏳ Please wait ${secondsRemaining} seconds before opening another ticket.`,
      };
    }
  }

  return { allowed: true };
}

async function updateTicketRateLimit(userId) {
  await db.SupportRateLimit.findOneAndUpdate(
    { userId },
    {
      lastTicketCreatedAt: new Date(),
      $inc: { ticketCount: 1 },
    },
    { upsert: true, returnDocument: "after" },
  );
}

module.exports = {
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
};
