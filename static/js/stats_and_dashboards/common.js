// ====================================================================================================
// SHARED SCRIPTS: loaded on every stats and dashboard page, before the page's own script.
// Rates, team logos, name suggestions, column titles, CSV download, number formatting, and the dashboard tab links.
// ====================================================================================================

// Values every page's script uses (this file loads first)
const CONFERENCE_NAMES = { East: "Eastern", West: "Western" };
const SVG_NS = "http://www.w3.org/2000/svg";
// Lower case and without accents, so a search ignores both
const normalize = text => (text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// The stat tables and dashboards show at most MAX seasons at a time on the live site (a bigger range takes more time and memory than the
// server has); the page sets window.MAX_SEASONS to null when there is no limit, as there is when the site runs on your own computer
const SeasonRange = (function () {
  const MAX = window.MAX_SEASONS || Infinity;
  // Grey out the To seasons that can't be picked for the chosen From season, and pull the To season back into range if it is outside it
  const fit = (start, end) => {
    const values = Array.from(start.options, o => o.value).sort();
    const last = values[Math.min(values.indexOf(start.value) + MAX - 1, values.length - 1)];
    Array.from(end.options).forEach(o => { o.disabled = o.value < start.value || o.value > last; });
    if (end.value < start.value) end.value = start.value;
    if (end.value > last) end.value = last;
  };
  return { MAX, fit };
})();

// Per 82 / per 84 games rate options: 82 for 2025-2026 and before, 84 for 2026-2027 and after
const StatsRates = (function () {
  const LAST_82_SEASON = "2025-2026";
  const FIRST_84_SEASON = "2026-2027";

  /**
   * Show the per 82 option only when the seasons include one played with 82 games, and the per 84 option only when they include
   * one played with 84. A choice that is no longer offered moves to the other games rate, or to totals.
   */
  function limit(select, firstSeason, lastSeason) {
    if (!select) return;
    if (!select._allRates) select._allRates = [...select.options];
    const offered = {
      per82: firstSeason <= LAST_82_SEASON,
      per84: lastSeason >= FIRST_84_SEASON,
    };
    const keep = select._allRates.filter(option => offered[option.value] !== false);
    const wanted = select.value;
    select.replaceChildren(...keep);
    const values = keep.map(option => option.value);
    if (values.includes(wanted)) select.value = wanted;
    else if (wanted === "per82" && values.includes("per84")) select.value = "per84";
    else if (wanted === "per84" && values.includes("per82")) select.value = "per82";
    else select.value = "total";
  }

  // Forms with season pickers follow them; this runs after the page scripts have applied the address bar's choices
  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("form").forEach(form => {
      const rate = form.elements.rate;
      const start = form.elements.season;
      const end = form.elements.season_end;
      if (!rate || !start || rate.tagName !== "SELECT") return;
      const sync = () => limit(rate, start.value, end ? end.value : start.value);
      sync();
      form.addEventListener("change", event => {
        if (event.target === start || event.target === end) sync();
      });
    });
  });

  // The To Season list greys out the seasons before the From Season and the ones more than MAX_SEASONS - 1 after it, since they can't be picked
  // (the stat tables page does this itself)
  document.addEventListener("DOMContentLoaded", () => {
    if (document.getElementById("stats-table")) return;
    document.querySelectorAll("form").forEach(form => {
      const start = form.elements.season;
      const end = form.elements.season_end;
      if (!start || !end) return;
      SeasonRange.fit(start, end);
      form.addEventListener("change", event => { if (event.target === start || event.target === end) SeasonRange.fit(start, end); });
    });
  });

  return { limit };
})();

// Team logos for the stats tables: abbreviations in, little logo images out (light and dark variants swap with the site theme in CSS)
const StatsTeams = (function () {
  const LOGO_URL = (abbr, mode) => `/static/assets/team_logos/${abbr}_${mode}.svg`;
  const DISPLAY_KEY = "statsTeamDisplay";

  // How teams show where a table or plot has the choice: as logos or full names (remembered in this browser)
  const DISPLAYS = ["logos", "names"];
  let display = "logos";
  try { const saved = localStorage.getItem(DISPLAY_KEY); if (DISPLAYS.includes(saved)) display = saved; } catch (error) { /* blocked storage: the choice just isn't remembered */ }

  function getDisplay() {
    return display;
  }

  function setDisplay(mode) {
    display = DISPLAYS.includes(mode) ? mode : "logos";
    try { localStorage.setItem(DISPLAY_KEY, display); } catch (error) { /* blocked storage: the choice just isn't remembered */ }
  }

  /**
   * Build a logo element for one team abbreviation, or several joined like "COL/DAL".
   * names maps abbreviation -> full name, used for the alt text. With link set, each logo links to that team's page (the stats tables do;
   * the dashboards do not). With choice set, the viewer's logos or names choice applies: teams show as text when they picked names.
   */
  function logos(abbreviations, names, link = false, choice = false) {
    const wrapper = document.createElement("span");
    wrapper.className = "team-logos";
    const asText = choice && display !== "logos";

    abbreviations.split("/").forEach((abbr, index) => {
      const name = names[abbr] || abbr;
      const logo = document.createElement("span");
      logo.className = "team-logo";

      // Teams the site has no logo or name for (defunct franchises in the draft data) show their abbreviation
      if (!names[abbr] || asText) {
        logo.textContent = asText && display === "names" ? name : abbr;
        if (asText) logo.classList.add("team-name-text");
        if (asText && link && names[abbr]) {
          const anchor = document.createElement("a");
          anchor.href = `/stats/team/${abbr}`;
          anchor.setAttribute("aria-label", name);
          anchor.appendChild(logo);
          wrapper.appendChild(anchor);
        } else {
          wrapper.appendChild(logo);
        }
        return;
      }

      ["light", "dark"].forEach(mode => {
        const img = document.createElement("img");
        img.className = `team-logo-${mode}`;
        img.src = LOGO_URL(abbr, mode);
        img.alt = mode === "light" ? name : "";
        img.loading = "lazy";
        // No logo for this code: fall back to the abbreviation
        img.onerror = () => { logo.textContent = abbr; };
        logo.appendChild(img);
      });
      if (link) {
        const anchor = document.createElement("a");
        anchor.href = `/stats/team/${abbr}`;
        anchor.setAttribute("aria-label", name);
        anchor.appendChild(logo);
        wrapper.appendChild(anchor);
      } else {
        wrapper.appendChild(logo);
      }
    });
    return wrapper;
  }

  return { logos, getDisplay, setDisplay };
})();

