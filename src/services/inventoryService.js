const db = require("../../database");
const {
  getAllPlans,
  getPlanByCode,
  normalizePlanCode,
} = require("./planService");

async function getConfigStatsByPlan(planCodes, { configType = "digitalpass" } = {}) {
  if (!Array.isArray(planCodes) || !planCodes.length) {
    return new Map();
  }

  const configTypeFilter =
    configType === "digitalpass"
      ? { $or: [{ configType: "digitalpass" }, { configType: { $exists: false } }] }
      : { configType: "licensekey" };

  const rows = await db.Config.aggregate([
    { $match: { planCode: { $in: planCodes }, ...configTypeFilter } },
    {
      $group: {
        _id: { planCode: "$planCode", isSold: "$isSold" },
        count: { $sum: 1 },
      },
    },
  ]);

  const statsMap = new Map();

  for (const row of rows) {
    const code = row?._id?.planCode;
    if (!code) continue;

    const current = statsMap.get(code) || { available: 0, sold: 0 };
    if (row?._id?.isSold) {
      current.sold += row.count;
    } else {
      current.available += row.count;
    }

    statsMap.set(code, current);
  }

  return statsMap;
}

async function getAvailablePlans({ configType = "digitalpass" } = {}) {
  const normalizedConfigType =
    String(configType || "digitalpass").toLowerCase() === "licensekey" ? "licensekey" : "digitalpass";
  const allPlans = await getAllPlans({ planType: normalizedConfigType });
  const planCodes = allPlans.map((plan) => plan.code);
  const statsByPlan = await getConfigStatsByPlan(planCodes, {
    configType: normalizedConfigType,
  });

  return allPlans.map((plan) => {
    const code = plan.code;
    const count = statsByPlan.get(code)?.available || 0;

    return {
      code,
      plan,
      count,
      isAvailable: count > 0,
    };
  });
}

async function getPlanStock(planCode, { configType = "digitalpass" } = {}) {
  const normalizedConfigType =
    String(configType || "digitalpass").toLowerCase() === "licensekey" ? "licensekey" : "digitalpass";
  const normalizedPlanCode = normalizePlanCode(planCode);
  const plan = await getPlanByCode(normalizedPlanCode, {
    planType: normalizedConfigType,
  });
  if (!plan) return null;

  const statsByPlan = await getConfigStatsByPlan([normalizedPlanCode], {
    configType: normalizedConfigType,
  });
  const available = statsByPlan.get(normalizedPlanCode)?.available || 0;
  const sold = statsByPlan.get(normalizedPlanCode)?.sold || 0;
  const total = available + sold;
  const stockPercent = total > 0 ? (available / total) * 100 : 0;

  return {
    code: normalizedPlanCode,
    plan,
    available,
    sold,
    total,
    stockPercent,
  };
}

async function getAllPlanStock({ configType = "digitalpass" } = {}) {
  const normalizedConfigType =
    String(configType || "digitalpass").toLowerCase() === "licensekey" ? "licensekey" : "digitalpass";
  const plans = await getAllPlans({ planType: normalizedConfigType });
  const planCodes = plans.map((plan) => plan.code);
  const statsByPlan = await getConfigStatsByPlan(planCodes, {
    configType: normalizedConfigType,
  });

  const rows = [];

  for (const plan of plans) {
    const available = statsByPlan.get(plan.code)?.available || 0;
    const sold = statsByPlan.get(plan.code)?.sold || 0;
    const total = available + sold;
    const stockPercent = total > 0 ? (available / total) * 100 : 0;

    rows.push({
      code: plan.code,
      plan,
      available,
      sold,
      total,
      stockPercent,
    });
  }

  return rows;
}

async function getLowStockPlans(threshold = 5, { configType = "digitalpass" } = {}) {
  const all = await getAllPlanStock({ configType });
  return all.filter((row) => row.available <= threshold);
}

module.exports = {
  getAvailablePlans,
  getPlanStock,
  getAllPlanStock,
  getLowStockPlans,
};
