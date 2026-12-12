/**
 * Admin Handlers Index
 * Combines all admin command handlers
 */
const operationsHandlers = require("./operations");
const dashboardHandlers = require("./dashboard");
const affiliateAdminHandlers = require("./affiliateAdmin");

module.exports = (bot) => {
  // Register all admin command handlers
  operationsHandlers(bot);
  dashboardHandlers(bot);
  affiliateAdminHandlers(bot);
};