// Name suggestions for the stats and dashboards search boxes: a list of matching names that shows while typing
const StatsSuggest = (function () {
  const MAX = 8;

  /**
   * Add a suggestion list to a search box.
   * getItems returns the names to pick from (called on every keystroke, so it can follow the data on screen).
   * The picked name goes into the box and the box gets a normal "input" event, so whatever already listens to the box reacts as if the name had been typed.
   */
  function attach(input, getItems) {
    const wrap = input.parentElement;
    wrap.classList.add("suggest-wrap");
    const list = document.createElement("ul");
    list.className = "suggest-list";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    wrap.appendChild(list);
    input.setAttribute("autocomplete", "off");
    input.setAttribute("aria-autocomplete", "list");

    let matches = [];
    let active = -1;
    let picking = false;

    function hide() {
      list.hidden = true;
      active = -1;
    }

    // Any name that contains what was typed matches; the suggestions are always in alphabetical order
    const matchesNeedle = (name, needle) => normalize(name).includes(needle);

    function render() {
      const needle = normalize(input.value.trim());
      if (!needle) { hide(); return; }
      matches = [...new Set(getItems())]
        .filter(name => matchesNeedle(name, needle))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX);
      // Typing a name in full leaves nothing worth suggesting
      if (!matches.length || (matches.length === 1 && normalize(matches[0]) === needle)) { hide(); return; }
      list.replaceChildren(...matches.map((name, index) => {
        const item = document.createElement("li");
        item.setAttribute("role", "option");
        item.textContent = name;
        // mousedown, not click, so the pick happens before the box loses focus
        item.addEventListener("mousedown", event => { event.preventDefault(); pick(index); });
        return item;
      }));
      active = -1;
      list.hidden = false;
    }

    function pick(index) {
      picking = true;
      input.value = matches[index];
      hide();
      input.dispatchEvent(new Event("input", { bubbles: true }));
      picking = false;
    }

    function highlight(index) {
      [...list.children].forEach((item, i) => item.classList.toggle("is-active", i === index));
      active = index;
    }

    input.addEventListener("input", () => { if (!picking) render(); });
    input.addEventListener("focus", render);
    input.addEventListener("blur", () => setTimeout(hide, 120));
    input.addEventListener("keydown", event => {
      if (list.hidden) return;
      if (event.key === "ArrowDown") { event.preventDefault(); highlight((active + 1) % matches.length); }
      else if (event.key === "ArrowUp") { event.preventDefault(); highlight((active - 1 + matches.length) % matches.length); }
      else if (event.key === "Enter" && active >= 0) { event.preventDefault(); pick(active); }
      else if (event.key === "Escape") hide();
    });
    return { refresh: render, hide };
  }

  return { attach };
})();

// Column titles for every stats table: abbreviated headings (GP, xGF) or the full stat names
// The choice sticks across pages: the URL (?titles=full) wins, then the viewer's last choice, then abbreviated.
const StatsTitles = (function () {
  const STORAGE_KEY = "statsColumnTitles";
  const FULL_WIDTH = 140; // number columns wrap their long headings inside this width

  function stored() {
    try { return window.localStorage.getItem(STORAGE_KEY); } catch (error) { return null; }
  }

  function remember(mode) {
    try { window.localStorage.setItem(STORAGE_KEY, mode); } catch (error) { /* private window or blocked storage: the choice just doesn't stick */ }
  }

  function initialMode() {
    const fromUrl = new URLSearchParams(window.location.search).get("titles");
    const mode = fromUrl || stored();
    return mode === "full" ? "full" : "abbreviated";
  }

  /** Set the select to the starting mode and return that mode. */
  function init(select) {
    const mode = initialMode();
    if (select) select.value = mode;
    return mode;
  }

  /** Save a newly chosen mode and put it in the URL so the view can be shared. */
  function save(mode) {
    remember(mode);
    const url = new URL(window.location.href);
    if (mode === "full") url.searchParams.set("titles", "full");
    else url.searchParams.delete("titles");
    window.history.replaceState(null, "", url);
  }

  /** Add the titles choice to a URLSearchParams the page is about to write into the URL. */
  function addToParams(params, mode) {
    if (mode === "full") params.set("titles", "full");
    else params.delete("titles");
    return params;
  }

  /** The heading text for one column from the server. */
  function heading(column, mode) {
    return mode === "full" ? (column.name || column.title) : column.title;
  }

  /**
   * Let long full-name headings wrap (number columns get a fixed width to wrap inside). A column whose full name is
   * the same as its abbreviation (Player, Team, Hits) is left exactly as it is.
   */
  function wrap(definition, column, mode) {
    if (mode !== "full" || heading(column, "full") === column.title) return definition;
    definition.headerWordWrap = true;
    if (column.kind !== "text" && !definition.width) definition.width = FULL_WIDTH;
    return definition;
  }

  /** The Column Titles choice (radio buttons named "titles", so the page's form hears the change). */
  function box() {
    const element = document.createElement("div");
    element.id = "stats-titles-field";
    element.className = "stats-columns-titles";
    element.innerHTML = '<span class="stats-filter-label" id="titles-toggle-label">Column Titles</span>'
      + '<div class="stats-toggle" role="radiogroup" aria-labelledby="titles-toggle-label">'
      + [["abbreviated", "Short"], ["full", "Full"]].map(([value, text]) =>
        `<label class="stats-toggle-option"><input type="radio" name="titles" value="${value}"><span class="stats-toggle-dot" aria-hidden="true"></span><span>${text}</span></label>`).join("")
      + "</div>";
    return element;
  }

  /** A Columns button that opens a section holding just the titles choice, for pages whose tables have no column picker. Put inside the page's form. */
  return { init, save, addToParams, heading, wrap, box };
})();

