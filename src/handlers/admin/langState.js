const adminDashboardLangMap = new Map();

function getAdminLang(chatId) {
  return adminDashboardLangMap.get(chatId) || "en";
}

function setAdminLang(chatId, lang) {
  adminDashboardLangMap.set(chatId, lang === "fa" ? "fa" : "en");
}

function toggleAdminLang(chatId) {
  setAdminLang(chatId, "en");
  return "en";
}

function t(lang, en, fa) {
  return en;
}

module.exports = {
  getAdminLang,
  setAdminLang,
  toggleAdminLang,
  t,
};
