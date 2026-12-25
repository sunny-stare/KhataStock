const { getDemandForecast } = require('./demand-forecast');
const { getSellableStock } = require('./inventory');

function getReorderSuggestions(db, leadTimeDays) {
  const forecast = getDemandForecast(db);
  const products = new Map((db.products || []).map(product => [product.id, product]));

  return {
    leadTimeDays,
    weekStart: forecast.weekStart,
    enoughHistory: forecast.enoughHistory,
    measure: forecast.measure,
    forecastMethod: forecast.forecastMethod,
    products: forecast.products.map(row => {
      const sellableUnits = getSellableStock(products.get(row.productId));
      const projectedUnits = row.forecastUnits === null ? null : row.forecastUnits * leadTimeDays / 7;
      const leadTimeDemandUnits = projectedUnits !== null && Number.isSafeInteger(Math.ceil(projectedUnits))
        ? projectedUnits : null;

      return {
        ...row,
        sellableUnits,
        leadTimeDemandUnits,
        suggestedOrderUnits: leadTimeDemandUnits === null ? null : Math.max(0, Math.ceil(leadTimeDemandUnits - sellableUnits))
      };
    })
  };
}

module.exports = { getReorderSuggestions };
