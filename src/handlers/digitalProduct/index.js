const registerPlanBrowsing = require("./planBrowsing");
const registerPurchase = require("./purchase");
const registerContent = require("./content");

module.exports = (bot) => {
  registerPlanBrowsing(bot);
  registerPurchase(bot);
  registerContent(bot);
};
