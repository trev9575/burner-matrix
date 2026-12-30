/* Burner data rules, shared by the page's "Add a burner" form and the build check
   (scripts/validate.js). Edit the vocab lists here if a new option is ever needed. */
(function (root) {
  const POWER = ['12 VDC', '24 VDC', '120 VAC', '240 VAC', '220 VAC 50 Hz', '208 VAC 3P', '480 VAC 3P', 'no power'];
  const MODES = ['on/off', 'on/off-lfs', 'low-high-low', 'modulating']; // on/off-lfs = On/Off with low fire start
  const APPS = ['residential', 'light commercial', 'commercial/industrial', 'pressure washers/road equipment', 'oil-to-gas conversion', 'ovens/process'];
  const APPROVALS = ['UL Listed', 'UL Recognized', 'CSA', 'Mass Code Approved'];
  const UL_CLASSES = ['UL Listed', 'UL Recognized', 'Non-UL'];
  const DIMS_TEXT = ['spec sheet', 'not published'];
  const REQUIRED = ['name', 'brand', 'fuel', 'min', 'max', 'power', 'modes', 'dims', 'applications', 'notes', 'link'];
  const HZ50 = ['120 VAC']; // supplies that can also be 50 Hz (240 / 220 VAC single phase are two voltages of their own)
  // "208-240 VAC 1P" was one voltage until it was split into these two.
  const VOLD3 = '208-240 VAC 3P', V208 = '208 VAC 3P'; // renamed at the same time
  const VOLD = '208-240 VAC 1P', V240 = '240 VAC', V220 = '220 VAC 50 Hz';
  // brings a burner over: always 240 / 60, and 220 / 50 when it was marked as coming in 50 Hz. true when something changed
  function splitVolt(b) {
    if (!b || !Array.isArray(b.power)) return false; const h = b.hz50, on = h === true || (Array.isArray(h) && h.includes(VOLD)), had = b.power.includes(VOLD) || b.power.includes(VOLD3);
    const vs = Array.isArray(b.variants) ? b.variants.filter(v => v && Array.isArray(v.power) && (v.power.includes(VOLD) || v.power.includes(VOLD3))) : []; if (!had && !vs.length && b.powerStd !== VOLD && b.powerStd !== VOLD3 && !(Array.isArray(h) && h.includes(VOLD))) return false;
    const sp = l => { const s = new Set(l.flatMap(p => p === VOLD3 ? [V208] : p !== VOLD ? [p] : on ? [V240, V220] : [V240])); return [...POWER.filter(p => s.has(p)), ...[...s].filter(p => !POWER.includes(p))]; };
    b.power = sp(b.power); for (const v of vs) v.power = sp(v.power); if (b.powerStd === VOLD) b.powerStd = V240; if (b.powerStd === VOLD3) b.powerStd = V208;
    if (h !== undefined) { const k = h === true ? b.power.filter(p => HZ50.includes(p)) : Array.isArray(h) ? h.filter(p => p !== VOLD) : h; if (Array.isArray(k) && !k.length) delete b.hz50; else b.hz50 = k; }
    return true;
  }
  // and an RFQ that hasn't gone out yet, or a copy of an older one: its burner, voltage, site power, note and 50 Hz tick. Returns a new object, or r itself
  function splitRFQ(r) {
    const old = r && r.burner && Array.isArray(r.burner.power) && [r.burner, ...(r.burner.variants || [])].some(v => v && [VOLD, VOLD3].some(o => (v.power || []).includes(o))); if (!old) return r;
    const o = JSON.parse(JSON.stringify(r)), five = !!(o.sel && Array.isArray(o.sel.hz50) && o.sel.hz50.includes('240')); splitVolt(o.burner);
    const to = five && o.burner.power.includes(V220) ? V220 : V240, tx = t => typeof t === 'string' ? t.replace(/208[–-]240 VAC 1(?:Φ|P)( \(std\))?/g, (m, s) => to + (s && to === V240 ? s : '')).replace(/208[–-]240 VAC 3/g, '208 VAC 3') : t;
    if (o.fields) for (const k of ['q-v', 'q-pwr']) if (k in o.fields) o.fields[k] = tx(o.fields[k]);
    if (o.xfmr) o.xfmr = tx(o.xfmr); if (o.sel && Array.isArray(o.sel.hz50)) o.sel.hz50 = o.sel.hz50.filter(v => v !== '240'); return o;
  }
  const OPTIONAL = ['powerText', 'airTube', 'powerStd', 'biofuel', 'propane', 'discontinued', 'image', 'flameLength', 'flameWidth', 'minChamber', 'turndown', 'overfire', 'motorHp', 'stepDown', 'valveRule', 'gasTrain', 'gasTrains', 'gasTrainStd', 'phaseOut', 'phaseOutBy', 'phaseOutNote', 'airTubes', 'airTubeStd', 'hz50', 'approvals', 'variants', 'rfqForm'];
  // The RFQ sheet's built-in boxes, by section. Each burner's rfqForm can hide them, rename them, give a text box a dropdown
  // of choices (fixed: false) and add new boxes of its own. sec: customer / application / config; dd = already a dropdown.
  // Fixed ones get their choices from the burner or the matrix, so only their label can change; Company can't be hidden.
  const RFQ_BOXES = [
    { id: 'q-co', label: 'Company', sec: 'customer', keep: true }, { id: 'q-ct', label: 'Contact', sec: 'customer' }, { id: 'q-ph', label: 'Phone', sec: 'customer' },
    { id: 'q-em', label: 'Email', sec: 'customer' }, { id: 'q-job', label: 'Project / job name', sec: 'customer' }, { id: 'q-addr', label: 'Site address', sec: 'customer' },
    { id: 'q-qty', label: 'Quantity', sec: 'customer' }, { id: 'q-need', label: 'Required by date', sec: 'customer' }, { id: 'q-po', label: 'Customer ref / PO', sec: 'customer' },
    { id: 'q-app', label: 'Appliance make / model', sec: 'application' }, { id: 'q-type', label: 'Appliance type', sec: 'application', dd: true },
    { id: 'q-rate', label: 'Required input', sec: 'application', fixed: true }, { id: 'q-fuel', label: 'Fuel', sec: 'application', dd: true },
    { id: 'q-pwr', label: 'Power available on site', sec: 'application', fixed: true }, { id: 'q-ch', label: 'Combustion chamber L × W × H', sec: 'application', fixed: true },
    { id: 'q-of', label: 'Overfire pressure', sec: 'application', fixed: true }, { id: 'q-alt', label: 'Altitude', sec: 'application' },
    { id: 'q-gp', label: 'Gas supply pressure (gas burners)', sec: 'application' }, { id: 'q-ol', label: 'Oil supply (oil burners)', sec: 'application', dd: true },
    { id: 'q-vent', label: 'Venting / draft', sec: 'application', dd: true },
    { id: 'q-v', label: 'Voltage', sec: 'config', fixed: true }, { id: 'q-m', label: 'Firing mode', sec: 'config', fixed: true }, { id: 'q-gtd', label: 'Gas Train Direction', sec: 'config', fixed: true },
    { id: 'q-mount', label: 'Mounting', sec: 'config', dd: true }, { id: 'q-tube', label: 'Air Tube Length', sec: 'config', fixed: true },
    { id: 'q-ins', label: 'Insertion Depth', sec: 'config' }, { id: 'q-ctlw', label: 'Control', sec: 'config', dd: true },
    { id: 'q-pump', label: 'Pump type (oil burners)', sec: 'config', dd: true }, { id: 'q-oval', label: 'External valve (oil burners), gas valve (CG4)', sec: 'config', dd: true },
    { id: 'q-gt', label: 'Gas Train (gas burners)', sec: 'config', fixed: true },
    { id: 'q-ctl', label: 'Controls / Panel', sec: 'config', gone: true }, // no longer on RFQs; older ones may have it filled in
    { id: 'q-opt', label: 'Other Options', sec: 'config' }, { id: 'q-addo', label: 'Other / Details (Add-Ons)', sec: 'addons' },
  ];
  // the choices in these boxes always come from Pricing → Cost Adders, never from one burner's RFQ form
  const CAT_BOXES = ['q-ctlw', 'q-pump', 'q-oval'];
  function dropLists(b) { const f = b && b.rfqForm, x = f && f.boxes; if (!x || typeof x !== 'object') return false; let n = 0;
    for (const id of CAT_BOXES) if (x[id] && typeof x[id] === 'object' && 'options' in x[id]) { n++; delete x[id].options; if (!Object.keys(x[id]).length) delete x[id]; }
    if (n) { if (!Object.keys(x).length) delete f.boxes; if (!Object.keys(f).length) delete b.rfqForm; } return n > 0; }
  const RFQ_SECS = ['customer', 'application', 'config', 'addons', 'extra'];
  // a dropdown box with multi: several choices can be ticked; its value is all of them joined with "; "
  const multiVals = v => String(v ?? '').split(/;\s*/).map(x => x.trim()).filter(Boolean);
  const RFQ_TYPES = ['text', 'number', 'dropdown', 'long', 'table'];
  function checkForm(r) {
    const e = [], ok = (v, n) => typeof v === 'string' && v.trim().length > 0 && v.length <= n;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return ['rfqForm: must be an object'];
    for (const k of Object.keys(r)) if (!['hide', 'boxes', 'extra', 'title'].includes(k)) e.push(`rfqForm: unknown setting "${k}"`);
    const ids = RFQ_BOXES.map(b => b.id), opts = l => Array.isArray(l) && l.length > 0 && l.length <= 60 && l.every(o => ok(o, 80)) && new Set(l).size === l.length;
    if ('hide' in r && !(Array.isArray(r.hide) && r.hide.every(id => ids.includes(id) && id !== 'q-co') && new Set(r.hide).size === r.hide.length)) e.push('rfqForm: the hidden boxes must be built-in boxes (Company can’t be hidden)');
    if ('boxes' in r) {
      if (!r.boxes || typeof r.boxes !== 'object' || Array.isArray(r.boxes)) e.push('rfqForm: boxes must be an object');
      else for (const [id, c] of Object.entries(r.boxes)) {
        const d = RFQ_BOXES.find(b => b.id === id); if (!d) { e.push(`rfqForm: unknown box ${id}`); continue; }
        if (!c || typeof c !== 'object') { e.push(`rfqForm: ${d.label} settings must be an object`); continue; }
        for (const k of Object.keys(c)) if (!['label', 'options'].includes(k)) e.push(`rfqForm: ${d.label}: unknown setting "${k}"`);
        if ('label' in c && !ok(c.label, 60)) e.push(`rfqForm: ${d.label}: the new label must be 1–60 characters`);
        if ('options' in c && (d.fixed || !opts(c.options))) e.push(d.fixed ? `rfqForm: ${d.label}: its choices come from the burner and can’t be changed` : `rfqForm: ${d.label}: dropdown choices must be 1–60 different entries, each up to 80 characters`);
      }
    }
    if ('extra' in r) {
      if (!Array.isArray(r.extra) || r.extra.length > 40) e.push('rfqForm: extra must be a list of up to 40 boxes');
      else { const seen = new Set();
        r.extra.forEach((x, i) => { const n = x && ok(x.label, 60) ? x.label : `new box ${i + 1}`;
          if (!x || typeof x !== 'object') return e.push(`rfqForm: ${n} must be an object`);
          for (const k of Object.keys(x)) if (!['id', 'label', 'sec', 'type', 'options', 'other', 'req', 'wide', 'hint', 'table', 'multi'].includes(k)) e.push(`rfqForm: ${n}: unknown setting "${k}"`);
          if (!(typeof x.id === 'string' && /^q-x[a-z0-9]{3,12}$/.test(x.id)) || seen.has(x.id)) e.push(`rfqForm: ${n}: bad or repeated id`); seen.add(x.id);
          if (!ok(x.label, 60)) e.push(`rfqForm: new box ${i + 1} needs a label (up to 60 characters)`);
          if (!RFQ_SECS.includes(x.sec)) e.push(`rfqForm: ${n}: section must be one of ${RFQ_SECS.join(', ')}`);
          if (!RFQ_TYPES.includes(x.type)) e.push(`rfqForm: ${n}: type must be one of ${RFQ_TYPES.join(', ')}`);
          if (x.type === 'dropdown' ? !opts(x.options) : 'options' in x) e.push(x.type === 'dropdown' ? `rfqForm: ${n}: a dropdown needs 1–60 different choices` : `rfqForm: ${n}: only dropdowns have choices`);
          for (const k of ['other', 'req', 'wide', 'multi']) if (k in x && x[k] !== true) e.push(`rfqForm: ${n}: ${k} must be true or left out`);
          // option table: the rep ticks features (the columns); only parts (rows) that have every ticked feature stay possible
          if (x.type === 'table') {
            const t = x.table, cols = t && t.cols, rows = t && t.rows;
            if (!t || typeof t !== 'object' || !Array.isArray(cols) || !cols.length || cols.length > 40 || !cols.every(c => ok(c, 60)) || new Set(cols).size !== cols.length) e.push(`rfqForm: ${n}: the option table needs 1–40 different feature columns`);
            else if (!Array.isArray(rows) || !rows.length || rows.length > 200) e.push(`rfqForm: ${n}: the option table needs 1–200 parts`);
            else rows.forEach((r, j) => {
              if (!r || !ok(r.part, 40)) e.push(`rfqForm: ${n}: part ${j + 1} needs a part number`);
              else if ('desc' in r && typeof r.desc !== 'string' || String(r.desc || '').length > 160) e.push(`rfqForm: ${n}: ${r.part}: the description is too long`);
              else if (!Array.isArray(r.has) || !r.has.every(i => Number.isInteger(i) && i >= 0 && i < cols.length) || new Set(r.has).size !== r.has.length) e.push(`rfqForm: ${n}: ${r.part}: bad feature list`);
            });
            if (Array.isArray(rows) && new Set(rows.map(r => r && r.part)).size !== rows.length) e.push(`rfqForm: ${n}: each part number can only be listed once`);
          } else if ('table' in x) e.push(`rfqForm: ${n}: only option tables have a table`);
          if ('hint' in x && !ok(x.hint, 80)) e.push(`rfqForm: ${n}: the hint must be 1–80 characters`);
        }); }
    }
    if ('title' in r && !ok(r.title, 60)) e.push('rfqForm: the extra section title must be 1–60 characters');
    return e;
  }

  const str = v => typeof v === 'string' && v.trim().length > 0;
  const num = v => typeof v === 'number' && isFinite(v) && v > 0;
  const subset = (v, allowed) => Array.isArray(v) && v.length > 0 && v.every(x => allowed.includes(x)) && new Set(v).size === v.length;

  // Returns a list of problems with one burner entry; empty list = valid.
  function check(b) {
    const e = [];
    if (!b || typeof b !== 'object' || Array.isArray(b)) return ['Entry must be an object { ... }'];
    for (const k of Object.keys(b)) if (!REQUIRED.includes(k) && !OPTIONAL.includes(k)) e.push(`Unknown field "${k}"`);
    for (const k of REQUIRED) if (!(k in b)) e.push(`Missing "${k}"`);
    if ('name' in b && !str(b.name)) e.push('name: enter the model name');
    if ('brand' in b && !str(b.brand)) e.push('brand: enter the brand');
    if ('fuel' in b && !['oil', 'gas'].includes(b.fuel)) e.push('fuel: must be "oil" or "gas"');
    if ('min' in b && !num(b.min)) e.push('min: must be a number above 0');
    if ('max' in b && !num(b.max)) e.push('max: must be a number above 0');
    if (num(b.min) && num(b.max)) {
      if (b.min >= b.max) e.push('min must be lower than max');
      if (b.fuel === 'oil' && b.max > 60) e.push('oil firing rate is in GPH; max looks too high (did you enter MBH?)');
      if (b.fuel === 'gas' && b.max < 10) e.push('gas firing rate is in MBH; max looks too low (did you enter GPH or MMBH?)');
    }
    if ('power' in b && !subset(b.power, POWER)) e.push(`power: pick one or more of ${POWER.join(', ')}`);
    if ('powerStd' in b && !(Array.isArray(b.power) && b.power.includes(b.powerStd))) e.push('powerStd: must be one of the ticked power options (or leave it out)');
    if ('powerText' in b && !str(b.powerText)) e.push('powerText: describe the electrical options (e.g. "120 VAC std; 240 VAC option")');
    if ('modes' in b && !subset(b.modes, MODES)) e.push(`modes: pick one or more of ${MODES.join(', ')}`);
    if ('dims' in b) {
      const okArr = Array.isArray(b.dims) && b.dims.length === 3 && b.dims.every(num);
      if (!okArr && !DIMS_TEXT.includes(b.dims)) e.push('dims: [height, width, length] in inches (shown as L × W × H), or "spec sheet" / "not published"');
    }
    if ('airTube' in b && !str(b.airTube)) e.push('airTube: enter air tube lengths or insertion (or "See spec sheet")');
    if ('applications' in b && !subset(b.applications, APPS)) e.push(`applications: pick one or more of ${APPS.join(', ')}`);
    if ('notes' in b && !str(b.notes)) e.push('notes: add a short selling note');
    if ('link' in b && !(str(b.link) && /^https:\/\/\S+$/.test(b.link))) e.push('link: must be a full https:// address to the product page or spec sheet');
    if ('image' in b && !(str(b.image) && (/^https:\/\/\S+$/.test(b.image) || /^photos\/[\w.-]+\.(jpg|jpeg|png|webp)$/i.test(b.image) || /^data:image\//.test(b.image)))) e.push('image: a full https:// photo address, or photos/<file> for a photo stored in the repo');
    // smallest combustion chamber the burner needs at its max firing rate: [length, width, height] in inches
    if ('minChamber' in b && !(Array.isArray(b.minChamber) && b.minChamber.length === 3 && b.minChamber.every(num))) e.push('minChamber: minimum chamber size at max rate — fill in all three of length, width and height in inches (numbers above 0), or leave all three blank');
    if ('flameLength' in b && !num(b.flameLength)) e.push('flameLength: flame length in inches (a number above 0), or leave it out');
    if ('flameWidth' in b && !num(b.flameWidth)) e.push('flameWidth: flame width/diameter in inches (a number above 0), or leave it out');
    if ('turndown' in b && !(typeof b.turndown === 'number' && b.turndown >= 1 && b.turndown <= 100)) e.push('turndown: ratio as a number, e.g. 8 for 8:1 (1 = on/off), or leave it out');
    // motor horsepower as written on the spec sheet: a decimal (0.25, 1.5) or a fraction (1/7, 1 1/2)
    if ('motorHp' in b && !(typeof b.motorHp === 'string' && /^(\d{1,2}(\.\d{1,3})?|\d{1,2}\/\d{1,3}|\d{1,2} \d{1,2}\/\d{1,3})$/.test(b.motorHp) && !/^0+(\.0*)?$/.test(b.motorHp) && !/\/0+$/.test(b.motorHp))) e.push('motorHp: motor horsepower as a number or fraction, e.g. 1/7, 1/3, 1.5 (or leave it out)');
    if ('overfire' in b && !(typeof b.overfire === 'number' && b.overfire >= 0 && b.overfire <= 50)) e.push('overfire: max overfire (combustion chamber) pressure in inches WC, or leave it out');
    if ('biofuel' in b && !str(b.biofuel)) e.push('biofuel: remove it or describe the rating (e.g. "B20")');
    if ('propane' in b && !str(b.propane)) e.push('propane: remove it or describe how (e.g. "Conversion kit")');
    if ('propane' in b && b.fuel === 'oil') e.push('propane: only applies to gas burners');
    if ('airTubes' in b && !(Array.isArray(b.airTubes) && b.airTubes.length > 0 && b.airTubes.length <= 20 && b.airTubes.every(t => str(t) && t.length <= 30) && new Set(b.airTubes.map(t => t.toLowerCase())).size === b.airTubes.length))
      e.push('airTubes: a list of the air tube lengths you can order (e.g. ["6", "9", "13"]), each listed once, or leave it out');
    if ('airTubeStd' in b && !(Array.isArray(b.airTubes) && b.airTubes.includes(b.airTubeStd))) e.push('airTubeStd: must be one of the available air tube lengths (or leave it out)');
    if ('valveRule' in b && b.valveRule !== false) e.push('valveRule: use false to turn it off, or remove the field');
    if ('stepDown' in b && b.stepDown !== true) e.push('stepDown: use true, or remove the field');
    // gas burners: which side the gas train can come from (left is standard); left out = either side
    if ('gasTrain' in b && !(b.fuel === 'gas' && Array.isArray(b.gasTrain) && b.gasTrain.length && subset(b.gasTrain, ['left', 'right']) && new Set(b.gasTrain).size === b.gasTrain.length)) e.push(b.fuel === 'gas' ? 'gasTrain: tick left, right or both' : 'gasTrain: gas burners only');
    // gas burners: the gas train part numbers (e.g. HGT04) that fit it, from the Gas trains list
    if ('gasTrains' in b && !(b.fuel === 'gas' && Array.isArray(b.gasTrains) && b.gasTrains.length && b.gasTrains.length <= 500 && b.gasTrains.every(c => typeof c === 'string' && /^[A-Z0-9][A-Z0-9-]{0,23}$/.test(c)) && new Set(b.gasTrains).size === b.gasTrains.length)) e.push(b.fuel === 'gas' ? 'gasTrains: a list of gas train part numbers, each once, or leave it out' : 'gasTrains: gas burners only');
    if ('gasTrainStd' in b && !(Array.isArray(b.gasTrains) && b.gasTrains.includes(b.gasTrainStd))) e.push('gasTrainStd: the standard gas train must be one of the burner’s gas trains (or leave it out)');
    // being phased out: a warning when a rep starts an RFQ for it, with the burner to use instead (brand|name) and a note
    if ('phaseOut' in b && b.phaseOut !== true) e.push('phaseOut: use true, or remove the field');
    if ('phaseOutBy' in b && !(b.phaseOut === true && str(b.phaseOutBy) && b.phaseOutBy.length <= 120 && b.phaseOutBy.includes('|'))) e.push('phaseOutBy: the replacement burner (only with phaseOut)');
    if ('phaseOutBy' in b && str(b.phaseOutBy) && b.phaseOutBy.toLowerCase() === `${b.brand}|${b.name}`.toLowerCase()) e.push('phaseOutBy: pick a different burner as the replacement');
    if ('phaseOutNote' in b && !(b.phaseOut === true && str(b.phaseOutNote) && b.phaseOutNote.length <= 300)) e.push('phaseOutNote: up to 300 characters (only with phaseOut)');
    if (Array.isArray(b.power) && b.power.includes(V220) && !b.power.includes(V240)) e.push('power: 220 VAC 50 Hz goes with 240 VAC; tick that voltage first');
    // hz50: whether its 120 VAC supply also comes in 50 Hz (true = yes, from older saves)
    if ('hz50' in b) {
      const pw = Array.isArray(b.power) ? b.power : [], ok = b.hz50 === true ? pw.some(x => HZ50.includes(x))
        : Array.isArray(b.hz50) && b.hz50.length > 0 && new Set(b.hz50).size === b.hz50.length && b.hz50.every(x => HZ50.includes(x) && pw.includes(x));
      if (!ok) e.push('hz50: 50 Hz goes with the 120 VAC supply; tick that voltage first');
    }
    // approvals left out = not entered yet; an empty list = has none of them
    if ('approvals' in b && !(Array.isArray(b.approvals) && b.approvals.every(x => APPROVALS.includes(x)) && new Set(b.approvals).size === b.approvals.length))
      e.push(`approvals: a list of any of ${APPROVALS.join(', ')} (an empty list means none), or leave it out if not known`);
    // variants: the same model sold UL Listed, UL Recognized and/or non-UL, each on its own voltages (admin only; the matrix shows one burner)
    if ('variants' in b) {
      const v = b.variants, okV = Array.isArray(v) && v.length > 0 && v.length <= UL_CLASSES.length && v.every(x => x && UL_CLASSES.includes(x.ul) && Array.isArray(x.power) && x.power.length > 0 && new Set(x.power).size === x.power.length)
        && new Set(v.map(x => x.ul)).size === v.length;
      if (!okV) e.push(`variants: one entry per UL class (${UL_CLASSES.join(', ')}), each with at least one voltage, or leave it out`);
      else {
        if (v.some(x => x.power.some(p => p === 'no power' || !(Array.isArray(b.power) && b.power.includes(p))))) e.push('variants: each variant’s voltages must be ones ticked under Power available');
        const ul = v.map(x => x.ul).filter(x => x !== 'Non-UL').sort().join('|'), ap = (Array.isArray(b.approvals) ? b.approvals : []).filter(x => x === 'UL Listed' || x === 'UL Recognized').sort().join('|');
        if (ul !== ap) e.push('approvals: with variants, UL Listed / UL Recognized must match the variants');
      }
    } else if (Array.isArray(b.approvals) && b.approvals.includes('UL Listed') && b.approvals.includes('UL Recognized')) e.push('approvals: a burner is either UL Listed or UL Recognized, not both (use variants if it comes both ways)');
    if ('discontinued' in b && b.discontinued !== true) e.push('discontinued: use true, or remove the field');
    if ('rfqForm' in b) e.push(...checkForm(b.rfqForm));
    return e;
  }

  // Checks the whole list, including duplicate names within a brand.
  function checkAll(list) {
    if (!Array.isArray(list)) return ['burners.json must be a list [ ... ]'];
    const out = [], seen = new Set();
    list.forEach((b, i) => {
      const label = `#${i + 1}${b && b.name ? ' (' + b.name + ')' : ''}`;
      check(b).forEach(m => out.push(`${label}: ${m}`));
      const key = b && str(b.brand) && str(b.name) ? (b.brand + '|' + b.name).toLowerCase() : null;
      if (key && seen.has(key)) out.push(`${label}: duplicate of an earlier ${b.brand} ${b.name}`);
      if (key) seen.add(key);
    });
    return out;
  }

  // ---------- burner part numbers (from the Part Number Legend) ----------
  // A price configuration is MODEL-VOLTAGE (AFG-120S), and on gas burners MODEL-VOLTAGE-FIRING MODE (CG15-120S-MOD): the voltage code
  // covers voltage, phase and 50/60 Hz. Everything else is a cost adder. "*" stands for a voltage or firing mode left on Any; "?" for one the legend has no code for.
  const PN_MODELS = { oil: ['AFG', 'AF', 'SF', 'SM', 'ADC', 'SDC', 'CF375', 'CF500', 'CF800', 'CF1400', 'CF2300', 'CF2500', 'CF3500'], gas: ['CG4', 'RG4', 'CG10', 'CG1024', 'CG15', 'CG25', 'CG50'] };
  const PN_VOLT = { '12 VDC': ['12DC', '12DC'], '24 VDC': ['24DC', '24DC'], '120 VAC': ['120S', '110E'], '240 VAC': ['208S', '208S'], '220 VAC 50 Hz': ['220E', '220E'], '208 VAC 3P': ['208T', '?'], '480 VAC 3P': ['460T', '380X'] }; // [60 Hz, 50 Hz]
  const PN_MODE = { 'on/off': 'ON', 'on/off-lfs': 'LFS', 'low-high-low': 'LHL', 'modulating': 'MOD' };
  const cfgModes = b => b && b.fuel === 'gas' && Array.isArray(b.modes) ? b.modes : []; // the firing modes a burner's configurations are made for: gas only (on oil burners it's a cost adder)
  // the legend's code for one of our burners; '' = not in the legend (its configurations keep a plain description)
  const pnModel = b => { if (!b || String(b.brand).toLowerCase() !== 'beckett') return ''; const n = String(b.name).toUpperCase().replace(/[\s-]/g, ''), m = n === 'AF/AFG' ? 'AFG' : n; return (PN_MODELS[b.fuel] || []).includes(m) ? m : ''; };
  const cleanModel = v => String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9./]/g, '').slice(0, 14);
  // burners sold with or without a gas valve; the others use a separate gas train
  const gasValve = b => !!b && b.fuel === 'gas' && String(b.brand).toLowerCase() === 'beckett' && /^[CR]G4$/.test(String(b.name).toUpperCase().replace(/[\s-]/g, ''));
  const pnSet = (b, pn) => ({ model: pn && typeof pn.model === 'string' ? cleanModel(pn.model) : pnModel(b), v1: pn && pn.v1 === '240S' ? '240S' : '208S' });
  // the part number for one configuration c; '' when the burner has no model code
  function partNo(b, pn, c) {
    const p = pnSet(b, pn); if (!p.model) return '';
    const pw = (b.power || []).filter(x => x !== 'no power'), v = c.power || (pw.length === 1 ? pw[0] : ''), can50 = b.hz50 === true ? HZ50.includes(v) : Array.isArray(b.hz50) && b.hz50.includes(v);
    let volt = '*'; if (v) { const t = PN_VOLT[v]; volt = !t ? '?' : v === V240 ? p.v1 : /DC$/.test(v) || v === V220 ? t[0] : c.hz === '50' ? t[1] : c.hz === '60' || !can50 ? t[0] : '*'; }
    const ms = cfgModes(b), md = c.mode || (ms.length === 1 ? ms[0] : '');
    return p.model + '-' + volt + (ms.length ? '-' + (PN_MODE[md] || '*') : '');
  }
  const xvWord = b => gasValve(b) ? 'gas valve' : 'external valve';
  const describe = (b, c) => [c.power, c.hz && c.hz + ' Hz', c.mode && cfgModes(b).length > 1 && MODEW[c.mode]].filter(Boolean).join(' · ');
  // the name a configuration gets by itself: the part number, or its voltage in words when the burner has no model code
  function autoName(b, pn, c) {
    const no = partNo(b, pn, c); if (!no) return describe(b, c) || 'Any voltage';
    return no.includes('?') ? `${no} · ${describe(b, c)}` : no;
  }

  // ---------- cost adders ----------
  // the built-in options a burner's RFQ offers besides its voltage, controls and pumps: external / gas valve, long air tube and firing mode.
  // named: this burner's RFQ offers controls by name, so "With Control" isn't one of its choices
  const MODEW = { 'on/off': 'On/Off', 'on/off-lfs': 'On/Off With LFS', 'low-high-low': 'Lo-Hi-Lo', 'modulating': 'Modulating' };
  function optAdders(b, named) {
    const hide = new Set((b.rfqForm && b.rfqForm.hide) || []), out = [], add = (box, key, name) => { if (!hide.has(box)) out.push({ key, name }); };
    if (!named) add('q-ctlw', 'ctl:with', 'With Control');
    if (b.fuel === 'oil') add('q-oval', 'xv:with', 'With External Valve'); else if (gasValve(b)) add('q-oval', 'gv:with', 'With Gas Valve');
    const len = Array.isArray(b.airTubes) ? b.airTubes.map(parseFloat).filter(n => n > 0) : []; if (!len.length || len.some(n => n > 9)) add('q-tube', 'tube:long', 'Air Tube Over 9″');
    if (!cfgModes(b).length && (b.modes || []).length > 1) for (const m of b.modes) add('q-m', 'mode:' + m, MODEW[m] || m);
    return out;
  }
  // is a part used on this burner? used: 'all' | 'oil' | 'gas' | [burner keys]; not / also: burners taken off / added on top
  function usedOn(it, b) {
    const k = (b.brand + '|' + b.name).toLowerCase(); if (Array.isArray(it.used)) return it.used.includes(k);
    return (it.also || []).includes(k) || ((it.used === 'all' || it.used === b.fuel) && !(it.not || []).includes(k));
  }

  // the dropdowns an admin's own cost adder categories add to a burner's RFQ. rp = the choices sent by the server (lib/catalog.js forRFQ)
  const pickBoxes = (b, rp) => ((rp && rp.cats) || []).filter(c => c.kind === 'pick').map(c => ({ id: c.box, label: c.name, sec: c.addon ? 'addons' : 'config', type: 'dropdown', ...(c.multi ? { multi: true, ...(c.addon ? {} : { other: true }) } : {}), options: [...c.items.filter(i => usedOn(i, b)).map(i => i.name).slice(0, 59), ...(c.multi ? [] : ['None'])] })).filter(x => x.options.length > (x.multi ? 0 : 1));
  // the burner with those dropdowns on its RFQ form
  function withPicks(b, rp) { const add = pickBoxes(b, rp), f = b.rfqForm || {}, has = new Set((f.extra || []).map(x => x.id)); return add.length ? { ...b, rfqForm: { ...f, extra: [...add.filter(x => !has.has(x.id)), ...(f.extra || [])] } } : b; }
  // a step-down transformer always needs a panel. The burner's panel box: an option table, or else a dropdown called Panel
  const panelTable = b => { const ex = ((b && b.rfqForm && b.rfqForm.extra) || []).filter(e => e.type === 'table' && e.table && e.table.rows.length); return ex.find(e => /panel/i.test(e.label)) || ex.find(e => e.table.rows.some(r => /^PCL/i.test(r.part))) || null; };
  const panelBox = b => panelTable(b) || ((b && b.rfqForm && b.rfqForm.extra) || []).find(e => e.type === 'dropdown' && /panel/i.test(e.label) && (e.options || []).some(o => o !== 'None')) || null;
  const panelDef = e => e.type === 'table' ? (e.table.rows.find(r => r.part === 'PCL01') || e.table.rows[0]).part : e.options.find(o => /\bPCL01\b/i.test(o)) || e.options.find(o => o !== 'None');
  // the burner with a panel box: its own, or the one the other burners use (the most common, same fuel first)
  function withPanel(b, all) {
    if (!b || panelBox(b)) return b; const n = new Map();
    for (const o of all || []) { const t = panelTable(o); if (!t) continue; const g = n.get(t.id) || { t, n: 0 }; g.n += o.fuel === b.fuel ? 1000 : 1; if (o.fuel === b.fuel) g.t = t; n.set(t.id, g); }
    const best = [...n.values()].sort((x, y) => y.n - x.n)[0], f = b.rfqForm || {}, t = best ? { ...best.t, sec: 'config' } : { id: 'q-xpanel', label: 'Panel', sec: 'config', type: 'dropdown', options: ['PCL01'] }; // no burner has a panel box: just the standard one
    return (f.extra || []).some(e => e.id === t.id) ? b : { ...b, rfqForm: { ...f, extra: [...(f.extra || []), t] } };
  }
  // and without it again, when the panel box was only borrowed (live = the burner as it is in the matrix)
  function dropPanel(b, live) { const t = panelBox(b); if (!t || !live || panelBox(live)) return b;
    const f = { ...b.rfqForm, extra: b.rfqForm.extra.filter(e => e.id !== t.id) }, o = { ...b, rfqForm: f }; if (!f.extra.length) delete f.extra; if (!Object.keys(f).length) delete o.rfqForm; return o; }
  // a burner's standard options (Admin → Burners → Standard Options): what a new RFQ starts with. One entry per RFQ box it can be set for:
  // { id (category, or 'xv' = external / gas valve), box, name, opts: [[value, choice]], cur: its own standard, base: the choice used without one }.
  // value: a part's id, 'none', or '=text' for a choice that isn't a part (one only this burner's RFQ form has)
  const OTHER_CHOICE = 'Other (see notes)';
  function stdBoxes(b, rp) {
    const f = b.rfqForm || {}, hide = new Set(f.hide || []), own = ((rp && rp.defs) || {})[(b.brand + '|' + b.name).toLowerCase()] || {}, out = [];
    const add = (id, box, name, opts, base) => { if (!hide.has(box) && opts.length) out.push({ id, box, name, opts, base: base || '', cur: opts.some(o => o[0] === own[id]) ? own[id] : '' }); };
    for (const c of (rp && rp.cats) || []) { if (c.multi || c.kind === 'pump' && b.fuel !== 'oil') continue; // (nothing is ticked beforehand in a box that takes several)
      const list = c.kind !== 'pick' && f.boxes && f.boxes[c.box] && f.boxes[c.box].options, none = c.kind === 'ctln' ? 'No control' : c.kind === 'pick' ? 'None' : '', on = c.items.filter(i => usedOn(i, b)); let opts;
      if (list) opts = list.filter(o => o !== OTHER_CHOICE).map(o => { const it = c.items.find(i => i.name === o); return [it ? it.id : o === none ? 'none' : '=' + o, o]; });
      else opts = on.length ? [...on.map(i => [i.id, i.name]), ...(none ? [['none', none]] : [])] : c.kind === 'ctln' ? ['With control', 'Without control'].map(o => ['=' + o, o]) : [];
      const d = (c.items.find(i => i.def && usedOn(i, b)) || {}).name || (c.none ? none : ''); add(c.id, c.box, c.name, opts, opts.some(o => o[1] === d) ? d : ''); }
    if (b.fuel === 'oil' || gasValve(b)) { const list = f.boxes && f.boxes['q-oval'] && f.boxes['q-oval'].options;
      add('xv', 'q-oval', gasValve(b) ? 'Gas Valve' : 'External Valve', list ? list.filter(o => o !== OTHER_CHOICE).map(o => ['=' + o, o]) : [['with', 'With ' + xvWord(b)], ['without', 'Without ' + xvWord(b)]]); }
    return out;
  }
  // what a new RFQ starts with: { box id: choice }
  const pickDefaults = (b, rp) => Object.fromEntries(stdBoxes(b, rp).map(x => [x.box, x.cur ? x.opts.find(o => o[0] === x.cur)[1] : x.base]).filter(x => x[1]));
  // cost -> trade price. margin = the share of the price that is profit: $100 at 35 % = 100 / 0.65 = $153.85. No margin set = no price
  const trade = (cost, margin) => typeof cost !== 'number' || typeof margin !== 'number' || !(margin >= 0 && margin < 100) ? null : Math.round(cost / (1 - margin / 100) * 100) / 100;
  // the voltage a control or a pump's solenoid works at (Pricing -> Cost Adders); '' = not set. Does it suit the RFQ's voltage?
  // xf = there's a step-down transformer, so the burner's parts get 120 VAC
  const PART_VOLTS = ['12 VDC', '24 VDC', '24 VAC', '120 VAC', '240 VAC', '120/240 VAC'], NOVOLT = 'N/A';
  function partVoltOK(volt, v, xf) {
    v = String(v || ''); if (!volt || volt === NOVOLT || !/^\d.* V(AC|DC)/.test(v)) return true;
    const dc = /^\d+ VDC/.exec(v); if (dc) return volt === dc[0]; if (/VDC/.test(volt)) return false; if (volt === '24 VAC') return true;
    if (xf || /^120/.test(v)) return /120/.test(volt); return /3(P|Φ)/.test(v) || /240/.test(volt); // three phase: parts run off one phase or a transformer, so either
  }
  // ---------- what a quote adds up to ----------
  // lines: { items: [{ kind, price }], pct, on, qpct }. pct = the tier's or special % off (on: 'adders' = off the cost adders only, when the burner has a
  // special price), then qpct = the quantity break off what's left. All per burner
  function quoteMath(l) {
    const r = n => Math.round(n * 100) / 100, sum = a => r(a.reduce((t, x) => t + x.price, 0)), subtotal = sum(l.items), base = l.on === 'adders' ? sum(l.items.filter(x => x.kind === 'adder')) : subtotal;
    const discount = l.pct ? Math.round(base * l.pct) / 100 : 0, after = r(subtotal - discount), qdiscount = l.qpct ? Math.round(after * l.qpct) / 100 : 0;
    return { subtotal, discount, qdiscount, total: r(after - qdiscount) };
  }
  // the discount lines of a quote, in words: [[label, amount off]]
  const quoteCuts = l => [...(l.pct && l.discount ? [[`${l.level || 'Discount'} pricing${l.on === 'adders' ? ' on options' : ''} (${l.pct}% off)`, l.discount]] : []), ...(l.qpct ? [[`Quantity price, ${l.qmin} or more (${l.qpct}% off)`, l.qdiscount]] : [])];
  // the quantity typed on an RFQ ("25", "25 pcs", "1,000"); 1 when there isn't one
  const qtyOf = t => { const m = /\d[\d,]*/.exec(String(t == null ? '' : t)), n = m ? parseInt(m[0].replace(/,/g, ''), 10) : 1; return n >= 1 && n <= 1e6 ? n : 1; };
  // quantity breaks (lib/sell.js): the one that applies to a burner at a quantity, { min, pct } or null
  function qtyBreak(q, k, n) { let hit = null; const own = (q && q.by && q.by[k]) || []; ((q && q.at) || []).forEach((min, i) => { const v = own[i] == null ? q.all[i] : own[i]; if (n >= min && v != null) hit = { min, pct: v }; });
    /* a blank one = the same as the quantity before it */ return hit && hit.pct ? hit : null; }
  // the special price that applies: for this very configuration, else for the burner, else for every burner
  const pickSpecial = (l, k, cfg) => (l || []).find(x => x.k === k && x.cfg && x.cfg === cfg) || (l || []).find(x => x.k === k && !x.cfg) || (l || []).find(x => !x.k) || null;
  const keyOf = b => (b.brand + '|' + b.name).toLowerCase();
  // an oil burner firing above this many GPH needs an external valve, unless the rule is turned off for it (valveRule: false)
  const VALVE_GPH = 3, NEEDS_WITH = /^with(?!out)/i;
  // the firing rate typed on an oil RFQ, in GPH ("3.5 GPH", "490 MBH", a bare number is GPH); null when there isn't one
  function rateGPH(t) { t = String(t == null ? '' : t).replace(/,/g, '').trim(); const m = /(\d*\.?\d+)\s*(GPH|MBH|BTU\/?h(?:r)?|kW|Boiler\s*HP|BHP)/i.exec(t) || /(\d*\.?\d+)/.exec(t); if (!m) return null; const v = parseFloat(m[1]), u = (m[2] || 'gph').toLowerCase().replace(/\s/g, '');
    return u === 'gph' ? v : (u === 'mbh' ? v : u === 'kw' ? v * 3.41214 : u.startsWith('btu') ? v / 1000 : v * 33.4754) / 140; }
  const valveNeeded = (b, rate) => !!b && b.fuel === 'oil' && b.valveRule !== false && !((b.rfqForm || {}).hide || []).includes('q-oval') && rateGPH(rate) > VALVE_GPH + 1e-6;
  const S = { multiVals, VALVE_GPH, rateGPH, valveNeeded, quoteMath, quoteCuts, qtyOf, qtyBreak, pickSpecial, keyOf, PART_VOLTS, NOVOLT, partVoltOK, VOLD3, V208, VOLD, V240, V220, splitVolt, splitRFQ, CAT_BOXES, dropLists, trade, panelTable, panelBox, panelDef, withPanel, dropPanel, pickBoxes, withPicks, stdBoxes, pickDefaults, PN_MODELS, pnModel, cleanModel, pnSet, gasValve, xvWord, PN_MODE, cfgModes, partNo, describe, autoName, optAdders, usedOn, POWER, MODES, APPS, APPROVALS, UL_CLASSES, HZ50, DIMS_TEXT, REQUIRED, OPTIONAL, RFQ_BOXES, RFQ_SECS, RFQ_TYPES, check, checkAll };
  if (typeof module !== 'undefined' && module.exports) module.exports = S; else root.BurnerSchema = S;
})(this);