// Column picker for the stats tables: a Columns button over the table opens a panel to show or hide stats, or pick a preset
// A table's hidden columns are remembered in this browser (per table), so the choice sticks between visits.
const StatsColumns = (function () {
  const STORE_KEY = "statsHiddenColumns";

  // Presets by table ("kind:stat type"). A preset lists the stats it shows (or is a function of a column that says whether it shows);
  // the name columns always stay, and the ones a table lacks are skipped. A table in DEFAULTS starts on that preset instead of showing everything.
  const ON_ICE_PRESETS = {
    "Offense": ["gp", "toi", "gf", "xgf", "cf", "ff", "sogf", "ldsf", "ldgf", "mdsf", "mdgf", "hdsf", "hdgf", "sh_pct", "rebounds_created", "rebound_goals", "rush_attempts", "rush_goals"],
    "Defense": ["gp", "toi", "ga", "xga", "ca", "fa", "soga", "ldsa", "ldga", "mdsa", "mdga", "hdsa", "hdga", "sv_pct", "rebound_attempts_against", "rebound_goals_against", "rush_attempts_against", "rush_goals_against"],
    "Shares": ["gp", "toi", "gf_pct", "gf_pct_rel", "xgf_pct", "xgf_pct_rel", "cf_pct", "cf_pct_rel", "ff_pct", "ff_pct_rel", "sogf_pct", "sogf_pct_rel", "ldsf_pct", "ldsf_pct_rel", "mdsf_pct", "mdsf_pct_rel", "hdsf_pct", "hdsf_pct_rel"],
    "Zone Starts": ["gp", "toi", "oz_starts", "nz_starts", "dz_starts", "ozs_pct", "nzs_pct", "dzs_pct"],
  };
  // The penalty columns by table: totals, then each NHL category's taken, drawn and minutes (a skater never draws a misconduct; a team or line also has bench penalties)
  const penaltyColumns = (categories, withoutDrawn) => ["penalties_taken", "penalties_drawn", "net_pen", "pim", "pim_drawn"].concat(
    categories.flatMap(key => [`${key}_pen`, ...(withoutDrawn.includes(key) ? [] : [`${key}_pen_drawn`]), `${key}_pim`, ...(withoutDrawn.includes(key) ? [] : [`${key}_pim_drawn`])])).concat(["penalty_shots", "penalty_shot_goals"]);
  const SKATER_PENALTIES = ["gp", "toi"].concat(penaltyColumns(["minor", "major", "match", "misconduct", "fighting"], ["misconduct"]));
  const TEAM_PENALTIES = ["gp", "toi"].concat(penaltyColumns(["minor", "major", "match", "misconduct", "fighting", "bench"], []));
  const FACEOFFS = ["gp", "toi", "faceoff_wins", "faceoff_losses", "fo_pct"];
  // Lines have the on-ice stats too, plus the team's other events while they were on the ice
  const LINE_PRESETS = {
    "Offense": ON_ICE_PRESETS.Offense,
    "Defense": [...ON_ICE_PRESETS.Defense, "blocks", "hits", "hits_taken", "takeaways", "giveaways"],
    "Shares": ON_ICE_PRESETS.Shares,
    "Zone Starts": ON_ICE_PRESETS["Zone Starts"],
    "Penalties": TEAM_PENALTIES,
    "Faceoffs": FACEOFFS,
  };
  const SKATER_WAR_ADVANCED = ["gp", "toi", "gar", "war"].concat(
    ["5v5", "5v4", "4v5", "oes", "opp", "opk"].flatMap(state => [`war_off_${state}`, `war_def_${state}`, `war_fin_${state}`, `war_pen_${state}`]));
  const WAR_PRESETS = {
    "skaters:war": {
      "Basic": ["gp", "toi", "gar", "war", "war_es_offense", "war_es_defense", "war_pp_offense", "war_pp_defense", "war_pk_offense", "war_pk_defense", "war_finishing", "war_penalties"],
      "Advanced": SKATER_WAR_ADVANCED,
    },
    "goalies:war": {
      "Basic": ["gp", "toi", "gar", "war", "war_es", "war_pk", "war_pp"],
      "Advanced": ["gp", "toi", "gar", "war", "war_5v5", "war_oes", "war_4v5", "war_opk", "war_5v4", "war_opp"],
    },
  };
  const PRESETS = {
    "skaters:individual": {
      "Basic": ["gp", "toi", "goals", "assists", "points", "shots", "blocks", "hits", "pim"],
      "Offense": ["gp", "toi", "goals", "assists", "assists_primary", "assists_secondary", "points", "primary_points", "ipp", "shots", "sh_pct", "xg", "gax", "cf", "ff", "lds", "mds", "hds", "rebounds_created", "rebound_shots", "rebound_goals", "rush_attempts", "rush_goals"],
      "Defense": ["gp", "toi", "blocks", "hits", "hits_taken", "takeaways", "giveaways"],
      "Penalties": SKATER_PENALTIES,
      "Faceoffs": FACEOFFS,
    },
    "standings:table": {
      "Basic": ["gp", "w", "l", "otl", "points", "point_pct", "rw", "row", "gf", "ga", "diff", "pp_pct", "pk_pct", "home", "away"],
    },
    "standings:history": {
      "Record": ["gp", "w", "l", "otl", "points", "point_pct", "home", "away"],
      "Goals": ["gp", "gf", "ga", "diff", "pp_pct", "pk_pct"],
      "Ranks": ["division", "gp", "points", "division_rank", "conference_rank", "league_rank"],
    },
    "goalies:record": {
      "Basic": ["gp", "gs", "toi", "w", "l", "otl", "pts_pct", "pts", "so"],
      "Advanced": ["gp", "gs", "toi", "w", "rw", "otw", "sow", "l", "ol", "sol", "all_l", "win_pct"],
    },
    "skaters:on_ice": ON_ICE_PRESETS,
    "lines:individual": LINE_PRESETS,
    ...WAR_PRESETS,
    "skaters:bios": {
      "Player Information": column => column.kind !== "award",
      "Awards": column => column.kind === "award",
    },
    "goalies:bios": {
      "Player Information": column => column.kind !== "award",
      "Awards": column => column.kind === "award",
    },
    "goalies:individual": {
      "Basic": ["gp", "toi", "shots_against", "saves", "goals_against", "sv_pct"],
      "Advanced": ["gp", "toi", "xg_against", "gsax", "rebound_attempts_against", "rebound_xg_against", "rebound_goals_against", "rush_attempts_against", "rush_xg_against", "rush_goals_against"],
      "Danger Zones": ["gp", "toi", "ld_shots_against", "ld_saves", "ld_goals_against", "ld_xg_against", "ld_sv_pct", "md_shots_against", "md_saves", "md_goals_against", "md_xg_against", "md_sv_pct", "hd_shots_against", "hd_saves", "hd_goals_against", "hd_xg_against", "hd_sv_pct", "gsax"],
    },
    "teams:individual": {
      "Offense": ["gp", "toi", "gf", "xgf", "gax", "cf", "ff", "sf", "ldsf", "ldgf", "mdsf", "mdgf", "hdsf", "hdgf", "sh_pct", "rebounds_created", "rebound_goals", "rush_attempts", "rush_goals"],
      "Defense": ["gp", "toi", "ga", "xga", "ca", "fa", "sa", "ldsa", "ldga", "mdsa", "mdga", "hdsa", "hdga", "sv_pct", "rebound_attempts_against", "rebound_goals_against", "rush_attempts_against", "rush_goals_against", "blocks", "hits", "hits_taken", "takeaways", "giveaways"],
      "Shares": ["gp", "toi", "gf_pct", "xgf_pct", "cf_pct", "ff_pct", "sf_pct", "ldsf_pct", "mdsf_pct", "hdsf_pct"],
      "Zone Starts": ["gp", "toi", "oz_starts", "nz_starts", "dz_starts", "ozs_pct", "nzs_pct", "dzs_pct"],
      "Penalties": TEAM_PENALTIES,
      "Faceoffs": FACEOFFS,
    },
  };
  const DEFAULTS = { "standings:table": "Basic", "goalies:record": "Basic", "skaters:war": "Basic", "goalies:war": "Basic", "skaters:bios": "Player Information", "goalies:bios": "Player Information" };

  // The name columns that always stay (the bios' other text columns, like birth country, can be hidden)
  const NAME_FIELDS = ["player", "team", "position_code", "season", "line", "rank"];
  const isName = column => column.kind === "text" && NAME_FIELDS.includes(column.field);

  function readStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (error) { return {}; }
  }
  function writeStore(store) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (error) { /* private windows can refuse storage: the choice just isn't remembered */ }
  }

  /**
   * @param mount the element the Columns button is put before
   * @param container instead of mount: an element the Column Settings button and its panel are added to the end of
   * @param panelContainer an element the panel is added to the end of (the button still goes before mount)
   * @param label function (column) -> the stat's name in the panel
   * @param reset true to put a Reset settings button at the right end of the panel's first row (it forgets the saved column and title choices and reloads the page)
   * @param onChange called after the choice changes, so the table can be redrawn
   */
  function create({ mount, container, panelContainer, label, onChange }) {
    let key = "";
    let storeKey = "";
    let columns = [];            // every column of the table on screen (the name columns included)
    let hidden = new Set();      // the fields hidden for this table

    const wrapper = document.createElement("div");
    wrapper.className = "stats-table-tools";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "stats-columns-button";
    button.textContent = "Column Settings"; // set at once, so the button keeps its size while the table loads
    button.setAttribute("aria-expanded", "false");
    const panel = document.createElement("div");
    panel.className = "stats-columns-panel";
    panel.hidden = true;
    // The abbreviated / full column titles choice sits at the top of the panel
    const titlesBox = StatsTitles.box();
    panel.appendChild(titlesBox);
    wrapper.appendChild(button);
    if (container) {
      container.append(wrapper, panel);
    } else {
      mount.insertAdjacentElement("beforebegin", wrapper);
      // The panel is a section of the page, like Data Settings: it opens in the filters, under the Data Settings section, and pushes the table down
      if (panelContainer) panelContainer.appendChild(panel);
      else wrapper.appendChild(panel);
    }

    const stats = () => columns.filter(column => !isName(column));
    const presets = () => PRESETS[key] || {};

    function updateButton() {
      button.textContent = "Column Settings";
    }

    // Whether a preset shows a column
    const shows = (spec, column) => typeof spec === "function" ? spec(column) : spec.includes(column.field);
    const hiddenBy = spec => stats().filter(column => !shows(spec, column)).map(column => column.field);

    // Every choice is saved (even showing everything), so a table that starts on a preset still remembers a viewer who picked All
    function save() {
      const store = readStore();
      store[storeKey] = [...hidden];
      writeStore(store);
    }

    function setHidden(fields) {
      hidden = new Set(fields);
      save();
      render();
      updateButton();
      onChange();
    }

    function matchesPreset(spec) {
      const expected = new Set(hiddenBy(spec));
      // Columns saved as hidden that this table no longer has (or doesn't have for this season) don't count against a preset
      const present = new Set(stats().map(column => column.field));
      const current = [...hidden].filter(field => present.has(field));
      return expected.size === current.length && current.every(field => expected.has(field));
    }

    function render() {
      panel.textContent = "";
      // Column Presets and Column Titles share one row at the top of the panel, in that order
      const top = document.createElement("div");
      top.className = "stats-columns-top";
      const presetsGroup = document.createElement("div");
      presetsGroup.className = "stats-columns-presets-group";
      panel.appendChild(top);
      top.appendChild(presetsGroup);
      top.appendChild(titlesBox);
      const presetsLabel = document.createElement("span");
      presetsLabel.className = "stats-filter-label stats-columns-heading";
      presetsLabel.textContent = "Column Presets";
      presetsGroup.appendChild(presetsLabel);
      const bar = document.createElement("div");
      bar.className = "stats-columns-presets";
      const addPreset = (name, spec) => {
        const preset = document.createElement("button");
        preset.type = "button";
        preset.className = "stats-columns-preset";
        preset.textContent = name;
        const active = spec ? matchesPreset(spec) : hidden.size === 0;
        preset.classList.toggle("is-active", active);
        preset.addEventListener("click", () => {
          setHidden(spec ? hiddenBy(spec) : []);
        });
        bar.appendChild(preset);
      };
      addPreset("All", null);
      addPreset("None", []);
      Object.entries(presets()).forEach(([name, spec]) => addPreset(name, spec));
      presetsGroup.appendChild(bar);

      const chooserLabel = document.createElement("span");
      chooserLabel.className = "stats-filter-label stats-columns-heading";
      chooserLabel.textContent = "Select Columns";
      panel.appendChild(chooserLabel);
      const list = document.createElement("div");
      list.className = "stats-columns-list";
      stats().forEach(column => {
        const item = document.createElement("label");
        item.className = "stats-toggle-option";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = !hidden.has(column.field);
        input.addEventListener("change", () => {
          if (input.checked) hidden.delete(column.field); else hidden.add(column.field);
          save();
          updateButton();
          panel.querySelectorAll(".stats-columns-preset").forEach(p => p.classList.remove("is-active"));
          onChange();
        });
        const dot = document.createElement("span");
        dot.className = "stats-toggle-dot";
        dot.setAttribute("aria-hidden", "true");
        const text = document.createElement("span");
        text.textContent = label(column);
        item.append(input, dot, text);
        list.appendChild(item);
      });
      panel.appendChild(list);
    }

    function toggle(open) {
      panel.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (open) render();
    }
    button.addEventListener("click", () => toggle(panel.hidden));

    return {
      /** Tick the column titles choice (abbreviated or full). */
      setTitles(mode) {
        titlesBox.querySelectorAll("input").forEach(input => { input.checked = input.value === mode; });
      },
      /** Tell the picker which table is on screen (its key, like "skaters:individual", and its columns). */
      setTable(newKey, newColumns, saveAs) {
        key = newKey;
        storeKey = saveAs || newKey;
        columns = newColumns;
        const saved = readStore()[storeKey];
        const start = DEFAULTS[key] && presets()[DEFAULTS[key]];
        hidden = new Set(saved || (start ? hiddenBy(start) : []));
        updateButton();
        if (!panel.hidden) render();
      },
      /** The columns to draw: the name columns, and the stats that are not hidden. */
      visible: all => all.filter(column => isName(column) || !hidden.has(column.field)),
    };
  }

  return { create };
})();

