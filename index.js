const { Telegraf, session } = require("telegraf");
const config = require("./config");
const db = require("./database");

const bot = new Telegraf(config.TOKEN);
// Import and register Handlers
require("./src/handlers/admin")(bot);
require("./src/handlers/support")(bot);
require("./src/handlers/messageRouter")(bot);
require("./src/handlers/digitalProduct")(bot);
require("./src/handlers/wallet")(bot);
require("./src/handlers/affiliate")(bot);
const authMiddleware = require("./src/middleware/auth");
const kb = require("./src/keyboards/keyboards");
const { getUserById } = require("./src/services/userService");
const { formatMoney } = require("./src/utils/formatters");
const {
  extractReferralCodeFromPayload,
  getReferrerIdFromCode,
  recordReferral,
  getOrCreateAffiliateRecord,
} = require("./src/services/affiliateService");
const {
  processPendingDeliveries,
} = require("./src/services/configDeliveryService");
const {
  notifyNewReferral,
  notifyMilestoneUnlocked,
} = require("./src/services/affiliateNotificationService");
const referralConfigService = require("./src/services/referralConfigService");

const userMenuCommands = [
  { command: "start", description: "Open main menu" },
  { command: "support", description: "Contact support" },
  { command: "help", description: "Show help" },
];

const adminMenuCommands = [
  { command: "start", description: "Open admin menu" },
  { command: "admin", description: "Open admin dashboard" },
  { command: "dashboard", description: "Open admin dashboard" },
  { command: "stats", description: "Show bot stats" },
  { command: "plans", description: "List active packages" },
  { command: "setplanprice", description: "Update package price" },
  { command: "addplan", description: "Add new package" },
  { command: "removeplan", description: "Remove package" },
  { command: "licensekeyplans", description: "List License Key plans" },
  { command: "addlicensekeyplan", description: "Add License Key plan" },
  { command: "setlicensekeyplanprice", description: "Update License Key plan price" },
  { command: "removelicensekeyplan", description: "Remove License Key plan" },
  { command: "addlicensekey", description: "Add License Key config string" },
  { command: "addlicensekeybatch", description: "Add multiple License Key configs" },
  { command: "rewardlicensekeyconfig", description: "Add License Key reward config" },
  { command: "inventory", description: "Show config inventory" },
  { command: "deleteconfig", description: "Delete unsold config by id" },
  { command: "listbadconfigs", description: "List invalid unsold configs" },
  { command: "purgebadconfigs", description: "Delete invalid unsold configs" },
  { command: "user", description: "Inspect user by id" },
  { command: "getuserconfig", description: "Download purchased config by id" },
  { command: "setpayment", description: "Set payment account reference" },
  { command: "setpaymentname", description: "Set payment recipient label" },
  { command: "paymentinfo", description: "Show payment settings" },
  { command: "charge", description: "Charge wallet balance" },
  { command: "ban", description: "Ban a user" },
  { command: "unban", description: "Unban a user" },
  { command: "pending", description: "List pending topups" },
  { command: "banned", description: "List banned users" },
  { command: "tickets", description: "List support tickets" },
  { command: "resendconfig", description: "Resend failed config" },
  { command: "viewticket", description: "View ticket details" },
  { command: "close_ticket", description: "Close support ticket" },
  { command: "help", description: "Show help" },
];

async function syncCommandMenus() {
  await bot.telegram.setMyCommands(userMenuCommands, {
    scope: { type: "default" },
  });

  if (config.ADMIN_GROUP_ID) {
    const adminGroupId = Number(config.ADMIN_GROUP_ID);
    if (Number.isFinite(adminGroupId)) {
      await bot.telegram.setMyCommands(adminMenuCommands, {
        scope: { type: "chat", chat_id: adminGroupId },
      });
    }
  }

  for (const adminUserIdRaw of config.ADMIN_USER_IDS) {
    const adminUserId = Number(adminUserIdRaw);
    if (!Number.isFinite(adminUserId)) continue;

    await bot.telegram.setMyCommands(adminMenuCommands, {
      scope: { type: "chat", chat_id: adminUserId },
    });
  }
}

