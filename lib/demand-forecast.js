const dates = require('./dates');

const week = 7 * 24 * 60 * 60 * 1000;
const trainingWeeks = 4;
const heldOutWeeks = 4;
const historyWeeks = trainingWeeks + heldOutWeeks;

function dateKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function recentMean(units, end) {
  return units.slice(end - trainingWeeks, end).reduce((sum, qty) => sum + qty, 0) / trainingWeeks;
}

function getDemandForecast(db, today = dates.today()) {
  const day = new Date(dates.normalizeDateKey(today));
  const weekStart = day.getTime() - ((day.getUTCDay() + 6) % 7) * (week / 7);
  const historyStart = weekStart - historyWeeks * week;
  const products = db.products || [];
  const weekly = new Map(products.map(product => [Number(product.id), Array(historyWeeks).fill(0)]));

  let enoughHistory = false;
  for (const order of db.orders || []) {
    const date = Date.parse(dates.normalizeDateKey(order.date));
    if (!Number.isFinite(date) || date >= weekStart) continue;
    if (date <= historyStart) enoughHistory = true;
    if (date < historyStart || !Array.isArray(order.items)) continue;

    const index = Math.floor((date - historyStart) / week);
    for (const item of order.items) {
      const units = weekly.get(Number(item?.id));
      const qty = item?.qty;
      if (units && ['number', 'string'].includes(typeof qty) && /^\d+$/.test(qty) &&
          Number.isSafeInteger(Number(qty)) && Number(qty) > 0) {
        units[index] += Number(qty);
      }
    }
  }

  let observations = 0;
  let forecastError = 0;
  let baselineError = 0;
  const rows = products.map(({ id, sku, name }) => {
    const units = weekly.get(Number(id));
    // Select the evaluation cohort before looking at any held-out weeks.
    if (enoughHistory && units.slice(0, trainingWeeks).some(qty => qty > 0)) {
      for (let end = trainingWeeks; end < historyWeeks; end++) {
        forecastError += Math.abs(recentMean(units, end) - units[end]);
        baselineError += Math.abs(units[end - 1] - units[end]);
        observations++;
      }
    }
    return {
      productId: id, sku, name,
      forecastUnits: enoughHistory && units.some(qty => qty > 0) ? recentMean(units, historyWeeks) : null
    };
  });

  return {
    weekStart: dateKey(weekStart),
    historyStart: dateKey(historyStart),
    enoughHistory,
    measure: 'gross_booked_units',
    forecastMethod: 'four_week_mean',
    baselineMethod: 'previous_week',
    evaluation: {
      heldOutStart: dateKey(weekStart - heldOutWeeks * week),
      observations,
      forecastMae: observations ? forecastError / observations : null,
      baselineMae: observations ? baselineError / observations : null
    },
    products: rows
  };
}

module.exports = { getDemandForecast };