// Team picker for the stats and dashboards filters: a Teams button opens a section with presets (all, each conference, each division) and a toggle for every team
// The choice is kept in a hidden "team_scope" field in the form, as 'all', 'none', 'conference:East', 'division:Atlantic' or 'teams:BOS,TOR' (older links also use 'team:TOR').
// The section also holds the Aggregate Teams toggle and the choice between showing teams as logos or names.
const StatsTeamPicker = (function () {

  /**
   * @param mount the element the Teams button is put before (or container: an element it is added to the end of)
   * @param panelContainer an element the section is added to the end of, or panelBefore: the element it is put before
   * @param input the form's hidden team_scope field
   * @param config the page's config: scopes (each season's teams, divisions and conferences) and team_names
   * @param aggregate the Aggregate Teams toggle's label, moved into the section (optional)
   * @param onDisplay called when the logos or names choice changes, so the table or plot can be redrawn
   * @param showDisplay false to leave out the Team Display choice (the scatter plot always shows logos)
   */
  function create({ mount, container, panelContainer, panelBefore, input, config, aggregate, onDisplay, showDisplay = true }) {
    // A page with no team scopes (the standings) gets just the Team Display choice
    const scoped = Boolean(input && config.scopes);
    let range = [];     // the seasons the filters cover
    let scope = "all";

    const wrapper = document.createElement("div");
    wrapper.className = "stats-table-tools";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "stats-columns-button stats-teams-button";
    button.textContent = "Team Settings";
    button.setAttribute("aria-expanded", "false");
    wrapper.appendChild(button);
    if (mount) mount.insertAdjacentElement("beforebegin", wrapper);
    else container.appendChild(wrapper);

    const panel = document.createElement("div");
    panel.className = "stats-columns-panel stats-teams-panel";
    panel.hidden = true;
    if (panelContainer) panelContainer.appendChild(panel);
    else if (panelBefore) panelBefore.insertAdjacentElement("beforebegin", panel);
    else wrapper.appendChild(panel);

    const heading = text => {
      const element = document.createElement("span");
      element.className = "stats-filter-label stats-columns-heading";
      element.textContent = text;
      return element;
    };

    // The top row: the presets, the Aggregate Teams toggle, and how teams show, in that order
    const top = document.createElement("div");
    top.className = "stats-columns-top";
    const presetsGroup = document.createElement("div");
    presetsGroup.className = "stats-columns-presets-group";
    const presetsBar = document.createElement("div");
    presetsBar.className = "stats-columns-presets";
    presetsGroup.append(heading("Team Presets"), presetsBar);
    if (scoped) top.appendChild(presetsGroup);
    const displayGroup = document.createElement("div");
    displayGroup.className = "stats-columns-titles";
    displayGroup.innerHTML = '<span class="stats-filter-label" id="team-display-label">Team Display</span>'
      + '<div class="stats-toggle" role="radiogroup" aria-labelledby="team-display-label">'
      + [["logos", "Logos"], ["names", "Names"]].map(([value, text]) =>
        `<label class="stats-toggle-option"><input type="radio" name="team_display" value="${value}"><span class="stats-toggle-dot" aria-hidden="true"></span><span>${text}</span></label>`).join("")
      + "</div>";
    if (aggregate) {
      const aggregateGroup = document.createElement("div");
      aggregateGroup.className = "stats-columns-titles";
      const label = document.createElement("span");
      label.className = "stats-filter-label";
      label.textContent = "Aggregate";
      const toggles = document.createElement("div");
      toggles.className = "stats-toggle";
      toggles.appendChild(aggregate);
      aggregateGroup.append(label, toggles);
      top.appendChild(aggregateGroup);
    }
    if (showDisplay) top.appendChild(displayGroup);
    const list = document.createElement("div");
    list.className = "stats-columns-list";
    if (scoped) {
      panel.append(top, heading("Select Teams"), list);
    } else {
      panel.append(top);
    }

    displayGroup.querySelectorAll("input").forEach(radio => {
      radio.checked = radio.value === StatsTeams.getDisplay();
      radio.addEventListener("change", () => { StatsTeams.setDisplay(radio.value); if (onDisplay) onDisplay(); });
    });

    // What the scope means for the seasons in range
    const inRange = () => range.filter(season => config.scopes[season]);
    const union = lists => [...new Set(lists.flat())];
    const allTeams = () => union(inRange().map(season => config.scopes[season].teams));
    const members = (key, value) => union(inRange().map(season => (config.scopes[season][key] || {})[value] || []));
    function teamsOf(value) {
      if (!value || value === "all") return allTeams();
      if (value === "none") return [];
      const [kind, rest] = [value.split(":")[0], value.slice(value.indexOf(":") + 1)];
      if (kind === "conference") return members("conference_teams", rest);
      if (kind === "division") return members("division_teams", rest);
      return rest.split(",").filter(Boolean); // team or teams
    }
    const nameOf = abbr => config.team_names[abbr] || abbr;
    const sameSet = (a, b) => a.length === b.length && a.every(item => b.includes(item));

    function presets() {
      const found = [["all", "All"], ["none", "None"]];
      const conferences = union(inRange().map(season => config.scopes[season].conferences)).sort();
      conferences.forEach(c => found.push([`conference:${c}`, CONFERENCE_NAMES[c] || c]));
      union(inRange().map(season => config.scopes[season].divisions)).sort().forEach(d => found.push([`division:${d}`, d]));
      return found;
    }

    function commit(value, notify) {
      scope = value;
      input.value = value;
      render();
      if (notify) input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function render() {
      if (!scoped) return;
      const available = allTeams();
      const selected = teamsOf(scope).filter(team => available.includes(team));
      presetsBar.textContent = "";
      presets().forEach(([value, name]) => {
        const preset = document.createElement("button");
        preset.type = "button";
        preset.className = "stats-columns-preset";
        preset.textContent = name;
        preset.classList.toggle("is-active", sameSet(teamsOf(value).filter(team => available.includes(team)), selected));
        preset.addEventListener("click", () => commit(value, true));
        presetsBar.appendChild(preset);
      });
      list.textContent = "";
      available.slice().sort((a, b) => nameOf(a).localeCompare(nameOf(b))).forEach(team => {
        const item = document.createElement("label");
        item.className = "stats-toggle-option";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = selected.includes(team);
        box.addEventListener("change", () => {
          const next = box.checked ? [...selected, team] : selected.filter(other => other !== team);
          commit(!next.length ? "none" : sameSet(next, available) ? "all" : `teams:${next.sort().join(",")}`, true);
        });
        const dot = document.createElement("span");
        dot.className = "stats-toggle-dot";
        dot.setAttribute("aria-hidden", "true");
        const text = document.createElement("span");
        text.textContent = nameOf(team);
        item.append(box, dot, text);
        list.appendChild(item);
      });
    }

    button.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      button.setAttribute("aria-expanded", String(!panel.hidden));
    });

    return {
      /** The seasons the filters cover (a list of season names, like the keys of config.scopes). A scope that no longer fits (a team or division that did not exist in those seasons) is dropped. */
      setRange(seasons) {
        if (!scoped) return;
        range = seasons;
        const available = allTeams();
        if (scope !== "all" && scope !== "none" && !teamsOf(scope).some(team => available.includes(team))) scope = "all";
        input.value = scope;
        render();
      },
      /** Start from a team scope string from the address. */
      setScope(value) {
        if (!scoped) return;
        scope = value || "all";
        input.value = scope;
        render();
      },
    };
  }

  return { create };
})();

