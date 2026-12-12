const config = require("../../config");

const formatMoney = (value) =>
  `${Number(value || 0).toLocaleString("en-US-u-nu-latn")} ${config.CURRENCY_CODE}`;

const formatMoneyListUi = (value) => {
  const amount = Number(value || 0);
  if (Number.isNaN(amount)) return "0";

  if (amount % 1000 === 0) {
    return Number(amount / 1000).toLocaleString("en-US-u-nu-latn");
  }

  return amount.toLocaleString("en-US-u-nu-latn");
};

const formatDateISO = (value) =>
  new Date(value).toLocaleDateString("en-CA-u-nu-latn", { timeZone: "UTC" });

const formatDateTimeUTC = (value) =>
  new Date(value).toLocaleString("en-US-u-nu-latn", {
    timeZone: "UTC",
    hour12: false,
  });

module.exports = {
  formatMoney,
  formatMoneyListUi,
  formatDateISO,
  formatDateTimeUTC,
};
