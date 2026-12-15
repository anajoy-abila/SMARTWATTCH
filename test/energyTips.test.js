const test = require('node:test');
const assert = require('node:assert/strict');
const { energyTipKey, generateEnergyTips } = require('../services/energyTips');

test('preserves the existing daily-limit and appliance-category recommendations', () => {
  const tips = generateEnergyTips([
    { category: 'Cooling' },
    { category: 'Kitchen' },
    { category: 'Entertainment' },
    { category: 'Laundry' }
  ], 25, 10, 12.34);

  assert.deepEqual(tips, [
    {
      category: 'Alert',
      title: 'Daily Limit Reached',
      text: "Today's recorded usage (12.3 kWh) reached your daily threshold of 10.0 kWh. Unplug idle devices to curb overage."
    },
    {
      category: 'Cooling',
      title: 'Optimal Air Conditioner Setting',
      text: 'Running your AC at 24°C–25°C instead of 20°C reduces compressor workload, lowering daily electricity consumption by up to 25%.'
    },
    {
      category: 'Kitchen',
      title: 'Refrigerator Airflow & Door Seals',
      text: 'Maintain a 3-inch gap behind your refrigerator for coil ventilation. Worn rubber door gaskets cause cold leaks, spiking monthly power draw.'
    },
    {
      category: 'Standby Power',
      title: 'Eliminate Phantom Power Draw',
      text: 'Gaming consoles, PCs, and smart TVs on standby consume 5–15W continuously. Use switchable extension strips to eliminate idle power.'
    },
    {
      category: 'Laundry',
      title: 'Full Laundry Loads',
      text: 'Wash full batches using cold water wash cycles to save up to 80% on water heating energy.'
    }
  ]);
});

test('preserves the General recommendation when no other rule matches', () => {
  assert.deepEqual(generateEnergyTips([], 0, 10, 0), [
    {
      category: 'General',
      title: 'Track Peak Appliance Usage',
      text: 'Heating and cooling appliances drive the majority of household costs. Consistently record daily hours to pinpoint conservation opportunities.'
    }
  ]);
});

test('uses stable recommendation keys independent of tip text', () => {
  assert.equal(energyTipKey({ category: 'Alert', title: 'variable title', text: 'variable text' }), 'daily_limit');
  assert.equal(energyTipKey({ category: 'Cooling', title: 'variable title', text: 'variable text' }), 'category:Cooling');
  assert.equal(energyTipKey({ category: 'Standby Power', title: 'variable title', text: 'variable text' }), 'category:Entertainment');
  assert.equal(energyTipKey({ category: 'General', title: 'variable title', text: 'variable text' }), 'general');
});
