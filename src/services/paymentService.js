const db = require("../../database");

async function getPaymentInfo() {
  const settings = (await db.PaymentSettings.findOne({ key: "default" })) || {};
  const accountRef =
    String(settings.accountRef || "").trim() ||
    String(process.env.PAYMENT_ACCOUNT_REF || "").trim();
  const recipientLabel =
    String(settings.recipientLabel || "").trim() ||
    String(process.env.PAYMENT_RECIPIENT_LABEL || "").trim();

  if (!accountRef || !recipientLabel) {
    const error = new Error(
      "Payment is not configured. Set PAYMENT_ACCOUNT_REF and PAYMENT_RECIPIENT_LABEL or configure both in the admin panel.",
    );
    error.code = "PAYMENT_CONFIGURATION_MISSING";
    throw error;
  }

  return { accountRef, recipientLabel };
}

async function updatePaymentAccountRef(accountRef) {
  return db.PaymentSettings.findOneAndUpdate(
    { key: "default" },
    { accountRef },
    { upsert: true, returnDocument: "after" },
  );
}

async function updatePaymentRecipientLabel(recipientLabel) {
  return db.PaymentSettings.findOneAndUpdate(
    { key: "default" },
    { recipientLabel },
    { upsert: true, returnDocument: "after" },
  );
}

module.exports = {
  getPaymentInfo,
  updatePaymentAccountRef,
  updatePaymentRecipientLabel,
};