// The initials and jersey numbers written over a player's logo on the charts, as picked under Show in Data Settings
const StatsLabels = (function () {
  const loaded = {};

  /** Jersey numbers by player id; lines are made of skaters. Without them only initials can be shown. */
  function load(kind) {
    const who = kind === "goalies" ? "goalies" : "skaters";
    if (!loaded[who]) {
      loaded[who] = fetch(`/api/jersey-numbers/${who}`)
        .then(response => response.ok ? response.json() : Promise.reject(new Error("No jersey numbers")))
        .catch(() => { delete loaded[who]; return {}; });
    }
    return loaded[who];
  }

  const initials = name => String(name).split(/\s+/).filter(Boolean).map(word => word[0].toUpperCase()).join("");
  /** What is ticked under Show, as {initials, numbers}. */
  const choice = form => ({
    initials: Boolean(form.elements.label_initials && form.elements.label_initials.checked),
    numbers: Boolean(form.elements.label_numbers && form.elements.label_numbers.checked),
  });

  /**
   * The label for a player (CM97) or a line (CM97-LD29-VP92), or "" for none.
   * @param names the players' names, in the same order as their ids
   */
  function text(show, names, ids, numbers) {
    const parts = names.map((name, i) =>
      (show.initials ? initials(name) : "") + (show.numbers ? numbers[ids[i]] ?? "" : ""));
    if (!parts.some(Boolean)) return "";
    return parts.map(part => part || "?").join("-");   // a missing number keeps its place in a line
  }

  // The choice is kept in the address as labels=initials, numbers or both (no labels is the default and is left out)
  function save(show, query) {
    const first = show.initials;
    const second = show.numbers;
    if (first || second) query.set("labels", first && second ? "both" : first ? "initials" : "numbers");
  }

  function restore(form, query) {
    const choice = query.get("labels");
    if (!form.elements.label_initials || !["initials", "numbers", "both"].includes(choice)) return;
    form.elements.label_initials.checked = choice !== "numbers";
    form.elements.label_numbers.checked = choice !== "initials";
  }

  return { load, choice, text, save, restore };
})();

