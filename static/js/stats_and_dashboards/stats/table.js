// NHL stats dashboard: filters -> /api/skaters (or goalies, teams) -> Tabulator table, redrawn in place with no page reload
(function () {
  const config = JSON.parse(document.getElementById("stats-config").textContent);
  const form = document.getElementById("stats-filters");
  const statusEl = document.getElementById("stats-status");
  const tableEl = document.getElementById("stats-table");
  const selectFields = ["season", "season_end", "team_scope", "line_type", "position", "situation", "stat_type", "rate", "venue", "last_n", "date_from", "date_to"].filter(name => form.elements[name]);
  const units = form.elements.units; // metric or imperial; only changes how the bios show heights and weights
  // One minimum filter: pick games played or time on ice (a fixed choice on pages with no games played), then the number
  const minBy = form.elements.min_by;
  const minValue = form.elements.min_value;
  const minHasChoice = minBy instanceof RadioNodeList; // pages with no games played have a hidden field instead of the toggle
  const searchInput = form.elements.q;
  let suggestNames = []; // the names the search box suggests
  const SEARCH_FIELD = tableEl.dataset.api === "/api/teams" ? "team" : tableEl.dataset.api === "/api/lines" ? "line" : "player";
  // Column headings: abbreviated (GP, xGF) or the full stat names
  let titlesMode = StatsTitles.init(null); // the choice itself is in the Columns panel
  let lastColumns = null;
  let lastRate = "total";
  // The bios always use their abbreviated headings (the full award names are the hover text)
  const shownTitles = () => form.elements.stat_type && form.elements.stat_type.value === "bios" ? "abbreviated" : titlesMode;
  let lastIsBios = false; // whether the table on screen is the bios
  let lastMaxTeams = 1; // the most teams any row on screen has, so the team column can fit all their logos
  const checkFields = ["aggregate_seasons", "aggregate_teams"].filter(name => form.elements[name]);
  const API_URL = tableEl.dataset.api;
  const NOUN = tableEl.dataset.noun;
  const INITIAL_SORT = tableEl.dataset.initialSort;

  // Forwards and defensemen both have skater pages
  const linePlayerPage = "player";
  const seasonStart = form.elements.season;
  const seasonEnd = form.elements.season_end;
  // The lines page shows at most this many seasons at a time (the server enforces the same limit)
  const MAX_SEASONS = tableEl.dataset.api === "/api/lines" ? 5 : Infinity;
  // Grey out the To seasons before the From season (and, on the lines page, past the limit), so an invalid range can't be picked
  const limitSeasonEnd = () => {
    const values = Array.from(seasonStart.options, o => o.value).sort();
    const last = values[Math.min(values.indexOf(seasonStart.value) + MAX_SEASONS - 1, values.length - 1)];
    Array.from(seasonEnd.options).forEach(o => { o.disabled = o.value < seasonStart.value || o.value > last; });
    if (seasonEnd.value > last) seasonEnd.value = last;
  };
  // Changed settings wait for the Submit Settings button before the table reloads
  const settingsSubmit = StatsSubmit.attach(form, document.getElementById("stats-submit-button"), () => load());
  const teamScope = form.elements.team_scope; // a hidden field the Teams picker keeps up to date


  let table = null;
  let columnSignature = "";
  let pendingRequest = null;
  let debounceTimer = null;
  let searchTimer = null;
  let totalRows = 0;

  // The Teams button: the team presets, a toggle for every team, the Aggregate Teams toggle, and whether teams show as logos or names
  const teamPicker = StatsTeamPicker.create({
    mount: document.getElementById("stats-reset-button") || tableEl,
    panelContainer: document.getElementById("stats-panels"),
    input: teamScope,
    config,
    aggregate: document.getElementById("stats-aggregate-teams"),
    onDisplay: () => { if (table && lastColumns) table.setColumns(buildColumns(lastColumns, lastRate)); },
  });
  const updateTeamRange = () => teamPicker.setRange(Object.keys(config.scopes).filter(s => s >= seasonStart.value && s <= seasonEnd.value));

  // The Columns button over the table: which stats show (and the presets), remembered per table in this browser
  const columnPicker = StatsColumns.create({
    mount: document.getElementById("stats-reset-button") || tableEl,
    panelContainer: document.getElementById("stats-panels"),
    label: column => StatsTitles.heading(column, "full"),
    onChange: () => {
      if (!table || !lastColumns) return;
      const keptSort = table.getSorters().map(sorter => ({ column: sorter.field, dir: sorter.dir }));
      table.setColumns(buildColumns(lastColumns, lastRate));
      const shown = columnPicker.visible(lastColumns).map(column => column.field);
      const stillThere = keptSort.filter(sorter => shown.includes(sorter.column));
      if (stillThere.length) table.setSort(stillThere);
      else table.clearSort();
    },
  });

  columnPicker.setTitles(titlesMode);

  // Read the starting filters from the URL so a view can be shared
  const params = new URLSearchParams(window.location.search);
  selectFields.forEach(name => {
    if (params.has(name) && name !== "team_scope") form.elements[name].value = params.get(name);
  });
  // The minimum: the new min_by and min links, or the older min_gp and min_toi ones
  if (params.has("min") && (minHasChoice || params.get("min_by") !== "gp")) minValue.value = params.get("min");
  if (minHasChoice && ["gp", "toi"].includes(params.get("min_by"))) minBy.value = params.get("min_by");
  if (!params.has("min") && (params.has("min_gp") || params.has("min_toi"))) {
    const gp = Number(params.get("min_gp")) || 1;
    const toi = Number(params.get("min_toi")) || 1;
    if (minHasChoice && gp > 1 && toi <= 1) { minBy.value = "gp"; minValue.value = gp; }
    else if (toi > 1 || !minHasChoice) { minBy.value = "toi"; minValue.value = toi; }
  }
  if (params.get("stat_type") === "on_ice" && !params.has("situation") && !form.elements.situation.disabled) form.elements.situation.value = "5v5";
  if (params.has("q")) searchInput.value = params.get("q");
  if (units && params.get("units") === "metric") units.value = "metric";
  checkFields.forEach(name => { if (params.has(name)) form.elements[name].checked = params.get(name) !== "0"; });
  // Older links only name one season; the range then covers just that season
  if (params.has("season") && !params.has("season_end")) seasonEnd.value = seasonStart.value;
  if (seasonEnd.value < seasonStart.value) seasonEnd.value = seasonStart.value;
  limitSeasonEnd();
  updateTeamRange();
  teamPicker.setScope(params.get("team_scope") || "all");

  // Name search: filters the rows already loaded (no new request), ignoring case and accents

  function applySearch() {
    if (!table) return;
    const needle = normalize(searchInput.value.trim());
    if (needle) table.setFilter(data => normalize(data[SEARCH_FIELD]).includes(needle));
    else table.clearFilter();

    const url = new URL(window.location.href);
    if (needle) url.searchParams.set("q", searchInput.value.trim());
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", url);
  }

  function showCount(shown) {
    setStatus("");
  }

  // WAR is estimated for a whole season, so it has no situation split: lock the situation to "All situations"
  const statType = form.elements.stat_type;
  const situation = form.elements.situation;
  let situationBeforeWar = situation.value;
  // The lines page has no stat type and renders its situation already locked (to 5v5), so there is nothing to sync
  const situationFixed = !statType && situation.disabled;

  function syncSituationLock() {
    if (situationFixed) return;
    const isWar = statType && statType.value === "war";
    const isBios = statType && statType.value === "bios";
    const isRecord = statType && statType.value === "record";
    // WAR and bios have no situation: it locks to All Situations
    const locked = isWar || isBios || isRecord;
    if (locked && !situation.disabled) {
      situationBeforeWar = situation.value;
      situation.value = "all";
    } else if (!locked && situation.disabled) {
      situation.value = situationBeforeWar;
    }
    situation.disabled = locked;
    // The height and weight units only apply to bios, which have no rate or aggregation
    const show = (id, visible) => { const field = document.getElementById(id); if (field) field.hidden = !visible; };
    show("stats-situation-field", !locked);
    show("stats-units-field", isBios);
    form.classList.toggle("is-bios", isBios); // the bios' More settings hold only the height and weight units
    show("stats-min-field", !isBios);
    show("stats-titles-field", !isBios);
    show("stats-rate-field", !isBios && !isRecord);   // a record is whole-game wins and losses, so it has no rates
    show("stats-aggregate-field", !isBios);
    show("stats-aggregate-teams", !isBios);
  }
  syncSituationLock();

  // The lines page: Even Strength shows forward lines or defense pairs (the toggle), while Power Play and Penalty Kill are
  // their own kinds of line (five skaters, four skaters), each with its one situation
  // The lines page's table options: 5v5 forward lines (F), 5v5 defense pairs (D), 5v4 PP units and 4v5 PK units; each fixes the situation
  const lineType = form.elements.line_type;
  const lineSituations = { F: "5v5", D: "5v5", PP: "5v4", PK: "4v5" };
  function syncStrength() {
    if (!lineType) return;
    if (!lineSituations[lineType.value]) lineType.value = "F";
    situation.value = lineSituations[lineType.value];
  }
  syncStrength();

  // On phones the filter rows fold away behind a Filters button (the stat type and search stay in view)
  const filtersToggle = document.getElementById("stats-filters-toggle");
  if (filtersToggle) {
    filtersToggle.addEventListener("click", () => {
      const open = form.classList.toggle("is-open");
      filtersToggle.setAttribute("aria-expanded", String(open));
    });
  }

  // The game filters (venue, last games, dates) need a table that has a game-by-game version: not WAR, bios or lines
  const GAME_FIELDS = ["venue", "last_n", "date_from", "date_to"];
  // The game range toggle (all games, a date range, or the last N games) decides which of its fields show and count
  const gameRange = form.elements.game_range;
  const byId = id => document.getElementById(id);
  function syncGameRange() {
    if (!gameRange) return;
    byId("stats-last-n-field").hidden = gameRange.value !== "last";
    byId("stats-date-from-field").hidden = gameRange.value !== "date";
    byId("stats-date-to-field").hidden = gameRange.value !== "date";
  }
  if (gameRange) {
    // A shared link names the range through the fields it fills in
    gameRange.value = params.get("last_n") ? "last" : (params.get("date_from") || params.get("date_to")) ? "date" : "all";
    syncGameRange();
  }
  const gameGroup = document.getElementById("stats-game-filters");
  const gameHint = document.getElementById("stats-game-hint");
  function gameFiltersAvailable() {
    if (!gameGroup) return false;
    const type = statType ? statType.value : "individual";
    if (type === "war" || type === "bios") return false;
    return true;
  }
  function syncGameFilters() {
    if (!gameGroup) return;
    const available = gameFiltersAvailable();
    gameGroup.hidden = !available;
    const type = statType ? statType.value : "individual";
    if (gameHint) gameHint.hidden = available || type === "war" || type === "bios";
  }
  syncGameFilters();

  const minimum = () => Math.max(Number(minValue.value) || 1, 1);

  // On wider screens the data filters (seasons, situation, position, rate, minimum, game range, venue) sit behind a Data Settings button, which
  // always starts closed
  const moreToggle = document.getElementById("stats-more-toggle");
  if (moreToggle) {
    const setMore = open => {
      form.classList.toggle("is-more-open", open);
      moreToggle.setAttribute("aria-expanded", String(open));
    };
    moreToggle.addEventListener("click", () => setMore(!form.classList.contains("is-more-open")));
  }

  // Reset Settings: forget the saved column and title choices and reload the page with no filters in its address, so everything is back to its default
  const resetButton = document.getElementById("stats-reset-button");
  if (resetButton) {
    resetButton.addEventListener("click", () => {
      ["statsHiddenColumns", "statsColumnTitles", "statsTeamDisplay"].forEach(key => { try { window.localStorage.removeItem(key); } catch (error) { /* blocked storage: nothing was saved */ } });
      window.location.href = window.location.pathname;
    });
  }

  function currentQuery() {
    const query = new URLSearchParams();
    selectFields.forEach(name => query.set(name, form.elements[name].value));
    if (!gameFiltersAvailable()) GAME_FIELDS.forEach(name => query.delete(name));
    if (gameRange) {
      if (gameRange.value !== "last") query.delete("last_n");
      if (gameRange.value !== "date") { query.delete("date_from"); query.delete("date_to"); }
    }
    // WAR always loads every WAR column; the Columns button's presets (Basic, Advanced) pick which show
    if (statType && statType.value === "war") query.set("war_view", "all");
    // The API takes both minimums; the one not chosen stays at its floor of 1
    query.set("min_gp", minBy.value === "gp" ? minimum() : 1);
    query.set("min_toi", minBy.value === "toi" ? minimum() : 1);
    checkFields.forEach(name => query.set(name, form.elements[name].checked ? "1" : "0"));
    if (lineType) query.set("line_type", lineType.value);
    return query;
  }

  // Formatting
  const { formatNumber } = StatsFormat;

  // Time on ice is stored in minutes and shown as MM:SS (totals can run past 1,000 minutes, so the minutes get commas)


  // Teams are stored as abbreviations; show full names (joined with " / " when a player's teams are combined)
  const fullTeamNames = abbreviations => abbreviations.split("/").map(t => config.team_names[t] || t).join(" / ");

  // Names link to their own page: skaters, goalies, and teams each have one
  const PAGE_URLS = {
    "/api/skaters": data => `/stats/player/${data.player_id}`,
    "/api/goalies": data => `/stats/goalie/${data.player_id}`,
    "/api/teams": data => `/stats/team/${data.team_abbr}`,
  };

  // Bios: height and weight follow the Units filter (the metric values come with every row)
  const feetAndInches = inches => `${Math.floor(inches / 12)}'${inches % 12}"`;
  const isMetric = () => units && units.value === "metric";

  function formatBioCell(column, value, data) {
    if (value === null || value === undefined || value === "") return "–";
    if (column.field === "height_in") return isMetric() ? (data.height_cm === null ? "–" : `${data.height_cm} cm`) : feetAndInches(value);
    if (column.field === "weight_lb") return isMetric() ? (data.weight_kg === null ? "–" : `${data.weight_kg} kg`) : `${value} lb`;
    if (column.field === "draft_year" || column.field === "age") return String(value); // years, so no thousands separator
    if (column.kind === "number") return Number.isInteger(value) ? value.toLocaleString() : formatNumber(value, 2);
    return value;
  }

  /** The bio columns that aren't plain text (the player and team columns use the same cells as the other tables); null for the rest. */
  function buildBioColumn(column, definition) {
    if (column.field === "draft_team") {
      definition.minWidth = 80;
      definition.hozAlign = "center";
      definition.sorter = "string";
      definition.formatter = cell => cell.getValue() ? StatsTeams.logos(cell.getValue(), config.team_names, true, true) : "–";
      return definition;
    }
    if (column.kind === "award") { // how many times the player won the award, a dash for none
      definition.hozAlign = "right";
      definition.sorter = "number";
      definition.headerSortStartingDir = "desc";
      definition.formatter = cell => cell.getValue() || "–";
      return definition;
    }
    if (column.kind === "number" || column.kind === "date") {
      definition.formatter = cell => formatBioCell(column, cell.getValue(), cell.getData());
      definition.sorterParams = { alignEmptyValues: "bottom" };
      if (column.kind === "number") {
        definition.hozAlign = "right";
        definition.sorter = "number";
        definition.headerSortStartingDir = "desc";
      } else {
        definition.sorter = "string";
      }
      return definition;
    }
    return null;
  }

  const phoneWidth = window.matchMedia("(max-width: 47.99rem)");
  // Turning the phone (or resizing across that width) redraws the columns
  phoneWidth.addEventListener("change", () => { if (table && lastColumns) table.setColumns(buildColumns(lastColumns, lastRate)); });

  function buildColumns(columns, rate) {
    return columnPicker.visible(columns).map((column, index) => {
      // Hovering a heading shows the stat's full name
      const definition = StatsTitles.wrap({ title: StatsTitles.heading(column, shownTitles()), field: column.field }, column, shownTitles());
      if (lastIsBios) {
        const bioColumn = buildBioColumn(column, definition);
        if (bioColumn) return bioColumn;
      }

      if (column.kind === "text") {
        definition.sorter = "string";
        if (index === 0) {
          definition.frozen = true;
          // On a phone the pinned name column is narrower (long names wrap onto two lines) so more stat columns fit beside it
          definition.minWidth = phoneWidth.matches ? 96 : 170;
          if (phoneWidth.matches) definition.maxWidth = 110;
        }
        if (column.field === "team") {
          if (API_URL === "/api/teams") {
            // The teams table shows the team as its logo alone or its full name (as picked in Team Settings), linking to the team's page
            const logosOnly = StatsTeams.getDisplay() === "logos";
            definition.minWidth = logosOnly ? 70 : 200;
            if (logosOnly) definition.hozAlign = "center";
            definition.formatter = cell => {
              const link = document.createElement("a");
              link.className = "team-link";
              link.href = PAGE_URLS[API_URL](cell.getData());
              if (logosOnly) {
                link.setAttribute("aria-label", cell.getValue());
                link.appendChild(StatsTeams.logos(cell.getData().team_abbr, config.team_names));
              } else {
                const name = document.createElement("span");
                name.textContent = cell.getValue();
                link.appendChild(name);
              }
              return link;
            };
            return definition;
          }
          // In the player tables, teams show as little logos (full names are the tooltip, and what the header filter and sort use)
          definition.minWidth = StatsTeams.getDisplay() === "names" ? 170 : 30 + 40 * lastMaxTeams;
          definition.hozAlign = "center";
          definition.formatter = cell => StatsTeams.logos(cell.getData().team_abbr, config.team_names, true, true);
          return definition;
        }

        // A line is its players' names, each linking to that player's page
        if (column.field === "line") {
          // A power play unit has five names, so the cell wraps onto more lines instead of stretching the column
          // On a phone the names are stacked, since a pinned column that wide would cover every stat
          const stacked = phoneWidth.matches;
          definition.minWidth = stacked ? 150 : 300;
          definition.maxWidth = stacked ? 160 : 380;
          definition.formatter = cell => {
            const wrapper = document.createElement("span");
            wrapper.style.whiteSpace = "normal";
            if (stacked) wrapper.style.display = "inline-block";
            const names = cell.getValue().split(" / ");
            const ids = cell.getData().player_ids || [];
            names.forEach((name, i) => {
              if (i) wrapper.appendChild(stacked ? document.createElement("br") : document.createTextNode(" / "));
              const link = document.createElement("a");
              link.href = `/stats/${linePlayerPage}/${ids[i]}`;
              link.textContent = name;
              wrapper.appendChild(link);
            });
            return wrapper;
          };
          return definition;
        }

        const linksHere = column.field === (API_URL === "/api/teams" ? "team" : "player");
        if (PAGE_URLS[API_URL] && linksHere) {
          definition.formatter = cell => {
            const link = document.createElement("a");
            link.href = PAGE_URLS[API_URL](cell.getData());
            link.textContent = cell.getValue();
            return link;
          };
        }
        return definition;
      }

      definition.hozAlign = "right";
      definition.headerSortStartingDir = "desc";
      definition.sorter = "number";
      definition.formatter = cell => StatsFormat.formatStat(column, cell.getValue(), rate);
      return definition;
    });
  }

  // Fetch and draw
  function setStatus(text) {
    statusEl.textContent = text;
  }

  // The data note applies to the seasons with games missing shift data, so it shows only when one of them is in the chosen range
  const dataNote = document.getElementById("stats-data-note");
  const DATA_NOTE_SEASONS = ["2009-2010", "2010-2011", "2013-2014"];
  // The unknown-strength shots are 2009-2010 only and matter only where a situation can be chosen
  const strengthNote = document.getElementById("stats-strength-note");
  function updateDataNote() {
    if (dataNote) dataNote.hidden = !DATA_NOTE_SEASONS.some(season => season >= seasonStart.value && season <= seasonEnd.value);
    if (strengthNote) strengthNote.hidden = !(form.elements.situation && !form.elements.situation.disabled && seasonStart.value <= "2009-2010" && seasonEnd.value >= "2009-2010");
  }

  let requestActive = false; // whether the newest request is still loading
  async function load() {
    settingsSubmit.clear();
    updateDataNote();
    const query = currentQuery();
    const shown = new URLSearchParams(query);
    shown.delete("war_view");
    shown.delete("min_gp");
    shown.delete("min_toi");
    shown.set("min_by", minBy.value);
    shown.set("min", minimum());
    GAME_FIELDS.forEach(name => { if (!query.get(name) || (name === "venue" && query.get(name) === "all")) shown.delete(name); });
    GAME_FIELDS.forEach(name => { if (!shown.get(name) || (name === "venue" && shown.get(name) === "all")) shown.delete(name); });
    if (searchInput.value.trim()) shown.set("q", searchInput.value.trim());
    if (units) shown.set("units", units.value);
    StatsTitles.addToParams(shown, titlesMode);
    window.history.replaceState(null, "", `${window.location.pathname}?${shown}`);
    // On the Teams page, the link to the standings carries the last season chosen
    const standingsLink = document.querySelector('.stats-segmented a[href^="/stats/standings"]');
    if (standingsLink) standingsLink.href = `/stats/standings?season=${seasonEnd.value}`;

    if (pendingRequest) pendingRequest.abort();
    const request = new AbortController();
    pendingRequest = request;
    requestActive = true;
    setStatus("");
    tableEl.classList.add("is-loading");

    try {
      const response = await fetch(`${API_URL}?${query}`, { signal: request.signal });
      const text = await response.text();
      // A newer request has replaced this one while it was loading, so its rows are not drawn
      if (request.signal.aborted) return;
      let payload;
      try {
        payload = JSON.parse(text);
      } catch (error) {
        throw new Error(`The server sent an unexpected response (status ${response.status})`);
      }
      if (!response.ok) {
        // A message the server marks as plain (the line season limit) is shown as it is, not as a failure
        const failure = new Error(payload.error || "Request failed");
        failure.plain = Boolean(payload.plain);
        throw failure;
      }

      payload.rows.forEach(row => {
        row.team_abbr = row.team;
        row.team = fullTeamNames(row.team);
      });
      // The names the search box suggests: the players on the lines page, otherwise the rows' own names
      suggestNames = SEARCH_FIELD === "line" ? payload.rows.flatMap(row => row.line.split(" / ")) : payload.rows.map(row => row[SEARCH_FIELD]);

      const rate = payload.meta.rate;
      lastColumns = payload.columns;
      lastRate = rate;
      lastIsBios = payload.meta.stat_type === "bios";
      lastMaxTeams = Math.max(1, ...payload.rows.map(row => (row.team_abbr || "").split("/").length));
      const signature = payload.columns.map(c => c.field).join(",");
      const pickerKey = `${API_URL.replace("/api/", "")}:${payload.meta.stat_type || "individual"}`;
      columnPicker.setTable(pickerKey, payload.columns);
      const has = field => columnPicker.visible(payload.columns).some(c => c.field === field);
      const isWar = payload.meta.stat_type === "war" && has("war");
      // Bios list players A to Z; the other tables start with the biggest value on top
      const isRecord = payload.meta.stat_type === "record" && has("w");
      const defaultSort = lastIsBios ? "player" : payload.meta.stat_type === "on_ice" && has("gf") ? "gf" : isWar ? "war" : isRecord ? "w" : has(INITIAL_SORT) ? INITIAL_SORT : "toi";
      const defaultDir = lastIsBios ? "asc" : "desc";

      const firstBuild = !table;
      if (firstBuild) {
        table = new Tabulator(tableEl, {
          data: payload.rows,
          columns: buildColumns(payload.columns, rate),
          layout: "fitData",
          height: "70vh",
          placeholder: `No ${NOUN} match these filters`,
          initialSort: [{ column: defaultSort, dir: defaultDir }],
        });
        // Rows can fail to paint when the table is built before the page finishes laying out
        table.on("tableBuilt", () => { table.redraw(true); applySearch(); });
        // The "no rows" message sits in the first column, so it is as wide as that column
        table.on("renderComplete", () => tableEl.style.setProperty("--stats-first-column", `${table.getColumns()[0].getWidth()}px`));
        table.on("dataFiltered", (filters, rows) => showCount(rows.length));
      } else {
        // Rebuild the columns so number formats follow the rate, then swap in the new rows. The sort is kept unless
        // the columns themselves changed (e.g. switching between individual and on-ice stats).
        const shownFields = columnPicker.visible(payload.columns).map(column => column.field);
        const keptSort = table.getSorters().map(sorter => ({ column: sorter.field, dir: sorter.dir })).filter(sorter => shownFields.includes(sorter.column));
        if (signature !== columnSignature) table.clearSort();
        table.setColumns(buildColumns(payload.columns, rate));
        await table.setData(payload.rows);
        // Rebuilding the headings drops the sort arrow, so the sort that was in place is set again
        if (signature !== columnSignature) table.setSort(defaultSort, defaultDir);
        else if (keptSort.length) table.setSort(keptSort);
      }
      columnSignature = signature;

      const gamesNote = document.getElementById("stats-games-note");
      // Only goalies lose a stat (games started) under a game filter, so the note shows for them alone, and only while one is on
      if (gamesNote) gamesNote.hidden = !(payload.meta.game_filter && tableEl.dataset.api.endsWith("/goalies"));
      totalRows = payload.meta.n;
      showCount(firstBuild ? totalRows : table.getDataCount("active"));
    } catch (error) {
      if (error.name === "AbortError") return;
      setStatus(error.plain ? error.message : `Could not load stats: ${error.message}`);
    } finally {
      // Only the newest request takes the spinner away (an older one finishing must not hide the spinner of the one still loading)
      if (pendingRequest === request) { requestActive = false; tableEl.classList.remove("is-loading"); }
    }
  }

  // The download is the rows shown now (search and sort applied), under the headings chosen, with the filters in the file name
  StatsDownload.attach(tableEl, () => {
    if (!table || !lastColumns) return null;
    // Bio heights and weights download as numbers in the unit chosen, with the unit in the heading
    const unit = column => !lastIsBios ? "" : column.field === "height_in" ? (isMetric() ? " (cm)" : " (in)") : column.field === "weight_lb" ? (isMetric() ? " (kg)" : " (lb)") : "";
    const value = (row, column) => !lastIsBios ? row[column.field]
      : column.field === "height_in" ? (isMetric() ? row.height_cm : row.height_in)
      : column.field === "weight_lb" ? (isMetric() ? row.weight_kg : row.weight_lb) : row[column.field];
    const shown = columnPicker.visible(lastColumns);
    const rows = table.getData("active").map(row => shown.map(column => value(row, column)));
    const range = seasonStart.value === seasonEnd.value ? seasonStart.value : `${seasonStart.value}-to-${seasonEnd.value}`;
    const filename = StatsDownload.slug("nhl", NOUN, statType ? statType.value : "", lineType ? lineType.value : "",
      range, lastRate) + ".csv";
    return { headers: shown.map(column => StatsTitles.heading(column, shownTitles()) + unit(column)), rows, filename };
  });

  StatsSuggest.attach(searchInput, () => suggestNames);
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applySearch, 150);
  });

  form.addEventListener("change", event => {
    if (event.target === searchInput) return;
    // The team display choice only redraws the table (the picker does that); the team and column toggles in the sections have no field of their own
    if (event.target.name === "team_display") return;
    if (event.target.closest(".stats-columns-panel") && !["titles", "aggregate_teams"].includes(event.target.name)) return;
    // Only the headings change, so the table is redrawn without a new request
    if (event.target.name === "titles") {
      titlesMode = form.elements.titles.value;
      StatsTitles.save(titlesMode);
      if (table && lastColumns) table.setColumns(buildColumns(lastColumns, lastRate));
      return;
    }
    // Only how heights and weights are shown changes, so the table is redrawn without a new request
    if (event.target.name === "units") {
      const url = new URL(window.location.href);
      url.searchParams.set("units", units.value);
      window.history.replaceState(null, "", url);
      if (table && lastColumns) table.setColumns(buildColumns(lastColumns, lastRate));
      return;
    }
    // Keep the season range valid: the end can't be before the start
    if (event.target === seasonStart && seasonEnd.value < seasonStart.value) seasonEnd.value = seasonStart.value;
    if (event.target === seasonEnd && seasonStart.value > seasonEnd.value) seasonStart.value = seasonEnd.value;
    limitSeasonEnd();
    if (event.target === seasonStart || event.target === seasonEnd) updateTeamRange();
    if (event.target.name === "stat_type") {
      syncSituationLock();
      // Each stat type starts on its own situation: on-ice stats on 5v5, the rest on all situations
      if (!situation.disabled && !situationFixed) situation.value = statType.value === "on_ice" ? "5v5" : "all";
    }
    syncGameFilters();
    if (event.target.name === "game_range") {
      syncGameRange();
      // Switching to All Games drops the other fields; switching to one with nothing filled in yet needs no new request
      if (gameRange.value !== "all" && !(gameRange.value === "last" ? form.elements.last_n.value : form.elements.date_from.value || form.elements.date_to.value)) return;
    }
    if (event.target.name === "line_type") syncStrength();
    // The team choice applies at once; the Data Settings wait for Submit Settings
    if (event.target.name === "team_scope" || event.target.name === "stat_type" || event.target.name === "line_type") { load(); return; }
    settingsSubmit.mark();
  });

  minValue.addEventListener("input", () => settingsSubmit.mark());
  // A minimum below 1 (or left blank) snaps back to 1
  minValue.addEventListener("change", () => { minValue.value = minimum(); });

  const start = () => load();
  if (window.Tabulator) start();
  else window.addEventListener("load", start);
})();
