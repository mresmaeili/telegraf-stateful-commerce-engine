function isValidDigitalPassPayload(rawText) {
  const text = String(rawText || "");
  return text.trim().length > 0;
}

function isValidLicenseKeyPayload(rawText) {
  const text = String(rawText || "").trim();
  return text.length > 0;
}

module.exports = {
  isValidDigitalPassPayload,
  isValidLicenseKeyPayload,
};