// CSV download for the stats tables: a button under the table saves what the table is showing
// Each page says how to read its table (headings, rows, file name); this file builds and saves the CSV.
const StatsDownload = (function () {
  function cell(value) {
    if (value === null || value === undefined) return "";
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function save(headers, rows, filename) {
    const lines = [headers, ...rows].map(row => row.map(cell).join(","));
    // The byte order mark makes Excel read accented names (Jérôme) as UTF-8
    const blob = new Blob(["﻿" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
  }

  /** A file name piece: lower case, letters and digits joined by dashes. */
  function slug(...parts) {
    return parts.filter(Boolean).join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  /**
   * Put a Download CSV button centered under the table.
   * @param tableEl the element the table is drawn in
   * @param read a function returning {headers, rows, filename} for the table as shown now, or null if there is nothing yet
   */
  function attach(tableEl, read) {
    const wrapper = document.createElement("div");
    wrapper.className = "stats-download-row";
    tableEl.insertAdjacentElement("afterend", wrapper);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "stats-download";
    button.textContent = "Download CSV";
    // Off while the table is loading (its spinner is up), so a half-loaded or out-of-date table is never saved
    const update = () => { button.disabled = tableEl.classList.contains("is-loading"); };
    new MutationObserver(update).observe(tableEl, { attributes: true, attributeFilter: ["class"] });
    update();
    button.addEventListener("click", () => {
      if (tableEl.classList.contains("is-loading")) return;
      const data = read();
      if (data && data.rows.length) save(data.headers, data.rows, data.filename);
    });
    wrapper.appendChild(button);

    const note = document.createElement("p");
    note.className = "update-note";
    note.textContent = "All data is updated around 3 AM ET every night.";
    wrapper.appendChild(note);
  }

  return { attach, slug };
})();

// Number and time formatting shared by the tables and dashboards
const StatsFormat = (function () {
  // A value that rounds to zero shows as 0 (never -0.00)
  const formatNumber = (value, digits) =>
    value === null || value === undefined ? "-" : (Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  // Time on ice is stored in minutes and shown as MM:SS (totals can run past 1,000 minutes, so the minutes get commas)
  const formatTime = minutes => {
    if (minutes === null || minutes === undefined) return "-";
    const totalSeconds = Math.round(minutes * 60);
    return `${Math.floor(totalSeconds / 60).toLocaleString()}:${String(totalSeconds % 60).padStart(2, "0")}`;
  };

  // A stat in its own format, the same on every page: column is the server's {field, kind} and rate is the rate on screen
  const formatStat = (column, value, rate) => {
    if (value === null || value === undefined) return "-";
    // GAR and WAR values are small, so rates need more decimals than other stats
    if (column.field === "gar" || column.field.startsWith("war")) return formatNumber(value, rate === "total" ? 2 : 3);
    // Relative shares show their direction (a value that rounds to zero has none)
    if (column.field.endsWith("_pct_rel")) {
      const sign = value >= 0.0005 ? "+" : "";
      const text = sign + formatNumber(value, 3);
      return text;
    }
    if (column.kind === "pct") return formatNumber(value, 3); // shares and percentages are ratios (.523)
    if (column.kind === "time") return formatTime(value);
    if (column.field === "gp" || column.field === "gs") return formatNumber(value, 0);
    if (rate === "total") return formatNumber(value, Number.isInteger(value) ? 0 : 2);
    return formatNumber(value, 2);
  };

  return { formatNumber, formatTime, formatStat };
})();

// Dashboard tabs keep the chosen kind (Skaters / Goalies / Lines / Teams)
// The dashboards' links carry the kind they were drawn with; when the kind is changed on the page (the Skaters / Goalies / Lines / Teams tabs on
// Compare, Season Trends and Event Map), the Go to Stat Tables button and the links to the other dashboards follow it.
(function () {
  const nav = document.querySelector('.stats-segmented[aria-label="Dashboards"]');
  const radios = document.querySelectorAll('input[name="kind"]');
  if (!nav || !radios.length) return;
  const modeLink = document.querySelector('.stats-mode-link a[href^="/stats/"]');

  function sync() {
    const checked = [...radios].find(input => input.checked);
    if (!checked) return;
    const kind = checked.value;
    // The Stat Tables toggle always opens the skater table, whichever category is picked here
    if (modeLink) modeLink.href = "/stats/skaters";
    nav.querySelectorAll("a[data-dash]").forEach(link => {
      const slug = link.dataset.dash;
      // Switching dashboards always starts on Skaters, whichever category is picked here
      link.href = slug === "scatter" ? "/dashboards/scatter/skaters" : `/dashboards/${slug}/skaters`;
    });
  }

  radios.forEach(input => input.addEventListener("change", sync));
  sync();
  // The page's own script applies the kind from a shared link after this runs, so the links are brought up to date once it has
  window.addEventListener("load", sync);
})();

// Switching stat table, dashboard or category starts fresh
// The choices saved in the browser (columns, column titles, logos or names) are forgotten, and the category tabs that would otherwise switch in
// place (Season Trends, Event Map, Compare) load the page again with only the category, so every filter is back to its default.
document.addEventListener("click", event => {
  const tab = event.target.closest(".stats-mode-link a, .stats-tabs a, .stats-tabs label, a[data-dash]");
  if (!tab) return;
  ["statsHiddenColumns", "statsColumnTitles", "statsTeamDisplay"].forEach(key => {
    try { window.localStorage.removeItem(key); } catch (error) { /* blocked storage: nothing was saved */ }
  });
  if (tab.matches("label")) {
    event.preventDefault();
    window.location.href = `${window.location.pathname.split("/").slice(0, 3).join("/")}/${tab.dataset.kind}`;
  }
});

// Reset Settings buttons marked data-reset-page (Compare, Event Map): reload the page at its plain address, so every choice is back to its default
document.querySelectorAll("[data-reset-page]").forEach(button => {
  button.addEventListener("click", () => {
    try { window.localStorage.removeItem("statsTeamDisplay"); } catch (error) { /* blocked storage */ }
    window.location.href = window.location.pathname;
  });
});

// Data Settings buttons marked data-more-page (Compare, Event Map): open and close the panel of filters, which always starts closed
document.querySelectorAll("[data-more-page]").forEach(button => {
  const form = button.closest("form");
  const setMore = open => {
    form.classList.toggle("is-more-open", open);
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", () => setMore(!form.classList.contains("is-more-open")));
});


// Submit Settings: the tables and dashboards reload when this button is pressed (or Enter is pressed in a number box) instead of on every change.
// A change marks the settings as waiting, which fills the button in; loading (from this button or anything else) clears it.
const StatsSubmit = (function () {
  function attach(form, button, submit) {
    let waiting = false;
    const set = value => {
      waiting = value;
      if (!button) return;
      button.classList.toggle("is-pending", value);
      button.setAttribute("aria-disabled", String(!value));
    };
    set(false);
    if (button) button.addEventListener("click", () => { if (waiting) { set(false); submit(); } });
    form.addEventListener("keydown", event => {
      if (event.key === "Enter" && waiting && event.target.matches && event.target.matches('input[type="number"], select')) { event.preventDefault(); set(false); submit(); }
    });
    return { mark: () => set(true), clear: () => set(false), waiting: () => waiting };
  }
  return { attach };
})();

// Column hover: the column under the pointer is shaded in every stats table, as the row under it is
(function () {
  const style = document.createElement("style");
  document.head.appendChild(style);
  let current = null;
  const clear = () => { if (current) { current = null; style.textContent = ""; } };
  document.addEventListener("mouseover", event => {
    const target = event.target instanceof Element ? event.target.closest(".stats-table .tabulator-cell, .stats-table .tabulator-col") : null;
    const field = target && target.getAttribute("tabulator-field");
    if (!field) return clear();
    const table = target.closest(".stats-table");
    const key = `${[...document.querySelectorAll(".stats-table")].indexOf(table)}|${field}`;
    if (key === current) return;
    current = key;
    const id = key.split("|")[0];
    table.dataset.hoverColumn = id;
    const escaped = window.CSS && CSS.escape ? CSS.escape(field) : field.replace(/"/g, '\\"');
    style.textContent = `.stats-table[data-hover-column="${id}"] .tabulator-cell[tabulator-field="${escaped}"] { background-color: var(--bg-page) !important; }`;
  });
  document.addEventListener("mouseout", event => { if (!event.relatedTarget || !event.relatedTarget.closest || !event.relatedTarget.closest(".stats-table")) clear(); });
})();
