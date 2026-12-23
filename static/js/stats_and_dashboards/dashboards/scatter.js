// NHL dashboards: an X vs. Y plot of any two stats, one team logo per player / goalie / line / team
// The filters work like the stats pages: they build a query for the same /api/... endpoints. The X and Y stats can come from
// different stat types (individual, on-ice, WAR), so the page fetches each type it needs and joins the rows on their id.
(function () {
  const config = JSON.parse(document.getElementById("dash-config").textContent);
  const form = document.getElementById("dash-filters");
  const plotEl = document.getElementById("dash-plot");
  const statusEl = document.getElementById("dash-status");
  const xSelect = document.getElementById("dash-x"); // the stat menus sit on the plot's axes
  const ySelect = document.getElementById("dash-y");
  const KIND = plotEl.dataset.kind;
  const NOUN = plotEl.dataset.noun;
  const APIS = JSON.parse(plotEl.dataset.apis);
  const STAT_TYPES = Object.keys(APIS);
  const selectFields = ["season", "season_end", "team_scope", "position", "situation", "rate"].filter(name => form.elements[name]);
  const checkFields = ["aggregate_seasons", "aggregate_teams"].filter(name => form.elements[name]);
  // The lines page's table options: 5v5 forward lines (F), 5v5 defense pairs (D), 5v4 PP units and 4v5 PK units (the same choices as the Lines table)
  const lineType = form.elements.line_type;
  const minBy = form.elements.min_by;
  const minValue = form.elements.min_value;
  const seasonStart = form.elements.season;
  const seasonEnd = form.elements.season_end;
  const teamScope = form.elements.team_scope;
  const searchInput = form.elements.q;
  const LINE_SITUATIONS = { F: "5v5", D: "5v5", PP: "5v4", PK: "4v5" };
  const TYPE_LABELS = config.stat_type_labels;

  let payloads = {};     // stat type -> { columns, rows (by key), rate }
  let baseRows = new Map(); // the individual rows as totals, for the games played and time on ice in the hover
  let options = [];      // every plottable stat: { value: "individual:goals", field, type, column }
  let points = [];       // the plotted rows: { key, name, team, x, y }
  let pending = null;
  // Changed settings wait for the Submit Settings button before the plot reloads
  const settingsSubmit = StatsSubmit.attach(form, document.getElementById("dash-submit-button"), () => { commit(); load(); });
  let hovered = null;
  // The Data Settings the plot is drawn with: they are read from the panel when the page opens and on Submit Settings, so changes wait.
  // The teams, Aggregate Teams and the line type sit outside that panel and are read straight from the page.
  const panelSelects = selectFields.filter(name => name !== "team_scope");
  let applied = {};
  const commit = () => {
    applied = { minBy: minBy.value, min: Math.max(Number(minValue.value) || 1, 1), labels: StatsLabels.choice(form) };
    panelSelects.forEach(name => { applied[name] = form.elements[name].value; });
    if (form.elements.aggregate_seasons) applied.aggregate_seasons = form.elements.aggregate_seasons.checked;
  };
  const selected = name => (name in applied ? applied[name] : form.elements[name].value);
  const isOn = name => (name in applied ? applied[name] : form.elements[name].checked);

  // Filters: team scope, starting values from the URL
  const teamPicker = StatsTeamPicker.create({
    mount: document.getElementById("dash-reset-button"),
    panelContainer: document.getElementById("dash-panels"),
    input: teamScope,
    config,
    aggregate: document.getElementById("dash-aggregate-teams"),
    showDisplay: false,
  });
  const updateTeamRange = () => teamPicker.setRange(Object.keys(config.scopes).filter(s => s >= seasonStart.value && s <= seasonEnd.value));

  const params = new URLSearchParams(window.location.search);
  selectFields.forEach(name => { if (params.has(name) && name !== "team_scope") form.elements[name].value = params.get(name); });
  if (params.has("min") && (minBy instanceof RadioNodeList || params.get("min_by") !== "gp")) minValue.value = params.get("min");
  if (["gp", "toi"].includes(params.get("min_by")) && minBy instanceof RadioNodeList) minBy.value = params.get("min_by");
  checkFields.forEach(name => { if (params.has(name)) form.elements[name].checked = params.get(name) !== "0"; });
  if (params.has("line_type") && lineType && LINE_SITUATIONS[params.get("line_type")]) lineType.value = params.get("line_type");
  if (!params.has("season")) seasonStart.value = seasonEnd.value = seasonStart.options[0].value; // newest season
  else if (!params.has("season_end")) seasonEnd.value = seasonStart.value;
  if (seasonEnd.value < seasonStart.value) seasonEnd.value = seasonStart.value;
  SeasonRange.fit(seasonStart, seasonEnd);
  updateTeamRange();
  teamPicker.setScope(params.get("team_scope") || "all");
  if (params.has("q")) searchInput.value = params.get("q");
  StatsLabels.restore(form, params);
  // The highlight box suggests the names on the plot (the players on the lines, for lines)
  StatsSuggest.attach(searchInput, () => KIND === "lines" ? points.flatMap(p => p.name.split(" - ")) : points.map(p => p.name));
  let wantedX = params.get("x") || plotEl.dataset.defaultX;
  let wantedY = params.get("y") || plotEl.dataset.defaultY;

  // Data Settings (seasons, situation, position, rate, aggregate seasons, minimum) opens under the buttons; it always starts closed
  const moreToggle = document.getElementById("dash-more-toggle");
  const setMore = open => {
    form.classList.toggle("is-more-open", open);
    moreToggle.setAttribute("aria-expanded", String(open));
  };
  moreToggle.addEventListener("click", () => setMore(!form.classList.contains("is-more-open")));

  // For Save Image: the minimum games or ice time the plot was drawn with, for its subtitle (teams have none)
  window.StatsScatterMinimum = () => {
    if (KIND === "teams") return "";
    const unit = applied.minBy === "gp" ? (applied.min === 1 ? "Game" : "Games") : (applied.min === 1 ? "Minute" : "Minutes");
    return `Minimum ${applied.min.toLocaleString()} ${unit}`;
  };

  // Reset Settings: forget the saved team display and reload with no filters in the address
  document.getElementById("dash-reset-button").addEventListener("click", () => {
    try { window.localStorage.removeItem("statsTeamDisplay"); } catch (error) { /* blocked storage */ }
    window.location.href = window.location.pathname;
  });

  const toggle = document.getElementById("dash-filters-toggle");
  toggle.addEventListener("click", () => {
    const open = form.classList.toggle("is-open");
    toggle.setAttribute("aria-expanded", String(open));
  });


  function currentQuery(statType, rate) {
    const query = new URLSearchParams();
    selectFields.forEach(name => query.set(name, selected(name)));
    if (rate) query.set("rate", rate);
    query.set("stat_type", statType);
    query.set("min_gp", applied.minBy === "gp" ? applied.min : 1);
    query.set("min_toi", applied.minBy === "toi" ? applied.min : 1);
    checkFields.forEach(name => query.set(name, isOn(name) ? "1" : "0"));
    if (lineType) {
      query.set("line_type", lineType.value);
      if (form.elements.situation) query.set("situation", LINE_SITUATIONS[lineType.value] || "5v5");
    }
    return query;
  }

  // Formatting
  const { formatNumber, formatTime } = StatsFormat;

  // The stat's full name, with the rate after it when one is chosen ("Total WAR (Per Game)"). Counts follow the rate, and so does
  // time on ice (it becomes time on ice per game for every rate but totals); games played and percentages never change.
  function statLabel(option) {
    const column = option.column;
    const name = column.name || column.title;
    const rateSelect = form.elements.rate;
    const follows = (column.kind === "count" && column.field !== "gp" && column.field !== "gs") || column.kind === "time";
    if (!rateSelect || (applied.rate || "total") === "total" || !follows || option.type === "record") return name;   // a record is always totals
    return `${name} (${column.kind === "time" ? "Per Game" : [...rateSelect.options].find(o => o.value === applied.rate).textContent})`;
  }

  // Fetch every stat type needed, then the stat choices
  // Rows are matched across the stat types on who they are, their team and their season (when seasons or teams are not combined)
  const rowKey = row => [row.player_id !== undefined ? row.player_id : row.player_ids ? row.player_ids.join("-") : "", row.team, row.season || ""].join("|");
  const rowName = row => row.player || row.line || config.team_names[row.team] || row.team;

  async function fetchType(statType, signal, rate) {
    const response = await fetch(`${APIS[statType]}?${currentQuery(statType, rate)}`, { signal });
    const text = await response.text();
    let payload;
    try { payload = JSON.parse(text); } catch (error) { throw new Error(`The server sent an unexpected response (status ${response.status})`); }
    if (!response.ok) throw new Error(payload.error || "Request failed");
    const rows = new Map();
    payload.rows.forEach(row => rows.set(rowKey(row), row));
    return { columns: payload.columns, rows, rate: payload.meta.rate };
  }

  function buildOptions() {
    const seen = new Set();
    options = [];
    STAT_TYPES.forEach(type => {
      const payload = payloads[type];
      if (!payload) return;
      payload.columns.forEach(column => {
        if (column.kind === "text") return;
        // Games played and time on ice are the same stat in every type, so only the first type lists them
        if ((column.field === "gp" || column.field === "toi") && seen.has(column.field)) return;
        seen.add(column.field);
        options.push({ value: `${type}:${column.field}`, field: column.field, type, column });
      });
    });
    const fill = (select, wanted) => {
      select.innerHTML = STAT_TYPES.map(type => {
        const group = options.filter(o => o.type === type);
        if (!group.length) return "";
        const items = group.map(o => `<option value="${o.value}">${statLabel(o)}</option>`).join("");
        return STAT_TYPES.length > 1 ? `<optgroup label="${TYPE_LABELS[type]}">${items}</optgroup>` : items;
      }).join("");
      select.value = options.some(o => o.value === wanted) ? wanted : options[0].value;
    };
    fill(xSelect, wantedX);
    fill(ySelect, wantedY);
  }

  const optionFor = value => options.find(o => o.value === value);

  // The team whose logo marks a row: the most recent when a player's teams are combined ("COL/DAL")
  const teamOf = row => (row.team || "").split("/").pop();

  function buildPoints() {
    const xo = optionFor(xSelect.value);
    const yo = optionFor(ySelect.value);
    points = [];
    if (!xo || !yo) return;
    const xRows = payloads[xo.type].rows;
    const yRows = payloads[yo.type].rows;
    xRows.forEach((xRow, key) => {
      const yRow = yRows.get(key);
      if (!yRow) return;
      const x = xRow[xo.field];
      const y = yRow[yo.field];
      if (x === null || x === undefined || y === null || y === undefined) return;
      // Games and total time on ice come from the individual stats as totals (a rate would turn time on ice into per game)
      const base = baseRows.get(key) || xRow;
      const toi = base.toi === undefined ? null : base.toi;
      const first = xRow.first_season || xRow.season;
      const last = xRow.last_season || xRow.season;
      const ids = KIND === "lines" ? xRow.player_ids || [] : [xRow.player_id];
      points.push({ key, ids, name: rowName(xRow), team: teamOf(xRow), teams: xRow.team, x, y, gp: base.gp, toi,
                    seasons: first ? (first === last ? first : `${first} to ${last}`) : null });
    });
  }

  let numbers = {};   // jersey numbers by player id, for the labels

  // Drawing: an SVG for the axes and one positioned logo per point
  const MARGIN = { left: 80, right: 28, top: 20, bottom: 66 };
  const TITLE_DISTANCE = 24;   // from the axis numbers to the middle of the axis title
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "dash-axes-svg");
  const layer = document.createElement("div");
  layer.className = "dash-points";
  const tip = document.createElement("div");
  tip.className = "dash-tip";
  tip.hidden = true;
  const empty = document.createElement("p");
  empty.className = "dash-empty";
  empty.hidden = true;
  plotEl.prepend(svg, layer);
  plotEl.append(tip, empty);

  const niceStep = (range, target) => {
    const raw = range / target;
    const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
    const fraction = raw / magnitude;
    return (fraction >= 5 ? 10 : fraction >= 2 ? 5 : fraction >= 1.5 ? 2 : 1) * magnitude;
  };

  function domainOf(values) {
    let low = Math.min(...values);
    let high = Math.max(...values);
    if (low === high) { low -= 1; high += 1; }
    const pad = (high - low) * 0.05;
    low -= pad; high += pad;
    const step = niceStep(high - low, 8);
    const ticks = [];
    for (let t = Math.ceil(low / step) * step; t <= high + 1e-9; t += step) ticks.push(Math.round(t / step) * step || 0); // || 0 turns a -0 into 0
    return { low, high, ticks, step };
  }

  const logoSize = count => count <= 60 ? 40 : count <= 250 ? 32 : count <= 800 ? 24 : count <= 1800 ? 19 : 15;
  const isDark = () => document.documentElement.classList.contains("dark-mode");
  const logoUrl = team => `/static/assets/team_logos/${team}_${isDark() ? "dark" : "light"}.svg`;
  let geometry = null;

  let loadedOnce = false; // the first load has finished (until then an empty plot just means the data is still coming)
  // Draws into the plot on the page, or into Save Image's hidden copy of it at the size that asks for
  function draw(view) {
    const live = !view;
    const { root, svg: axes, layer: marks, x: xMenu, y: yMenu, width, height } = view || { root: plotEl, svg, layer, x: xSelect, y: ySelect,
      width: plotEl.clientWidth, height: Math.max(420, Math.min(720, Math.round(window.innerHeight * 0.72))) };
    root.style.height = `${height}px`;
    const margin = live ? MARGIN : SAVED_MARGIN;
    axes.setAttribute("width", width);
    axes.setAttribute("height", height);
    axes.innerHTML = "";
    marks.innerHTML = "";
    if (live) { hideTip(); empty.hidden = true; }
    if (!points.length) return;

    const xo = optionFor(xSelect.value);
    const yo = optionFor(ySelect.value);
    const xd = domainOf(points.map(p => p.x));
    const yd = domainOf(points.map(p => p.y));
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const sx = v => margin.left + ((v - xd.low) / (xd.high - xd.low)) * plotWidth;
    const sy = v => margin.top + (1 - (v - yd.low) / (yd.high - yd.low)) * plotHeight;
    if (live) geometry = { sx, sy };

    const make = (name, attrs, text) => {
      const el = document.createElementNS(SVG_NS, name);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      if (text !== undefined) el.textContent = text;
      axes.appendChild(el);
      return el;
    };
    const tickText = (option, value) => {
      const column = option.column;
      if (column.kind === "time") return Math.round(value).toLocaleString();
      return value.toLocaleString(undefined, { maximumFractionDigits: 3 });
    };

    xd.ticks.forEach(t => {
      make("line", { class: "dash-grid", x1: sx(t), x2: sx(t), y1: margin.top, y2: margin.top + plotHeight });
      make("text", { class: "dash-tick", x: sx(t), y: margin.top + plotHeight + 18, "text-anchor": "middle" }, tickText(xo, t));
    });
    yd.ticks.forEach(t => {
      make("line", { class: "dash-grid", x1: margin.left, x2: margin.left + plotWidth, y1: sy(t), y2: sy(t) });
      make("text", { class: "dash-tick", x: margin.left - 8, y: sy(t) + 4, "text-anchor": "end" }, tickText(yo, t));
    });
    make("rect", { class: "dash-frame", x: margin.left, y: margin.top, width: plotWidth, height: plotHeight });
    // The stat menus take the place of the axis titles: one centered under the plot, one rotated along its left side
    // Each title's middle is the same distance from its own axis numbers (the numbers beside the Y axis vary in width)
    const numberWidth = Math.max(0, ...[...axes.querySelectorAll('.dash-tick[text-anchor="end"]')].map(t => t.getComputedTextLength()));
    xMenu.style.left = `${margin.left + plotWidth / 2}px`;
    xMenu.style.width = `${Math.min(plotWidth, 320)}px`;
    xMenu.style.top = `${margin.top + plotHeight + 21 + TITLE_DISTANCE - xMenu.offsetHeight / 2}px`;   // the numbers end 21 under the axis
    yMenu.style.left = `${Math.max(16, margin.left - 8 - numberWidth - TITLE_DISTANCE)}px`;
    yMenu.style.top = `${margin.top + plotHeight / 2}px`;
    yMenu.style.width = `${Math.min(plotHeight, 320)}px`;

    const size = logoSize(points.length);
    marks.style.setProperty("--dash-logo", `${size}px`);
    const frag = document.createDocumentFragment();
    points.forEach((p, index) => {
      const img = document.createElement("img");
      img.className = "dash-point";
      img.src = logoUrl(p.team);
      img.alt = p.name;
      img.dataset.index = index;
      img.dataset.team = p.team;
      img.decoding = "async";
      img.style.transform = `translate(${sx(p.x) - size / 2}px, ${sy(p.y) - size / 2}px)`;
      // A team with no logo file shows its abbreviation instead
      img.onerror = () => {
        const label = document.createElement("span");
        label.className = "dash-point dash-point-text";
        label.textContent = p.team;
        label.dataset.index = index;
        label.style.transform = img.style.transform;
        img.replaceWith(label);
      };
      frag.appendChild(img);
      const text = KIND === "teams" ? "" : StatsLabels.text(applied.labels, KIND === "lines" ? p.name.split(" - ") : [p.name], p.ids, numbers);
      if (text) {
        const label = document.createElement("span");
        label.className = "dash-label";
        label.textContent = text;
        label.dataset.index = index;
        // Across the lower half of the logo, so the team can still be told from the top half
        label.style.transform = `translate(${sx(p.x)}px, ${sy(p.y) + size * 0.32}px) translate(-50%, -50%)`;
        frag.appendChild(label);
      }
    });
    marks.appendChild(frag);
    applyHighlight(marks);
  }

  // For Save Image: the same chart on its copy, with the plot itself square and the same size on every screen
  const SAVED_SIDE = 800;
  const SAVED_MARGIN = { left: 104, right: 28, top: 20, bottom: 72 };   // more room, for the picture's bigger axis numbers
  window.StatsScatterSquare = copy => {
    const width = SAVED_SIDE + SAVED_MARGIN.left + SAVED_MARGIN.right;
    copy.style.width = `${width}px`;
    draw({ root: copy, svg: copy.querySelector(".dash-axes-svg"), layer: copy.querySelector(".dash-points"),
      x: copy.querySelector(".dash-axis-select--x"), y: copy.querySelector(".dash-axis-select--y"), width, height: SAVED_SIDE + SAVED_MARGIN.top + SAVED_MARGIN.bottom });
  };

  // Name search: highlights the matching logos and fades the rest (ignoring case and accents)

  function applyHighlight(marks = layer) {
    const needle = normalize(searchInput.value.trim());
    marks.classList.toggle("has-search", Boolean(needle));
    marks.querySelectorAll(".dash-point, .dash-label").forEach(el => {
      const hit = Boolean(needle) && normalize(points[Number(el.dataset.index)].name).includes(needle);
      el.classList.toggle("is-match", hit);
    });
  }

  // Hover tooltip: who it is and the two values
  function showTip(index, event) {
    const p = points[index];
    if (!p) return;
    const xo = optionFor(xSelect.value);
    const yo = optionFor(ySelect.value);
    const rate = (payloads[xo.type] || {}).rate || "total";
    const teamName = p.teams.split("/").map(t => config.team_names[t] || t).join(" / ");
    tip.innerHTML = "";
    const title = document.createElement("strong");
    title.textContent = p.name;
    tip.appendChild(title);
    if (KIND !== "teams") {
      const team = document.createElement("span");
      team.className = "dash-tip-team";
      team.textContent = teamName;
      tip.appendChild(team);
    }
    if (p.seasons) {
      const season = document.createElement("span");
      season.className = "dash-tip-season";
      season.textContent = p.seasons;
      tip.appendChild(season);
    }
    [[xo, p.x], [yo, p.y]].forEach(([option, value]) => {
      const row = document.createElement("span");
      row.className = "dash-tip-row";
      const label = document.createElement("span");
      label.textContent = statLabel(option);
      const number = document.createElement("b");
      number.textContent = StatsFormat.formatStat(option.column, value, (payloads[option.type] || {}).rate || rate);
      row.append(label, number);
      tip.appendChild(row);
    });
    // The sample size, in a quieter block under the two values: games played and total time on ice
    const sample = [["Games Played", formatNumber(p.gp, 0)], ["Time on Ice", formatTime(p.toi)]].filter(([, text]) => text);
    sample.forEach(([name, text], index) => {
      const row = document.createElement("span");
      row.className = `dash-tip-row dash-tip-extra${index === 0 ? " dash-tip-extra-first" : ""}`;
      const label = document.createElement("span");
      label.textContent = name;
      const value = document.createElement("span");
      value.textContent = text;
      row.append(label, value);
      tip.appendChild(row);
    });
    tip.hidden = false;
    placeTip(event);
  }

  function placeTip(event) {
    const box = plotEl.getBoundingClientRect();
    let left = event.clientX - box.left + 16;
    let top = event.clientY - box.top + 16;
    if (left + tip.offsetWidth > box.width - 4) left = event.clientX - box.left - tip.offsetWidth - 16;
    if (top + tip.offsetHeight > box.height - 4) top = event.clientY - box.top - tip.offsetHeight - 16;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, top)}px`;
  }

  function hideTip() {
    tip.hidden = true;
    if (hovered) hovered.classList.remove("is-hovered");
    hovered = null;
  }

  layer.addEventListener("mouseover", event => {
    const target = event.target.closest(".dash-point");
    if (!target) return;
    if (hovered) hovered.classList.remove("is-hovered");
    hovered = target;
    target.classList.add("is-hovered");
    showTip(Number(target.dataset.index), event);
  });
  layer.addEventListener("mousemove", event => { if (!tip.hidden) placeTip(event); });
  layer.addEventListener("mouseout", event => { if (event.target.closest(".dash-point")) hideTip(); });
  // Touch screens have no hover, so a tap shows the same tooltip
  layer.addEventListener("click", event => {
    const target = event.target.closest(".dash-point");
    if (!target) { hideTip(); return; }
    if (hovered) hovered.classList.remove("is-hovered");
    hovered = target;
    target.classList.add("is-hovered");
    showTip(Number(target.dataset.index), event);
  });

  // Logos follow the theme, and the plot follows the size of its box
  new MutationObserver(() => layer.querySelectorAll("img.dash-point").forEach(img => { img.src = logoUrl(img.dataset.team); }))
    .observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  let resizeTimer = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (points.length || payloads[STAT_TYPES[0]]) draw(); }, 120);
  }).observe(plotEl);

  // Loading
  function writeUrl() {
    const shown = new URLSearchParams();
    selectFields.forEach(name => shown.set(name, selected(name)));
    checkFields.forEach(name => shown.set(name, isOn(name) ? "1" : "0"));
    shown.set("min_by", applied.minBy);
    shown.set("min", applied.min);
    if (lineType) shown.set("line_type", lineType.value);
    if (searchInput.value.trim()) shown.set("q", searchInput.value.trim());
    StatsLabels.save(applied.labels, shown);
    shown.set("x", xSelect.value);
    shown.set("y", ySelect.value);
    window.history.replaceState(null, "", `${window.location.pathname}?${shown}`);
  }

  function describe() {
    applyHighlight();
    statusEl.textContent = "";
  }

  let loading = false; // whether the newest request is still loading
  async function load() {
    if (lineType && form.elements.situation) form.elements.situation.value = applied.situation = LINE_SITUATIONS[lineType.value] || "5v5";
    if (pending) pending.abort();
    const request = new AbortController();
    pending = request;
    loading = true;
    statusEl.textContent = "";
    plotEl.classList.add("is-loading");
    try {
      // The stat types the chosen axes need (all of them the first time, so the choices can be listed)
      if (KIND !== "teams") numbers = await StatsLabels.load(KIND);
      const loaded = await Promise.all(STAT_TYPES.map(async type => [type, await fetchType(type, pending.signal)]));
      payloads = Object.fromEntries(loaded);
      const rate = applied.rate || "total";
      const totals = rate === "total" ? payloads.individual : await fetchType("individual", pending.signal, "total");
      baseRows = totals.rows;
      wantedX = xSelect.value && optionFor(xSelect.value) ? xSelect.value : wantedX;
      wantedY = ySelect.value && optionFor(ySelect.value) ? ySelect.value : wantedY;
      buildOptions();
      buildPoints();
      loadedOnce = true;
      draw();
      describe();
      writeUrl();
    } catch (error) {
      if (error.name === "AbortError") return;
      statusEl.textContent = "";
    } finally {
      // Only the newest request takes the spinner away
      if (pending === request) { loading = false; plotEl.classList.remove("is-loading"); }
    }
  }

  function replot() {
    buildPoints();
    draw();
    describe();
    writeUrl();
  }

  // The axis choices redraw the plot at once: every stat type is already loaded, so no new request is needed
  xSelect.addEventListener("change", () => { wantedX = xSelect.value; replot(); });
  ySelect.addEventListener("change", () => { wantedY = ySelect.value; replot(); });
  form.addEventListener("change", event => {
    const name = event.target.name;
    if (name === "x" || name === "y" || name === "q" || name === "team_display") return;
    if (name === "season" || name === "season_end") {
      if (seasonEnd.value < seasonStart.value) { if (name === "season") seasonEnd.value = seasonStart.value; else seasonStart.value = seasonEnd.value; }
      SeasonRange.fit(seasonStart, seasonEnd);
      updateTeamRange();
    }
    // The teams, Aggregate Teams and the line type sit outside Data Settings, so they apply at once; the Data Settings wait for Submit Settings
    if (name === "team_scope" || name === "aggregate_teams" || name === "line_type") { load(); return; }
    settingsSubmit.mark();
  });
  form.addEventListener("input", event => {
    if (event.target === searchInput) { describe(); writeUrl(); return; }
    if (event.target === minValue) settingsSubmit.mark();
  });

  commit();
  load();
})();
