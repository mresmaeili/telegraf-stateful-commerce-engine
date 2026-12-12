// config.js
require("dotenv").config();

const ADMIN_USER_IDS = (process.env.ADMIN_USER_IDS || "")
  .split(",")
  .map((v) => v.trim())
  .filter(Boolean);

function getRequiredEnv(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const TOKEN = getRequiredEnv("TELEGRAM_BOT_TOKEN");
const MONGO_URI = getRequiredEnv("MONGO_URI");
const ADMIN_GROUP_ID = String(process.env.ADMIN_GROUP_ID || "").trim();
const CURRENCY_CODE = String(process.env.CURRENCY_CODE || "USD")
  .trim()
  .toUpperCase();

if (!/^[A-Z]{3}$/.test(CURRENCY_CODE)) {
  throw new Error("CURRENCY_CODE must be a three-letter currency code");
}

if (!ADMIN_GROUP_ID && ADMIN_USER_IDS.length === 0) {
  throw new Error(
    "Missing admin scope: set ADMIN_GROUP_ID or ADMIN_USER_IDS (comma-separated)",
  );
}

module.exports = {
  TOKEN,
  MONGO_URI,
  ADMIN_GROUP_ID,
  ADMIN_USER_IDS,
  CURRENCY_CODE,
  SUPPORT_ID: process.env.SUPPORT_ID,
  BOT_NAME: process.env.BOT_NAME || "Digital Commerce Bot",
  BOT_USERNAME: process.env.BOT_USERNAME || "YourBotUsername",
};