const isAdminContext = (ctx) => {
  const chatId = ctx.chat?.id?.toString();
  const userId = ctx.from?.id?.toString();
  return (
    chatId === config.ADMIN_GROUP_ID ||
    (userId && config.ADMIN_USER_IDS.includes(userId))
  );
};

// Middleware & Sessions
bot.use(session());
bot.use(authMiddleware);

// Global Commands
bot.start(async (ctx) => {
  if (isAdminContext(ctx)) {
    return ctx.reply(
      `✨ **Welcome to the ${config.BOT_NAME} admin panel**\n\nChoose an option below.`,
      {
        parse_mode: "Markdown",
        reply_markup: kb.adminMainMenu().reply_markup,
      },
    );
  }

  const userId = ctx.from?.id?.toString();

  // Handle referral code if present
  const referralCode = extractReferralCodeFromPayload(ctx.startPayload);
  if (referralCode) {
    try {
      const referrerId = await getReferrerIdFromCode(referralCode);
      if (referrerId) {
        // Record the referral
        const result = await recordReferral(referrerId, userId, referralCode);
        if (result.ok) {
          console.log(
            `[/start] Referral recorded: ${userId} referred by ${referrerId}`,
          );

          // 🎉 Send notification to referrer about new join
          try {
            await notifyNewReferral(ctx, referrerId, userId);
          } catch (notifyError) {
            console.error(
              "[/start] Error sending new referral notification:",
              notifyError,
            );
          }

          // 🏆 Send milestone notifications if any were unlocked
          if (
            result.newMilestonesReached &&
            result.newMilestonesReached.length > 0
          ) {
            try {
              const configResult = await referralConfigService.getConfig();
              const configType = configResult.ok
                ? configResult.config.rewardConfigType
                : "digitalpass";

              for (const milestone of result.newMilestonesReached) {
                await notifyMilestoneUnlocked(
                  ctx,
                  referrerId,
                  milestone,
                  configType,
                );
              }
            } catch (milestoneError) {
              console.error(
                "[/start] Error sending milestone notification:",
                milestoneError,
              );
            }
          }
        }
      }
    } catch (error) {
      console.error("[/start] Error processing referral:", error);
    }
  }

  // Ensure user has affiliate record created
  if (userId) {
    try {
      await getOrCreateAffiliateRecord(userId, config.BOT_USERNAME);
    } catch (error) {
      console.error("[/start] Error creating affiliate record:", error);
    }
  }

  const user = userId ? await getUserById(userId) : null;
  const currentBalance = formatMoney(user?.balance || 0);

  return ctx.reply(
    `✨ **Welcome to ${config.BOT_NAME}**\n\n💳 **Wallet balance:** ${currentBalance}\n📢 **Support:** ${config.SUPPORT_ID || "Contact support"}\n\nChoose an option below.`,
    {
      parse_mode: "Markdown",
      reply_markup: (await kb.mainMenu()).reply_markup,
    },
  );
});

