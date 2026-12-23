// NHL compare: two skaters, goalies, lines or teams side by side, stat by stat
// The filters build a query for the same /api/... endpoints as the stats tables. Every stat is drawn as one bar split between the two sides by
// their share of the two values (the better side, higher or lower depending on the stat, is the longer one), with the real values at the ends.
(function () {
  const config = JSON.parse(document.getElementById("cmp-config").textContent);
  const form = document.getElementById("cmp-filters");
  const outEl = document.getElementById("cmp-out");
  const statusEl = document.getElementById("cmp-status");
  const kindInputs = form.querySelectorAll('input[name="kind"]');
  const dashboardBase = window.location.pathname.split("/").slice(0, 3).join("/"); // /dashboards/<name>; the kind follows it
  const pathKind = window.location.pathname.split("/")[3];
  const statTypeSelect = form.elements.stat_type;
  const lineTypeSelect = form.elements.line_type;   // F and D (5v5 forward lines and defense pairs), PP and PK
  const seasonStart = form.elements.season;
  const seasonEnd = form.elements.season_end;
  // Changed settings wait for the Submit Settings button before the comparison reloads
  const settingsSubmit = StatsSubmit.attach(form, document.getElementById("cmp-submit-button"), () => load());
  const field = id => document.getElementById(id);
  const checked = inputs => [...inputs].find(input => input.checked).value;
  const setChecked = (inputs, value) => inputs.forEach(input => { input.checked = input.value === value; });

  const APIS = { skaters: "/api/skaters", goalies: "/api/goalies", lines: "/api/lines", teams: "/api/teams" };
  const KIND_NOUNS = { skaters: "Skater", goalies: "Goalie", lines: "Line", teams: "Team" };
  // What each kind of comparison offers, and the stat that picks who it starts with (the best by it)
  const STAT_TYPES = { skaters: ["individual", "on_ice", "war"], goalies: ["individual", "record", "war"], lines: ["individual"], teams: ["individual"] };
  // The stats each kind starts with its two best by: goals, wins, time together, or wins (the first one the table has)
  const START_BY = { skaters: ["goals", "war"], goalies: ["w", "gsax", "war"], lines: ["toi"], teams: ["w", "toi"] };

  let columns = [];
  let rate = "total";
  let rows = new Map();       // key -> row
  let order = [];             // keys, best first
  let chosen = { a: null, b: null };
  let pending = null;

  const kind = () => checked(kindInputs);
  const statType = () => (STAT_TYPES[kind()].includes(statTypeSelect.value) ? statTypeSelect.value : "individual");
  const lineType = () => lineTypeSelect.value;

  // Rows
  const rowKey = row => [row.player_id !== undefined ? row.player_id : row.player_ids ? row.player_ids.join("-") : "", row.team].join("|");
  const byName = k => k !== "teams";   // players, goalies and lines are found by name (a line by any of its players); teams are picked from a list
  const rowName = row => row.player || row.line || config.team_names[row.team] || row.team;

  // Each kind of comparison lists its stats in the same order: expected goals, goals, shots, Corsi and Fenwick, then the danger zones, the events and
  // faceoffs, and last SH%, SV% and PDO (the stat tables keep their own column order). Any stat not listed follows in the order it came in.
  const TEAM_ORDER = [
    "xgf", "xga", "xgf_pct", "gf", "ga", "gf_pct", "gax", "sf", "sa", "sf_pct", "cf", "ca", "cf_pct", "ff", "fa", "ff_pct",
    "ldsf", "ldsa", "ldsf_pct", "ldgf", "ldga", "mdsf", "mdsa", "mdsf_pct", "mdgf", "mdga", "hdsf", "hdsa", "hdsf_pct", "hdgf", "hdga",
    "rebounds_created", "rebound_goals", "rebound_attempts_against", "rebound_goals_against", "rush_attempts", "rush_goals", "rush_attempts_against", "rush_goals_against", "blocks",
    "hits", "hits_taken", "giveaways", "takeaways", "penalties_taken", "penalties_drawn", "pim", "faceoff_wins", "faceoff_losses", "fo_pct",
    "oz_starts", "nz_starts", "dz_starts", "ozs_pct", "nzs_pct", "dzs_pct", "sh_pct", "sv_pct", "pdo",
  ];
  // Lines and skaters' on-ice stats share one list (their shots are the shots on goal, and zone starts come where the events do)
  const ON_ICE_ORDER = [
    "xgf", "xga", "xgf_pct", "xgf_pct_rel", "gf", "ga", "gf_pct", "gf_pct_rel", "sogf", "soga", "sogf_pct", "sogf_pct_rel", "cf", "ca", "cf_pct", "cf_pct_rel", "ff", "fa", "ff_pct", "ff_pct_rel",
    "ldsf", "ldsa", "ldsf_pct", "ldsf_pct_rel", "ldgf", "ldga", "mdsf", "mdsa", "mdsf_pct", "mdsf_pct_rel", "mdgf", "mdga", "hdsf", "hdsa", "hdsf_pct", "hdsf_pct_rel", "hdgf", "hdga",
    "rebounds_created", "rebound_goals", "rebound_attempts_against", "rebound_goals_against", "rush_attempts", "rush_goals", "rush_attempts_against", "rush_goals_against", "blocks", "hits", "hits_taken", "giveaways", "takeaways", "penalties_taken", "penalties_drawn", "pim",
    "faceoff_wins", "faceoff_losses", "fo_pct",
    "oz_starts", "nz_starts", "dz_starts", "ozs_pct", "nzs_pct", "dzs_pct", "sh_pct", "sv_pct", "pdo",
  ];
  const SKATER_ORDER = [
    "xg", "goals", "gax", "assists", "assists_primary", "assists_secondary", "points", "primary_points", "ipp", "shots", "cf", "ff", "lds", "mds", "hds",
    "rebounds_created", "rebound_shots", "rebound_goals", "rush_attempts", "rush_goals", "blocks", "hits", "hits_taken", "giveaways", "takeaways", "penalties_taken", "penalties_drawn", "pim",
    "faceoff_wins", "faceoff_losses", "fo_pct", "sh_pct",
  ];
  const GOALIE_ORDER = [
    "xg_against", "gsax", "goals_against", "shots_against", "saves", "ld_shots_against", "ld_saves", "ld_goals_against", "ld_xg_against", "ld_sv_pct",
    "md_shots_against", "md_saves", "md_goals_against", "md_xg_against", "md_sv_pct", "hd_shots_against", "hd_saves", "hd_goals_against", "hd_xg_against", "hd_sv_pct",
    "rebound_attempts_against", "rebound_xg_against", "rebound_goals_against", "rush_attempts_against", "rush_xg_against", "rush_goals_against", "sv_pct",
  ];
  const FIELD_ORDERS = { teams: TEAM_ORDER, lines: ON_ICE_ORDER, "skaters:on_ice": ON_ICE_ORDER, "skaters:individual": SKATER_ORDER, "goalies:individual": GOALIE_ORDER };
  function inOrder(stats, type = statType()) {
    const list = FIELD_ORDERS[kind()] || FIELD_ORDERS[`${kind()}:${type}`];
    if (!list) return stats;
    const place = column => { const i = list.indexOf(column.field); return i < 0 ? list.length : i; };
    return stats.map((column, i) => [column, i]).sort((x, y) => place(x[0]) - place(y[0]) || x[1] - y[1]).map(pair => pair[0]);
  }

  // What shows depends on who is being compared
  function syncControls() {
    const k = kind();
    const types = STAT_TYPES[k];
    field("cmp-stat-type-field").hidden = types.length < 2;
    form.querySelectorAll('input[name="stat_type"]').forEach(input => { input.closest("label").hidden = input.disabled = !types.includes(input.value); });
    if (!types.includes(statTypeSelect.value)) statTypeSelect.value = "individual";
    field("cmp-line-type-field").hidden = k !== "lines";
    field("cmp-situation-field").hidden = k === "lines" || statType() === "war" || statType() === "record";
    field("cmp-rate-field").hidden = statType() === "record";   // a record is whole-game wins and losses, so it has no rates
    // Lines only have totals and per 60
    [...form.elements.rate.options].forEach(option => {
      option.hidden = option.disabled = k === "lines" && option.value !== "total" && option.value !== "per60";
    });
    if (k === "lines" && !["total", "per60"].includes(form.elements.rate.value)) form.elements.rate.value = "total";
    ["a", "b"].forEach(side => {
      // The title above each picker, in the same wording as the other pages' searches
      field(`cmp-picker-${side}`).querySelector(".cmp-picker-kind").textContent = `${k === "teams" ? "Select a Team" : `Search a ${KIND_NOUNS[k]}`} (${side === "a" ? "First" : "Second"})`;
      field(`cmp-line-${side}`).hidden = true;
      field(`cmp-team-${side}`).hidden = byName(k);
      field(`cmp-search-box-${side}`).hidden = !byName(k);
    });
  }

  function applyDefaults(k) {
    const d = config.defaults[k];
    form.elements.situation.value = d.situation;
    statTypeSelect.value = d.stat_type;
  }

  // Loading the cohort
  function query(type = statType()) {
    const q = new URLSearchParams({ season: seasonStart.value, season_end: seasonEnd.value, stat_type: type, team_scope: "all",
      rate: form.elements.rate.value, aggregate_seasons: "1", aggregate_teams: "1" });
    const k = kind();
    q.set("situation", form.elements.situation.value);
    if (k === "lines") q.set("line_type", lineType());
    q.set("min_gp", 1);
    q.set("min_toi", k === "lines" ? 10 : 1); // a line needs at least 10 minutes together to be compared
    return q;
  }

  function writeUrl() {
    const shown = new URLSearchParams({ stat_type: statType(), season: seasonStart.value, season_end: seasonEnd.value,
      situation: form.elements.situation.value, rate: form.elements.rate.value });
    if (kind() === "lines") shown.set("line_type", lineType());
    if (chosen.a) shown.set("a", chosen.a);
    if (chosen.b) shown.set("b", chosen.b);
    window.history.replaceState(null, "", `${dashboardBase}/${kind()}?${shown}`);
  }

  async function load() {
    settingsSubmit.clear();
    syncControls();
    if (pending) pending.abort();
    pending = new AbortController();
    statusEl.textContent = "";
    outEl.classList.add("is-loading");
    try {
      const response = await fetch(`${APIS[kind()]}?${query()}`, { signal: pending.signal });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Request failed");
      columns = payload.columns;
      rate = payload.meta.rate;
      rows = new Map(payload.rows.map(row => [rowKey(row), row]));
      const first = rows.values().next().value || {};
      const startBy = START_BY[kind()].find(f => f in first);
      order = [...rows.keys()].sort((x, y) => (rows.get(y)[startBy] ?? -Infinity) - (rows.get(x)[startBy] ?? -Infinity));
      ["a", "b"].forEach((side, i) => { if (!rows.has(chosen[side])) chosen[side] = order[i] || null; });
      if (chosen.a === chosen.b && order.length > 1) chosen.b = order.find(key => key !== chosen.a);
      fillPickers();
      render();
      writeUrl();
    } catch (error) {
      if (error.name === "AbortError") return;
      statusEl.textContent = "";
    } finally {
      outEl.classList.remove("is-loading");
    }
  }

  // The two pickers: a team, then (for all but teams) one of its players, goalies or lines
  // A player or goalie traded within the seasons shown is listed under every team they played for
  const teamsOf = row => String(row.team).split("/");

  function fillPickers() {
    const k = kind();
    ["a", "b"].forEach(side => {
      const row = rows.get(chosen[side]);
      if (byName(k)) { field(`cmp-search-${side}`).value = row ? rowName(row) : ""; return; }
      const teamSelect = field(`cmp-team-${side}`);
      if (k === "teams") {
        // A drop-down of the teams, by full name; each option is that team's row
        const teams = [...rows.entries()].map(([key, r]) => ({ key, name: rowName(r) })).sort((x, y) => x.name.localeCompare(y.name));
        teamSelect.innerHTML = teams.map(({ key, name }) => `<option value="${key}">${name}</option>`).join("");
        if (row) teamSelect.value = chosen[side];
        return;
      }
      const shown = teamSelect.value;
      const teams = [...new Set([...rows.values()].flatMap(teamsOf))]
        .map(t => ({ t, name: config.team_names[t] || t })).sort((x, y) => x.name.localeCompare(y.name));
      teamSelect.innerHTML = teams.map(({ t, name }) => `<option value="${t}">${name}</option>`).join("");
      if (row) {
        const own = teamsOf(row);
        teamSelect.value = own.includes(shown) ? shown : own[own.length - 1];   // keep the team picked, else their latest
      }
      fillChoices(side);
    });
  }

  // The team's players or goalies in name order, or its lines with the most ice time first. A newly picked team starts on its best by the stat the
  // comparison starts with, passing over whoever the other side already has
  function fillChoices(side) {
    const team = field(`cmp-team-${side}`).value;
    const list = order.filter(key => teamsOf(rows.get(key)).includes(team));
    const lines = kind() === "lines";
    const label = key => (lines ? rows.get(key).line : rowName(rows.get(key)));
    const shown = lines ? list : [...list].sort((x, y) => label(x).localeCompare(label(y)));
    const select = field(`cmp-line-${side}`);
    select.innerHTML = shown.map(key => `<option value="${key}">${label(key)}</option>`).join("");
    if (!list.includes(chosen[side])) {
      const other = chosen[side === "a" ? "b" : "a"];
      chosen[side] = list.find(key => key !== other) || list[0] || null;
    }
    if (chosen[side]) select.value = chosen[side];
  }

  // Drawing the comparison
  function card(side, row) {
    const el = document.createElement("div");
    el.className = `cmp-card cmp-card--${side}`;
    if (!row) { el.textContent = "Pick who to compare"; return el; }
    const title = document.createElement("strong");
    title.className = "cmp-card-name";
    title.textContent = rowName(row);
    el.appendChild(title);
    const logos = document.createElement("span");
    logos.className = "cmp-card-logos";
    logos.appendChild(StatsTeams.logos(row.team, config.team_names));
    el.appendChild(logos);
    const bits = [];
    if (row.position_code) bits.push(row.position_code);
    const gp = columns.find(c => c.field === "gp");
    const toi = columns.find(c => c.field === "toi");
    if (gp) bits.push(`${StatsFormat.formatStat(gp, row.gp, rate)} GP`);
    if (toi) bits.push(`${StatsFormat.formatStat(toi, row.toi, rate)} TOI`);
    const sub = document.createElement("span");
    sub.className = "cmp-card-sub";
    sub.textContent = bits.join(" · ");
    el.appendChild(sub);
    return el;
  }

  // One run of stats: its heading (if any) and a bar for each stat
  function section(title, sectionColumns, type, a, b) {
    if (title) {
      const heading = document.createElement("h3");
      heading.className = "cmp-section-title";
      heading.textContent = title;
      outEl.appendChild(heading);
    }
    const stats = inOrder(sectionColumns.filter(c => c.ranked), type);
    const lines = stats.map(column => {
      const va = a ? a[column.field] : null;
      const vb = b ? b[column.field] : null;
      const hasA = va !== null && va !== undefined;
      const hasB = vb !== null && vb !== undefined;
      const known = hasA && hasB;
      // A stat only one side has (like faceoff percentage for a player who never took a faceoff) goes to the side that has it
      const lead = hasA !== hasB ? (hasA ? "a" : "b") : !known || va === vb ? "" : (va > vb) !== Boolean(column.lower_is_better) ? "a" : "b";
      return { column, va, vb, known, hasA, hasB, lead };
    });

    lines.forEach(({ column, va, vb, known, hasA, hasB, lead }) => {
      const row = document.createElement("div");
      row.className = "cmp-row";
      const value = (side, source) => {
        const el = document.createElement("span");
        el.className = `cmp-val cmp-val--${side}${lead === side ? " is-better" : ""}`;
        el.textContent = source ? StatsFormat.formatStat(column, source[column.field], rate) : "-";
        return el;
      };
      const middle = document.createElement("div");
      middle.className = "cmp-mid";
      const label = document.createElement("span");
      label.className = "cmp-label";
      label.textContent = column.name || column.title;
      const track = document.createElement("div");
      track.className = "cmp-track";
      // Share of the two values, measured from the lowest of the two or zero so a negative value (like WAR) still gets a sensible split
      let shareA = 50;
      if (known) {
        const base = Math.min(va, vb, 0);
        const sa = va - base;
        const sb = vb - base;
        if (sa + sb > 0) shareA = 100 * (column.lower_is_better ? sb : sa) / (sa + sb);
      }
      if (hasA !== hasB) shareA = hasA ? 100 : 0; // the bar is all the side that has the stat
      ["a", "b"].forEach(side => {
        const part = document.createElement("i");
        part.className = `cmp-part cmp-part--${side}${lead === side ? " is-better" : ""}`;
        part.style.width = `${known || hasA !== hasB ? (side === "a" ? shareA : 100 - shareA) : 0}%`;
        track.appendChild(part);
      });
      middle.append(label, track);
      row.append(value("a", a), middle, value("b", b));
      outEl.appendChild(row);
    });
  }

  function render() {
    const a = rows.get(chosen.a);
    const b = rows.get(chosen.b);
    outEl.replaceChildren();
    const head = document.createElement("div");
    head.className = "cmp-head";
    head.append(card("a", a), card("b", b));
    outEl.appendChild(head);

    if (!rows.size) {
      statusEl.textContent = `No ${kind()} meet these filters`;
      return;
    }
    section(null, columns, statType(), a, b);
  }

  // Starting values from the address
  const params = new URLSearchParams(window.location.search);
  if (pathKind) setChecked(kindInputs, pathKind);
  applyDefaults(kind());
  if (params.has("stat_type")) statTypeSelect.value = params.get("stat_type");
  seasonStart.value = params.has("season") ? params.get("season") : seasonStart.options[0].value;
  seasonEnd.value = params.has("season_end") ? params.get("season_end") : seasonStart.value;
  if (seasonEnd.value < seasonStart.value) seasonEnd.value = seasonStart.value;
  SeasonRange.fit(seasonStart, seasonEnd);
  ["situation", "rate"].forEach(name => { if (params.has(name)) form.elements[name].value = params.get(name); });
  // The line type is F, D, PP or PK (older links had a strength of es, pp or pk and a line type of F or D)
  const wantedType = ["pp", "pk"].includes(params.get("strength")) ? params.get("strength").toUpperCase() : params.get("line_type");
  if (wantedType && form.querySelector(`input[name="line_type"][value="${wantedType}"]`)) lineTypeSelect.value = wantedType;
  chosen = { a: params.get("a"), b: params.get("b") };

  const filtersToggle = field("cmp-filters-toggle");
  filtersToggle.addEventListener("click", () => {
    const open = form.classList.toggle("is-open");
    filtersToggle.setAttribute("aria-expanded", String(open));
  });

  // Players and goalies are found by name: picking one from the list compares them at once
  ["a", "b"].forEach(side => {
    const input = field(`cmp-search-${side}`);
    const other = side === "a" ? "b" : "a";
    StatsSuggest.attach(input, () => [...rows.values()].map(rowName));
    input.addEventListener("focus", () => input.select());
    input.addEventListener("input", () => {
      const key = [...rows.keys()].find(k => normalize(rowName(rows.get(k))) === normalize(input.value.trim()));
      if (!key || key === chosen[side] || key === chosen[other]) return;
      chosen[side] = key;
      render();
      writeUrl();
    });
    // Leaving the box without a name that matches puts back the one that is compared
    input.addEventListener("blur", () => {
      const row = rows.get(chosen[side]);
      if (row && normalize(rowName(row)) !== normalize(input.value.trim())) input.value = rowName(row);
    });
  });

  ["a", "b"].forEach(side => {
    field(`cmp-team-${side}`).addEventListener("change", event => {
      if (kind() === "teams") { chosen[side] = event.target.value; render(); writeUrl(); return; }
      chosen[side] = null; fillChoices(side); render(); writeUrl();
    });
    field(`cmp-line-${side}`).addEventListener("change", event => { chosen[side] = event.target.value; render(); writeUrl(); });
  });

  form.addEventListener("change", event => {
    if (event.target.closest(".cmp-pickers")) return;
    const name = event.target.name;
    // Switching who is compared starts over with that kind's defaults right away; the other settings wait for Submit Settings
    if (name === "kind") { chosen = { a: null, b: null }; applyDefaults(kind()); load(); return; }
    if (name === "season" || name === "season_end") {
      if (seasonEnd.value < seasonStart.value) { if (name === "season") seasonEnd.value = seasonStart.value; else seasonStart.value = seasonEnd.value; }
      SeasonRange.fit(seasonStart, seasonEnd);
    }
    if (name === "line_type" || name === "stat_type") { syncControls(); load(); return; }   // the line type sits outside Data Settings, so it applies at once
    syncControls();   // which choices are shown follows the stat type right away
    settingsSubmit.mark();
  });
  load();
})();
