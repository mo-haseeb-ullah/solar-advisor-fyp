'use strict';
// The power in each preset is for one appliance. A separate energy band is
// expressed per hour (W), per day (units), or per use (units), as indicated.
SA.ApplianceRoutines = (() => {
  function family(category, mode, variants, note = '') {
    return { category, mode, variants, note };
  }
  const customWatts = 'Enter my wattage';
  const catalog = {
    Fans: family('cooling', 'fan', {
      'Regular ceiling fan': 75,
      'Inverter ceiling fan': 50,
      'Pedestal fan': 60,
      '40 W exhaust fan': 40,
      '60 W exhaust fan': 60,
    }),
    Lights: family('lighting', 'hours', {
      '9 W bulb': 9,
      '10 W bulb': 10,
      '15 W bulb': 15,
      '20 W bulb': 20,
      '30 W bulb': 30,
      '18 W LED tube': 18,
      '20 W LED tube': 20,
      '36 W fluorescent tube with ballast': 42,
      '23 W energy saver': 23,
      '60 W bulb': 60,
      'Other bulb wattage': 0,
    }),
    Fridge: family(
      'kitchen',
      'daily',
      {
        'Small fridge (up to 250 L)': [100, 0.55, 1.2],
        'Medium fridge (251–400 L)': [150, 0.95, 2.5],
        'Large fridge (over 400 L)': [200, 1.45, 3.2],
        'Fridge size unknown': [150, 1, 1.8],
      },
      'Includes the time the fridge switches itself off.',
    ),
    AC: family(
      'cooling',
      'ac',
      { 'Inverter AC': 1500, 'Regular AC': 1750, 'AC type unknown': 1500 },
      'Cooling estimates vary with weather, room temperature and how long the AC runs.',
    ),
    'Washing machine': family('washing', 'sessions', {
      'Timer / twin-tub (cold wash)': 500,
      'Automatic · tap-temperature wash': [500, 0.15, 0.60],
      'Automatic · geyser supplies hot water': [500, 0.15, 0.60],
      'Automatic · cold wash': [500, 0.15, 0.25],
      'Automatic · eco wash': [2000, 0.5, 0.9],
      'Automatic · hot wash (60 °C)': [2000, 1.1, 1.7],
      'Automatic · setting unsure': [2000, 0.15, 1.7],
      'Cold top-load wash': [500, 0.15, 0.25],
      'Semi-automatic cold wash': [500, 0.15, 0.25],
      'Front-load eco wash': [2000, 0.5, 0.9],
      'Front-load hot wash (60 °C)': [2000, 1.1, 1.7],
    }),
    'Water pump': family('pumping', 'minutes', {
      'Water pump': [1250, 520, 1250],
      'Half horsepower pump': [550, 520, 550],
      'One horsepower pump': 1250,
    }),
    TV: family(
      'entertainment',
      'hours',
      { '32-inch LED TV': [45, 27, 45], '43-inch LED TV': [74, 48, 74], '55-inch LED TV': [90, 59, 90],
        '65-inch LED TV': [125, 98, 125], '75-inch LED TV': [165, 107, 165] },
      'The range covers ordinary and brighter viewing on example models.',
    ),
    'Deep freezer': family('kitchen', 'daily', {
      'Inverter freezer': [250, 0.8, 1.6],
      'Conventional freezer': [250, 1.5, 2.8],
      'Freezer type unknown': [250, 1.5, 2.2],
    }),
    'Room cooler': family('cooling', 'hours', {
      'Standard room cooler': [230, 180, 230],
      'Large room cooler': [350, 250, 350],
      '12 V cooler': [100, 80, 100],
      [customWatts]: 0,
    }, 'Power estimates use reference cooler ratings. Speed and model affect actual use. Count only the months you use the cooler.'),
    Iron: family(
      'heating',
      'minutes',
      { 'Dry iron': 1000, 'Steam iron': 2000 },
      'Full-power allowance. An iron uses less while its thermostat is off.',
    ),
    Microwave: family(
      'kitchen',
      'minutes',
      { '800 W cooking output': 1200, '900 W cooking output': 1400, '1200 W cooking output': 1800, [customWatts]: 0 },
      'Uses electricity drawn from the socket on full power. Lower settings can use less.',
    ),
    'Air fryer': family(
      'kitchen',
      'sessions',
      { 'Air fryer': [1400, 0.287, 0.54], 'Chips (about 23 minutes)': [1400, 0.287, 0.287], 'Roast (about 53 minutes)': [1400, 0.54, 0.54] },
      'Uses two example cooking sessions (about 0.29 and 0.54 units). Your recipe and portion may use more or less.',
    ),
    'Induction stove': family('kitchen', 'minutes', {
      '1200 W cooking setting': 1200,
      '1800 W cooking setting': 1800,
      [customWatts]: 0,
    }, 'Count active cooking minutes at the selected power. Lower settings and cycling can reduce actual use.'),
    Kettle: family('kitchen', 'minutes', { 'Electric kettle': 1500 }),
    'Electric geyser': family('heating', 'geyser', { 'Electric geyser': 0 }),
    Heating: family(
      'heating',
      'hours',
      {
        '400 W room heater': 400,
        '800 W room heater': 800,
        '1200 W room heater': 1200,
        '2000 W fan heater': 2000,
        [customWatts]: 0,
        'Electric geyser': 3000,
      },
      'Count the hours the element heats. Using total switched-on time gives a full-power allowance.',
    ),
    'Water dispenser': family('kitchen', 'hours', {
      'Tabletop dispenser': 100,
      'Efficient tabletop dispenser': 50,
      [customWatts]: 0,
    }, 'Reference power from K-Electric. Count active running time or enter measured average watts for the hours it stays on.'),
    'Food processor': family('kitchen', 'minutes', {
      'Standard food processor': 600,
      'Efficient food processor': 400,
      [customWatts]: 0,
    }, 'Count the minutes the motor runs.'),
    'Small kitchen appliances': family('kitchen', 'minutes', {
      'Toaster': 1000,
      'Drip coffee maker': 800,
      [customWatts]: 0,
    }),
    'Vacuum cleaner': family('other', 'minutes', {
      'Standard upright vacuum': 1200,
      'Efficient upright vacuum': 800,
      [customWatts]: 0,
    }),
    'Air purifier': family('other', 'hours', {
      'HEPA air purifier': 100,
      [customWatts]: 0,
    }),
    Electronics: family(
      'other',
      'hours',
      { Laptop: 65, 'Desktop computer': 200, 'Desktop with accessories': 250, 'Inkjet printer': 50, 'Internet router': 10 },
      'Uses typical power allowances. Actual draw depends on the model and activity.',
    ),
    Custom: family(
      'other',
      'hours',
      { 'Custom appliance': 0 },
      'Uses the watts and hours you enter. For equipment that switches on and off, count the time it actually draws that power.',
    ),
  };
  const fanPower = {
    'Regular ceiling fan': { Low: [20, 55], Medium: [35, 65], High: [70, 90], Unsure: [20, 90] },
    'Inverter ceiling fan': { Low: [7, 19], Medium: [25, 35], High: [30, 50], Unsure: [7, 50] },
  };
  const acPower = {
    'Inverter AC': { '1 ton': [1100, 450, 1000], '1.5 ton': [1500, 700, 1400], '2 ton': [2000, 950, 2150] },
    'Regular AC': { '1 ton': [1200, 600, 1200], '1.5 ton': [1750, 1100, 1900], '2 ton': [2200, 1400, 2400] },
  };
  // Keep earlier variants editable with their original calculation.
  const previousVariants = {
    'Washing machine': ['Automatic · cold wash', 'Cold top-load wash', 'Semi-automatic cold wash', 'Front-load eco wash', 'Front-load hot wash (60 °C)'],
    'Water pump': ['Half horsepower pump', 'One horsepower pump'],
    'Air fryer': ['Chips (about 23 minutes)', 'Roast (about 53 minutes)'],
    Heating: ['Electric geyser'],
  };
  function availableVariants(familyName, savedVariant) {
    return Object.keys(catalog[familyName].variants).filter(v =>
      v === savedVariant || !previousVariants[familyName]?.includes(v));
  }
  const kettleEnergy = { '1 cup (250 ml)': 0.047, '2 cups (500 ml)': 0.070, '3 cups (750 ml)': 0.093,
    '4 cups (1 litre)': 0.117, '5 cups (1.25 litres)': 0.140 };
  const alwaysOnTank = 'Storage tank left on all day';
  // Published 24-hour standby consumption at 65 °C: STIEBEL ELTRON SH S and PSH Trend.
  const standingLoss = { '30 L': [0.46, 0.53], '50 L': [0.54, 0.73], '80 L': [0.67, 0.79] };
  function tankExample(size, qty) {
    const band = standingLoss[size];
    if (!band) return null;
    const litres = parseInt(size, 10);
    const days = 30;
    const standby = band.map(kWh => kWh * qty * days);
    // One full tank per day, 20 to 65 °C, electric resistance recovery efficiency 98%.
    const reheating = litres * 0.001163 * (65 - 20) / 0.98 * qty * days;
    return { standby, withDailyRefill: standby.map(kWh => kWh + reheating) };
  }
  function calculate(familyName, variant, qty, s) {
    const spec = catalog[familyName];
    const raw = spec.variants[variant];
    const [rated, low, high] = Array.isArray(raw) ? raw : [raw, raw, raw];
    let watt = rated || Number(s.watts);
    let range = [low, high];
    let typical;
    let factor = qty;
    let hours = Number(s.hours || 0);
    const days = Number(s.days || 7);
    if (spec.mode === 'geyser') {
      watt = Number(s.power === 'Other' ? s.watts : parseInt(s.power, 10)) || 0;
      hours = !s.timing || s.timing === 'Known time' ? Number(s.minutes || 0) / 60 : 0;
      const limit = watt * hours * qty * days / 7000;
      return { watt, hours, days, daily_low: 0, daily_high: limit, daily_plan: 0 };
    } else if (familyName === 'Kettle' && s.fill) {
      range = [kettleEnergy[s.fill], kettleEnergy[s.fill]];
      factor = qty * Number(s.boils || 0) * days / 7;
    } else if (variant === 'Timer / twin-tub (cold wash)') {
      hours = Number(s.minutes || 0) / 60;
      // Approximate a sequence of 15 minutes washing and 5 minutes spinning,
      // using 280–300 W wash and 130–200 W spin motors (one at a time).
      range = [242.5, 275];
      factor = qty * hours * days / 7000;
    } else if (spec.mode === 'daily') {
      hours = 24;
      if (+s.year > 0) range = [s.year / 365, s.year / 365];
    } else if (spec.mode === 'sessions') {
      factor = Number(s.sessions || 0) / 7; // Total household sessions for this entry
    } else {
      if (spec.mode === 'minutes') hours = Number(s.minutes || 0) / 60;
      if (spec.mode === 'fan') range = fanPower[variant]?.[s.speed] || range;
      if (!rated) range = [watt, watt];
      if (variant === 'Water pump' && +s.watts > 0) {
        watt = Number(s.watts);
        range = [watt, watt];
      }
      factor *= (hours * days) / 7000;
      if (familyName === 'Room cooler') factor *= Number(s.months ?? 12) / 12;
      if (spec.mode === 'ac') {
        const band = acPower[variant]?.[s.size];
        if (band) {
          [watt, ...range] = band;
          const typicalW = variant === 'Inverter AC' ? [650, 1000, 1350] : [850, 1450, 1950];
          typical = (typicalW[['1 ton', '1.5 ton', '2 ton'].indexOf(s.size)] * hours) / 1000;
        } else range = [0, 0];
        factor = qty * (Number(s.coolDays) / 30) * (Number(s.months) / 12);
        if (+s.measured > 0 && hours > 0) {
          typical = Number(s.measured);
          range = [typical, typical];
        } else range = range.map((w) => (w * hours) / 1000);
      }
    }
    return {
      watt,
      hours,
      days,
      daily_low: range[0] * factor,
      daily_high: range[1] * factor,
      daily_plan: (typical ?? (range[0] + range[1]) / 2) * factor,
    };
  }
  return { catalog, calculate, availableVariants, customWatts, kettleEnergy, alwaysOnTank, standingLoss, tankExample };
})();
