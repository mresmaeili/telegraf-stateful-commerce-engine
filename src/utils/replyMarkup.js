const { Markup } = require("telegraf");
const { formatMoneyListUi } = require("./formatters");

const buildPlanSelectionMarkup = (
  plans,
  { confirmPrefix = "confirm", unavailablePrefix = "unavailable" } = {},
) => {
  const rows = [];

  const isUnlimitedPlan = (planRow) => {
    const code = String(planRow?.code || "").toLowerCase();
    const title = String(planRow?.plan?.title || "");
    return code.startsWith("unlimited_") || title.toLowerCase().includes("unlimited");
  };

  const buildPlanButton = (planRow) => {
    const isAvailable = Boolean(planRow.isAvailable);
    const statusLabel = isAvailable ? "🟢" : "🔴";
    const callback = isAvailable
      ? `${confirmPrefix}_${planRow.code}`
      : `${unavailablePrefix}_${planRow.code}`;
    const price = Number(planRow.plan.priceNum || 0);
    const priceLabel = formatMoneyListUi(price);
    const unitLabel = "";

    return Markup.button.callback(
      `${statusLabel} ${planRow.plan.title} - ${priceLabel} ${unitLabel}`,
      callback,
    );
  };

  for (let i = 0; i < plans.length; ) {
    const current = plans[i];
    if (isUnlimitedPlan(current)) {
      rows.push([buildPlanButton(current)]);
      i += 1;
      continue;
    }

    const next = i + 1 < plans.length ? plans[i + 1] : null;
    if (next && !isUnlimitedPlan(next)) {
      rows.push([buildPlanButton(current), buildPlanButton(next)]);
      i += 2;
      continue;
    }

    rows.push([buildPlanButton(current)]);
    i += 1;
  }

  return Markup.inlineKeyboard(rows);
};

module.exports = {
  buildPlanSelectionMarkup,
};
