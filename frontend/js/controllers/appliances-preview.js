"use strict";

const categories = {
  Fans: ["Regular ceiling fan", "Inverter ceiling fan"],
  Lights: ["10 W bulb", "15 W bulb", "20 W bulb", "30 W bulb", "Other wattage"],
  Fridge: ["Refrigerator"],
  AC: ["Inverter AC", "Regular AC", "AC type unknown"]
};
const storageKey = "solar-advisor.appliances-preview.v1";
const byId = id => document.getElementById(id);
const format = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 1 });
// Planning bands from the December 2026 cooling findings: sustained summer use,
// in average electrical kW. These are estimates by type and size, not model ratings.
const acPower = {
  "Inverter AC": { "1 ton": [0.45, 1], "1.5 ton": [0.7, 1.4], "2 ton": [0.95, 2.15] },
  "Regular AC": { "1 ton": [0.6, 1.2], "1.5 ton": [1.1, 1.9], "2 ton": [1.4, 2.4] }
};
const fridgeUse = {
  "Small (up to 250 L)": [0.55, 1.2],
  "Medium (251–400 L)": [0.95, 2.5],
  "Large (over 400 L)": [1.45, 3.2],
  "Unsure": [1, 1.8]
};
const emptyGroup = type => ({ type, qty: 0, hours: "", watts: "", year: "", measured: "", days: 30, speed: "Unsure", tons: "Unsure" });
let saved = {};
let active = "";
let groups = [];
try {
  saved = JSON.parse(localStorage.getItem(storageKey)) || {};
} catch {
  byId("status").textContent = "Saved preview data could not be loaded.";
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, action, label) {
  const node = element("button", text);
  node.type = "button";
  node.onclick = action;
  if (label) node.setAttribute("aria-label", label);
  return node;
}
function count(category) {
  return (saved[category] || []).reduce((sum, group) => sum + group.qty, 0);
}
function estimate(category, group) {
  const { qty, hours, watts, type } = group;
  if (category === "Fridge") {
    if (group.year > 0) return [qty * group.year / 365, qty * group.year / 365];
    return (fridgeUse[group.fridgeSize] || fridgeUse.Unsure).map(units => qty * units);
  }
  if (!(hours > 0)) return null;
  if (category === "AC") {
    if (group.measured > 0) return [qty * group.measured, qty * group.measured];
    const band = acPower[type]?.[group.tons];
    return band ? band.map(power => qty * hours * power) : null;
  }
  let range;
  if (category === "Lights") {
    const power = type === "Other wattage" ? Number(watts) : parseInt(type, 10);
    if (!(power > 0)) return null;
    range = [power, power];
  } else if (watts > 0) {
    range = [watts, watts];
  } else {
    const speeds = type === "Inverter ceiling fan"
      ? { Low: [7, 19], Medium: [25, 35], High: [30, 50], Unsure: [7, 50] }
      : { Low: [20, 55], Medium: [35, 65], High: [70, 90], Unsure: [20, 90] };
    range = speeds[group.speed];
  }
  return range.map(power => power * hours * qty / 1000);
}
function monthly(entries) {
  let low = 0, high = 0, pending = 0, included = 0;
  for (const [category, items] of entries) {
    for (const group of items.filter(item => item.qty > 0)) {
      const result = estimate(category, group);
      if (!result) { pending++; continue; }
      included++;
      const days = category === "AC" ? Number(group.days ?? 30) : 30;
      low += result[0] * days;
      high += result[1] * days;
    }
  }
  const first = format.format(low), last = format.format(high);
  return { units: first === last ? first : first + "–" + last, pending, included };
}
function renderSummary() {
  const choices = byId("choices"), list = byId("saved");
  choices.replaceChildren(); list.replaceChildren();
  for (const category of Object.keys(categories)) {
    const qty = count(category);
    const choice = button(category, () => openEditor(category));
    choice.setAttribute("aria-pressed", String(active === category));
    choice.append(element("small", qty ? qty + " saved" : "Add to your home"));
    choices.append(choice);
    if (qty) {
      const row = element("div", undefined, "savedRow");
      const description = element("div", category + " · " + qty);
      for (const [index,g] of saved[category].entries()) {
        const schedule = g.type === "Refrigerator" ? (g.year ? g.year + " units/year each" : "estimated daily use")
          : (g.hours ? g.hours + " h each per day" : "hours needed");
        const size = category === "AC" ? g.tons : g.fridgeSize;
        const parts = [g.qty + " × " + g.type];
        if (size && size !== "Unsure") parts.push(size);
        parts.push(schedule);
        if (category === "AC") parts.push((g.days ?? 30) + " days/month");
        const line = element("div", undefined, "savedRow");
        const actions = element("div", undefined, "actions");
        actions.append(button("Edit", () => openSavedGroup(category,index)), button("Remove", () => removeSavedGroup(category,index)));
        line.append(element("small", parts.join(" · ")), actions);
        description.append(line);
      }
      row.append(description);
      list.append(row);
    }
  }
  const result = monthly(Object.entries(saved));
  byId("total").textContent = result.included ? result.units + " units" : "Awaiting usage";
  byId("basis").textContent = "For a 30-day month with this routine." +
    (result.pending ? " Excludes " + result.pending + " incomplete group(s). Open Edit for details." : "");
  if (!list.children.length) list.textContent = "Choose an appliance to get started.";
}
function openSavedGroup(category,index) {
  if (active && dirty() && !confirm("Discard your unsaved changes and open the saved appliance?")) return;
  active = "";
  openEditor(category);
  const input = byId("groups").children[index]?.querySelector("input");
  input?.focus();
}
function removeSavedGroup(category,index) {
  if (!confirm("Remove this saved appliance group?")) return;
  if (active === category && dirty() && !confirm("Discard your unsaved edits to this category?")) return;
  const next = {...saved, [category]: saved[category].filter((_,i) => i !== index)};
  try { localStorage.setItem(storageKey,JSON.stringify(next)); }
  catch { byId("status").textContent = "Could not save the change."; return; }
  saved = next;
  if (active === category) closeEditor(); else renderSummary();
  byId("status").textContent = "Saved appliance group removed.";
}
function dirty() {
  return JSON.stringify(groups.filter(g => g.qty > 0)) !== JSON.stringify(saved[active] || []);
}
function openEditor(category) {
  if (active && active !== category && dirty() && !confirm("Discard your unsaved appliance changes?")) return;
  if (active !== category) {
    groups = structuredClone(saved[category] || []);
    if (!groups.length) groups = categories[category].map(emptyGroup);
  }
  active = category;
  byId("editTitle").textContent = category;
  byId("editor").hidden = false;
  renderSummary(); renderGroups();
  byId("editTitle").focus();
}
function updateDraft() {
  const result = monthly([[active, groups]]);
  const parts = [];
  if (result.included) parts.push("Estimated for 30 days: " + result.units + " units.");
  if (result.pending) parts.push("Awaiting an estimate for " + result.pending + (result.pending === 1 ? " group." : " groups."));
  byId("draftEstimate").textContent = parts.join(" ");
}
function field(container, group, key, title, options, max) {
  const label = element("label", title);
  const control = element(options ? "select" : "input");
  if (options) {
    for (const value of options) control.append(new Option(value, value));
  } else {
    control.type = "number"; control.min = key === "days" ? "0" : "0.01"; control.max = String(max); control.step = key === "days" ? "1" : "any";
    if (key === "days") control.required = true;
  }
  control.value = group[key] ?? (options ? options[0] : "");
  control.dataset.field = key;
  control.oninput = () => {
    group[key] = control.value;
    updateDraft();
    const box = container.closest(".group");
    if (active === "AC") {
      if ((key === "hours" || key === "tons") && group.measured) {
        group.measured = "";
        box.querySelector('[data-field="measured"]').value = "";
        byId("status").textContent = "The AC routine changed. Enter a fresh meter reading if you have one.";
      }
      describeAC(box, group);
    }
    if (active === "Fridge") describeFridge(box, group);
  };
  label.append(control); container.append(label);
}
function describeAC(box, group) {
  const note = box.querySelector(".estimateNote");
  if (!note) return;
  if (!(group.hours > 0)) {
    note.textContent = "Enter the hours you normally use this AC on a cooling day.";
  } else if (group.measured > 0) {
    note.textContent = "Using your measured units per AC for this daily routine.";
  } else if (estimate("AC", group)) {
    note.textContent = "Summer estimate based on AC type, size and hours. Short runs, outdoor heat and the temperature setting can change actual use.";
  } else {
    note.textContent = "You can save this AC. To include its units, choose a supported type and size or enter a reading from this AC’s meter.";
  }
}
function describeFridge(box, group) {
  const note = box.querySelector(".estimateNote");
  if (!note) return;
  const range = fridgeUse[group.fridgeSize] || fridgeUse.Unsure;
  note.textContent = group.year > 0 ? "Estimate uses the yearly units on your fridge label."
    : "Planning estimate: " + range.join("–") + " units per fridge per day. An energy label can refine this.";
}
function renderGroups() {
  const area = byId("groups"); area.replaceChildren();
  const schedules = active === "Lights" || active === "Fans";
  const available = schedules ? categories[active] : categories[active].filter(type => !groups.some(g => g.type === type));
  const picker = byId("addRowType");
  picker.replaceChildren(new Option("Choose a type…", ""));
  for (const type of available) picker.add(new Option(type, type));
  byId("addRow").hidden = !available.length;
  byId("addRowLabel").textContent = schedules ? "Add " + (active === "Lights" ? "bulbs" : "fans") + " on another schedule" : "Add an appliance type";
  for (const group of groups) {
    const box = element("div", undefined, "group"), row = element("div", undefined, "row");
    const stepper = element("div", undefined, "count"), qty = element("input");
    const index = groups.indexOf(group);
    function focusQuantity() {
      const target = area.children[index] || area.lastElementChild;
      (target?.querySelector(".count input") || picker).focus();
    }
    function removeGroup() {
      groups.splice(index, 1);
      renderGroups();
      focusQuantity();
    }
    const change = value => {
      if (!Number.isInteger(value) || value < 0 || value > 999) { qty.value = group.qty; return; }
      if (value === 0) { removeGroup(); return; }
      group.qty = value;
      renderGroups();
      focusQuantity();
    };
    qty.type = "number"; qty.min = 0; qty.max = 999; qty.value = group.qty;
    qty.setAttribute("aria-label", group.type + " quantity");
    qty.onchange = () => change(Number(qty.value));
    const steps = [-1, 1].map(delta => {
      const step = button(delta < 0 ? "−" : "+", () => change(group.qty + delta),
        (delta < 0 ? "Remove one " : "Add one ") + group.type);
      step.disabled = delta < 0 ? !group.qty : group.qty >= 999;
      return step;
    });
    stepper.append(steps[0], qty, steps[1]);
    const matching = groups.filter(g => g.type === group.type && g.qty > 0);
    const title = matching.length > 1 && group.qty > 0 ? group.type + " · Group " + (matching.indexOf(group) + 1) : group.type;
    const heading = element("div", undefined, "groupHeading");
    heading.append(element("strong", title));
    const action = group.qty ? "Remove group" : "Close";
    const remove = button(action, removeGroup, action + ": " + title);
    remove.className = "removeGroup";
    heading.append(remove);
    row.append(heading, stepper); box.append(row); area.append(box);
    if (!group.qty) continue;
    const fields = element("div", undefined, "fields");
    box.append(fields);
    if (active !== "Fridge") field(fields, group, "hours", active === "AC" ? "Hours on a cooling day" : "Hours per appliance each day", null, 24);
    function optional(title) {
      const details = element("details");
      const inputs = element("div", undefined, "fields");
      details.append(element("summary", title), inputs);
      box.append(details);
      return inputs;
    }
    if (active === "Fans") {
      field(fields, group, "speed", "Usual speed", ["Unsure", "Low", "Medium", "High"]);
      field(optional("Use my fan’s wattage"), group, "watts", "Known watts at this speed", null, 500);
    }
    if (group.type === "Other wattage") field(fields, group, "watts", "Watts per bulb", null, 1000);
    if (active === "Fridge") {
      field(fields, group, "fridgeSize", "How big is your fridge?", ["Unsure", ...Object.keys(fridgeUse).filter(size => size !== "Unsure")]);
      const inputs = optional("I have the fridge label");
      field(inputs, group, "year", "Yearly electricity use (kWh/year)", null, 10000);
      field(inputs, group, "watts", "Running power (W), if printed", null, 5000);
      inputs.after(element("p", "If the energy sticker says 365 kWh/year, enter 365. That averages 1 unit a day. Watts describe power while the fridge runs. The compressor switches on and off, so daily units come from the energy label or the size estimate.", "help"));
      box.append(element("p", "", "help estimateNote")); describeFridge(box, group);
    }
    if (active === "AC") {
      field(fields, group, "tons", "AC size", ["Unsure", "0.75 ton", "1 ton", "1.5 ton", "2 ton", "Other"]);
      group.days ??= 30;
      field(fields, group, "days", "Cooling days in this 30-day month", null, 30);
      const inputs = optional("I know how many units my AC used");
      field(inputs, group, "measured", "Units used by one AC over those hours (kWh)", null, 500);
      inputs.after(element("p", "If your AC app or a separate meter shows 5 units for one AC during those hours, enter 5. Otherwise skip this.", "help"));
      box.append(element("p", "", "help estimateNote")); describeAC(box, group);
    }
    if (active === "AC" || active === "Fridge") {
      const name = active === "AC" ? group.type : "fridge";
      box.append(button("Add another " + name + " with a different size", () => {
        const index = groups.indexOf(group) + 1;
        groups.splice(index, 0, { ...emptyGroup(group.type), qty: 1 });
        renderGroups();
        area.children[index].querySelector(active === "AC" ? '[data-field="tons"]' : '[data-field="fridgeSize"]').focus();
      }));
      if (group.qty > 1) {
        box.append(button("One already counted has a different size", () => {
          group.qty--;
          const index = groups.indexOf(group) + 1;
          groups.splice(index, 0, { ...emptyGroup(group.type), qty: 1, days: group.days, hours: group.hours });
          renderGroups();
          area.children[index].querySelector(active === "AC" ? '[data-field="tons"]' : '[data-field="fridgeSize"]').focus();
        }));
      }
    }
    if (active === "Lights" && group.qty > 1) {
      const inputs = optional("Move bulbs already counted to different hours");
      const label = element("label", "Bulbs on the other schedule");
      const amount = element("input");
      amount.type = "number"; amount.min = 1; amount.max = group.qty - 1; amount.step = 1;
      amount.value = Math.floor(group.qty / 2);
      label.append(amount);
      inputs.append(label, button("Split this group", () => {
        const moved = amount.valueAsNumber;
        if (!Number.isInteger(moved) || moved < 1 || moved >= group.qty) {
          amount.value = Math.floor(group.qty / 2); amount.focus(); return;
        }
        const index = groups.indexOf(group) + 1;
        group.qty -= moved;
        groups.splice(index, 0, { ...group, qty: moved, hours: "" });
        renderGroups();
        area.children[index].querySelector('[data-field="hours"]').focus();
      }));
    }
    if (active === "Fans" && group.qty > 1) {
      box.append(button("One fan runs different hours", () => {
        group.qty--;
        groups.splice(groups.indexOf(group) + 1, 0, { ...group, qty: 1, hours: "" });
        renderGroups();
      }));
    }
  }
  updateDraft();
}
function closeEditor() {
  const category = active;
  active = ""; groups = []; byId("editor").hidden = true; renderSummary();
  byId("choices").children[Object.keys(categories).indexOf(category)].focus();
}
byId("cancel").onclick = closeEditor;
byId("addRowType").onchange = event => {
  const type = event.currentTarget.value;
  if (!type) return;
  let group = groups.find(g => g.type === type && !g.qty);
  if (!group) {
    group = emptyGroup(type);
    groups.push(group);
  }
  group.qty = 1;
  renderGroups();
  const qty = byId("groups").children[groups.indexOf(group)].querySelector(".count input");
  qty.focus(); qty.select();
};
byId("editor").onsubmit = event => {
  event.preventDefault();
  const next = { ...saved, [active]: groups.filter(g => g.qty > 0) };
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    byId("status").textContent = "This browser could not save the changes. Your edits are still here."; return;
  }
  saved = next;
  byId("status").textContent = active + " saved.";
  closeEditor();
};
renderSummary();
