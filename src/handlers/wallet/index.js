const registerTopup = require("./topup");
const registerHistory = require("./history");
const registerReceiptHandling = require("./receiptHandling");

module.exports = (bot) => {
  registerTopup(bot);
  registerHistory(bot);
  registerReceiptHandling(bot);
};
