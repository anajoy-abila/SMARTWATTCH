function generateEnergyTips(appliances, monthKwh, dailyLimitKwh, todayKwh) {
  const tips = [];

  if (todayKwh >= dailyLimitKwh) {
    tips.push({
      category: 'Alert',
      title: 'Daily Limit Reached',
      text: `Today's recorded usage (${todayKwh.toFixed(1)} kWh) reached your daily threshold of ${dailyLimitKwh.toFixed(1)} kWh. Unplug idle devices to curb overage.`
    });
  }

  const categories = appliances.map(a => a.category);

  if (categories.includes('Cooling')) {
    tips.push({
      category: 'Cooling',
      title: 'Optimal Air Conditioner Setting',
      text: 'Running your AC at 24°C–25°C instead of 20°C reduces compressor workload, lowering daily electricity consumption by up to 25%.'
    });
  }

  if (categories.includes('Kitchen')) {
    tips.push({
      category: 'Kitchen',
      title: 'Refrigerator Airflow & Door Seals',
      text: 'Maintain a 3-inch gap behind your refrigerator for coil ventilation. Worn rubber door gaskets cause cold leaks, spiking monthly power draw.'
    });
  }

  if (categories.includes('Entertainment')) {
    tips.push({
      category: 'Standby Power',
      title: 'Eliminate Phantom Power Draw',
      text: 'Gaming consoles, PCs, and smart TVs on standby consume 5–15W continuously. Use switchable extension strips to eliminate idle power.'
    });
  }

  if (categories.includes('Laundry')) {
    tips.push({
      category: 'Laundry',
      title: 'Full Laundry Loads',
      text: 'Wash full batches using cold water wash cycles to save up to 80% on water heating energy.'
    });
  }

  if (tips.length === 0) {
    tips.push({
      category: 'General',
      title: 'Track Peak Appliance Usage',
      text: 'Heating and cooling appliances drive the majority of household costs. Consistently record daily hours to pinpoint conservation opportunities.'
    });
  }

  return tips;
}

function energyTipKey(tip) {
  if (tip.category === 'Alert') return 'daily_limit';
  if (tip.category === 'General') return 'general';
  const category = tip.category === 'Standby Power' ? 'Entertainment' : tip.category;
  return `category:${category}`;
}

module.exports = { energyTipKey, generateEnergyTips };