bot.command("help", (ctx) => {
  if (isAdminContext(ctx)) {
    const helpText = `📚 **Admin guide**

**Core commands**
• /dashboard or /admin - open the admin dashboard
• /stats - show bot statistics
• /plans - list active Digital Pass plans
• /licensekeyplans - list active License Key plans

**Plan management**
• /setplanprice <plan-code> <price> - update a Digital Pass plan price
• /addplan <plan-code> <title> | <price> - add or update a Digital Pass plan
• /removeplan <plan-code> - remove a Digital Pass plan
• /setlicensekeyplanprice <plan-code> <price> - update a License Key plan price
• /addlicensekeyplan <plan-code> <title> | <price> - add or update a License Key plan
• /removelicensekeyplan <plan-code> - remove a License Key plan

**Inventory management**
• /inventory [plan-code] - show inventory status
• /deleteconfig <item_id> - delete an unsold item
• /listbadconfigs [limit] - list invalid unsold items
• /purgebadconfigs CONFIRM - remove invalid unsold items
• /addlicensekey <plan-code> <fulfillment_payload> - add a License Key item
• /addlicensekeybatch <plan-code> - add multiple License Key items

**Daily rewards**
• Add a Digital Pass reward: /rewardconfig <plan-code> <fulfillment_payload> (attach a text file)
• Add a License Key reward: /rewardlicensekeyconfig <plan-code> <fulfillment_payload>

**Users and payments**
• /user <user_id> - inspect a user
• /getuserconfig <user_id> <item_id> - retrieve a purchased item
• /setpayment <account_ref> - configure the payment account reference
• /setpaymentname <recipient_label> - configure the payment recipient
• /paymentinfo - view payment settings
• /charge - adjust a wallet balance
• /pending - list pending top-ups

**Support and moderation**
• /tickets /viewticket <ticket_id> /close_ticket <ticket_id>
• /resendconfig <user_id> - retry failed fulfillment delivery
• /ban /unban /banned - manage user access

📞 Support: ${config.SUPPORT_ID || "Contact support"}`;
    return ctx.reply(helpText, { parse_mode: "Markdown" });
  }

  const helpText = `📚 **User guide**

**Purchase flow:**
1️⃣ **Choose a plan** - select "🛰️ Buy Digital Pass"
2️⃣ **Confirm the order** - review the plan and price
3️⃣ **Receive fulfillment** - the purchased item is delivered

**Wallet top-up:**
1️⃣ **Choose an amount** - open "💳 My Wallet"
2️⃣ **Submit payment** - follow the configured payment instructions
3️⃣ **Request review** - send a payment receipt for approval

**Main menu:**
• 🛰️ Buy Digital Pass
• ⚡ Buy License Key
• 💳 My Wallet
• 🖥 Account and purchase history
• 🏷 Plans
• 🎁 Daily rewards
• 📞 Support

Need help? Choose "📞 Support" or use /support.`;
  return ctx.reply(helpText, { parse_mode: "Markdown" });
});

// Register Modules

bot.catch((err, ctx) => {
  console.error("❌ Telegraf runtime error:", err);
  console.error("Update type:", ctx.updateType);
});

bot
  .launch()
  .then(async () => {
    // Get bot info and set username for affiliate links
    try {
      const botInfo = await bot.telegram.getMe();
      if (botInfo && botInfo.username) {
        config.BOT_USERNAME = botInfo.username;
        console.log(`✅ Bot username: @${config.BOT_USERNAME}`);
      }
    } catch (error) {
      console.error("⚠️ Could not fetch bot username:", error);
    }

    await syncCommandMenus();
  })
  .catch((err) => {
    console.error("❌ Failed to launch bot:", err);
    process.exit(1);
  });

// Start background config delivery job
// Runs every 5 minutes to process pending config deliveries
let deliveryJobActive = false;
const DELIVERY_JOB_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

const runDeliveryJob = async () => {
  if (deliveryJobActive) {
    console.log("[deliveryJob] Previous job still running, skipping...");
    return;
  }

  deliveryJobActive = true;
  try {
    const result = await processPendingDeliveries(bot, 15);
    if (result.ok) {
      const { processed, delivered, failed } = result;
      if (processed > 0) {
        console.log(
          `[deliveryJob] Batch complete: ${processed} processed, ${delivered} delivered, ${failed} failed`,
        );
      }
    } else {
      console.error("[deliveryJob] Error:", result.error);
    }
  } catch (error) {
    console.error("[deliveryJob] Unexpected error:", error);
  } finally {
    deliveryJobActive = false;
  }
};

// Start the delivery job
setInterval(runDeliveryJob, DELIVERY_JOB_INTERVAL_MS);
// Run once on startup after a short delay
setTimeout(runDeliveryJob, 3000);
console.log(
  `✅ Config delivery job started (runs every ${DELIVERY_JOB_INTERVAL_MS / 1000 / 60} minutes)`,
);

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
