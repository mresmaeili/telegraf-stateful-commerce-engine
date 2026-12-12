const registerDashboard = require("./admin/dashboard");
const registerOperations = require("./admin/operations");
const registerAffiliateAdmin = require("./admin/affiliateAdmin");

module.exports = (bot) => {
  registerDashboard(bot);
  registerOperations(bot);
  registerAffiliateAdmin(bot);
};
