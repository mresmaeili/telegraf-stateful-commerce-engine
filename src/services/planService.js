const db = require("../../database");

function normalizePlanCode(rawPlanCode) {
  let code = String(rawPlanCode || "")
    .trim()
    .toLowerCase();
  // Remove all leading known prefixes repeatedly
  while (
    code.startsWith("confirm_") ||
    code.startsWith("pay_wallet_") ||
    code.startsWith("licensekey_")
  ) {
    if (code.startsWith("confirm_")) code = code.slice(8);
    if (code.startsWith("pay_wallet_")) code = code.slice(10);
    if (code.startsWith("licensekey_")) code = code.slice(6);
  }
  if (code.startsWith("#")) code = code.slice(1);
  code = code.replace(/[\s-]+/g, "_");
  return code;
}

function normalizePlanType(rawPlanType, fallback = "digitalpass") {
  const normalized = String(rawPlanType || "")
    .trim()
    .toLowerCase();

  if (normalized === "digitalpass" || normalized === "licensekey") {
    return normalized;
  }

  return fallback;
}

function buildPlanTypeFilter(planType) {
  const normalizedType = normalizePlanType(planType, null);
  if (!normalizedType) {
    return {};
  }

  if (normalizedType === "digitalpass") {
    // Backward compatibility for older plan rows without planType.
    return { $or: [{ planType: "digitalpass" }, { planType: { $exists: false } }] };
  }

  return { planType: "licensekey" };
}

async function getAllPlans({ includeInactive = false, planType = null } = {}) {
  const filter = {
    ...(includeInactive ? {} : { isActive: true }),
    ...buildPlanTypeFilter(planType),
  };
  return db.Plan.find(filter).sort({ code: 1 }).lean();
}

async function getPlanByCode(
  rawPlanCode,
  { planType = null, includeInactive = false } = {},
) {
  const code = normalizePlanCode(rawPlanCode);
  if (!code) return null;

  return db.Plan.findOne({
    code,
    ...(includeInactive ? {} : { isActive: true }),
    ...buildPlanTypeFilter(planType),
  }).lean();
}

async function getAllPlanCodes({ planType = null } = {}) {
  const plans = await getAllPlans({ planType });
  return plans.map((plan) => plan.code);
}

async function upsertPlan({ code, title, priceNum, planType = "digitalpass" }) {
  const normalizedCode = normalizePlanCode(code);
  const normalizedPlanType = normalizePlanType(planType, null);
  if (!normalizedCode) {
    return { ok: false, code: "INVALID_PLAN_CODE" };
  }

  if (!normalizedPlanType) {
    return { ok: false, code: "INVALID_PLAN_TYPE" };
  }

  const normalizedTitle = String(title || "").trim();
  if (normalizedTitle.length < 2) {
    return { ok: false, code: "INVALID_PLAN_TITLE" };
  }

  if (!Number.isSafeInteger(priceNum) || priceNum <= 0) {
    return { ok: false, code: "INVALID_PRICE" };
  }

  const existingPlanWithCode = await db.Plan.findOne({ code: normalizedCode })
    .select({ planType: 1 })
    .lean();
  if (existingPlanWithCode) {
    const existingType = normalizePlanType(
      existingPlanWithCode.planType,
      "digitalpass",
    );
    if (existingType !== normalizedPlanType) {
      return { ok: false, code: "PLAN_CODE_IN_USE_BY_OTHER_TYPE" };
    }
  }

  const plan = await db.Plan.findOneAndUpdate(
    {
      code: normalizedCode,
      ...buildPlanTypeFilter(normalizedPlanType),
    },
    {
      $set: {
        planType: normalizedPlanType,
        title: normalizedTitle,
        priceNum,
        isActive: true,
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  ).lean();

  return { ok: true, plan };
}

async function setPlanPrice({ code, priceNum, planType = "digitalpass" }) {
  const normalizedCode = normalizePlanCode(code);
  const normalizedPlanType = normalizePlanType(planType, null);
  if (!normalizedCode) {
    return { ok: false, code: "INVALID_PLAN_CODE" };
  }

  if (!normalizedPlanType) {
    return { ok: false, code: "INVALID_PLAN_TYPE" };
  }

  if (!Number.isSafeInteger(priceNum) || priceNum <= 0) {
    return { ok: false, code: "INVALID_PRICE" };
  }

  const existingPlan = await db.Plan.findOne({
    code: normalizedCode,
    isActive: true,
    ...buildPlanTypeFilter(normalizedPlanType),
  });
  if (!existingPlan) {
    return { ok: false, code: "PLAN_NOT_FOUND" };
  }

  existingPlan.priceNum = priceNum;
  await existingPlan.save();

  return { ok: true, plan: existingPlan.toObject() };
}

async function removePlan({ code, planType = "digitalpass" }) {
  const normalizedCode = normalizePlanCode(code);
  const normalizedPlanType = normalizePlanType(planType, null);
  if (!normalizedCode) {
    return { ok: false, code: "INVALID_PLAN_CODE" };
  }

  if (!normalizedPlanType) {
    return { ok: false, code: "INVALID_PLAN_TYPE" };
  }

  const existingPlan = await db.Plan.findOne({
    code: normalizedCode,
    isActive: true,
    ...buildPlanTypeFilter(normalizedPlanType),
  });
  if (!existingPlan) {
    return { ok: false, code: "PLAN_NOT_FOUND" };
  }

  existingPlan.isActive = false;
  await existingPlan.save();

  return { ok: true, plan: existingPlan.toObject() };
}

module.exports = {
  normalizePlanCode,
  normalizePlanType,
  getAllPlans,
  getAllPlanCodes,
  getPlanByCode,
  upsertPlan,
  setPlanPrice,
  removePlan,
};
