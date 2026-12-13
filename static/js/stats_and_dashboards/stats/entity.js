// Skater, goalie, and team pages: all-seasons table and (teams) each season's roster; the tables are the same sortable Tabulator tables as the main stats pages
(function () {
  const page = document.getElementById("stats-player");
  const kind = page.dataset.kind; // "player", "goalie", or "team"
  const entityId = page.dataset.entityId;
  const teamNames = JSON.parse(document.getElementById("stats-team-names").textContent);
  const form = document.getElementById("player-filters"); // the season table's filters
  const seasonTableEl = document.getElementById("player-season-table");

  const initialParams = new URLSearchParams(window.location.search);
  // Skaters and goalies switch between individual, on-ice and WAR stats (teams have only the one kind)
  const statTypeInputs = document.querySelectorAll('#player-stat-type input[name="stat_type"]');
  const statTypes = [...statTypeInputs].map(input => input.value);
  let statType = statTypes.includes(initialParams.get("stat_type")) ? initialParams.get("stat_type") : "individual";
  statTypeInputs.forEach(input => { input.checked = input.value === statType; });
  const situationField = document.getElementById("player-situation-field");
  let tableHistory = null;

  // Column headings: abbreviated (GP, xGF) or the full stat names
  let titlesMode = StatsTitles.init(null);

  // One Column Settings button per set of columns
  const pickers = [];
  function makePicker(name, onChange) {
    const panels = document.getElementById(`${name}-panels`);
    const picker = StatsColumns.create({
      mount: document.getElementById(`${name}-tools`),
      panelContainer: panels,
      label: column => StatsTitles.heading(column, "full"),
      onChange,
    });
    picker.setTitles(titlesMode);
    panels.addEventListener("change", event => { if (event.target.name === "titles") changeTitles(event.target.value); });
    pickers.push(picker);
    return picker;
  }


  async function getJson(url) {
    const response = await fetch(url);
    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      throw new Error(`The server sent an unexpected response (status ${response.status})`);
    }
    if (!response.ok) throw new Error(payload.error || "Request failed");
    return payload;
  }

  // The site's loading spinner over a table while its stats load
  const setLoading = (element, loading) => element.classList.toggle("is-loading", loading);
  // Every table on the page shows it from the start, since the tables are drawn only once the table library and the stats arrive
  document.querySelectorAll(".stats-entity-table").forEach(element => setLoading(element, true));

  // The site's theme: the embedding site defines getSiteMode; the standalone app only sets a class on the page
  // Tables: one Tabulator table per element, drawn in place when the data, the columns or the headings change
  class StatsTableView {
    constructor(element, placeholder) {
      this.element = element;
      this.placeholder = placeholder;
      this.table = null;
      this.ready = null;
    }

    /**
     * Show rows under columns. `sort` ({field, dir}) is applied when given; without it the sort already on the table stays
     * (and a table that has none yet keeps the rows in the order they came).
     */
    async show(columns, rows, sort) {
      if (!this.table) {
        this.table = new Tabulator(this.element, {
          data: rows, columns, layout: "fitData", placeholder: this.placeholder,
          initialSort: sort ? [{ column: sort.field, dir: sort.dir }] : [],
        });
        this.ready = new Promise(resolve => this.table.on("tableBuilt", () => { this.table.redraw(true); resolve(); }));
        return this.ready;
      }
      await this.ready;
      const kept = this.table.getSorters().map(sorter => ({ column: sorter.field, dir: sorter.dir }))
        .filter(sorter => columns.some(c => c.field === sorter.column));
      this.table.setColumns(columns);
      await this.table.setData(rows);
      if (sort) this.table.setSort(sort.field, sort.dir);
      else if (kept.length) this.table.setSort(kept);
    }

    sorters() {
      return this.table ? this.table.getSorters() : [];
    }
  }

  // A number column sorts high to low first and shows the stat's own format; a name column sorts A to Z
  function numberColumn(column, rate, totals) {
    const definition = StatsTitles.wrap({ title: StatsTitles.heading(column, titlesMode), field: column.field }, column, titlesMode);
    definition.hozAlign = "right";
    definition.headerSortStartingDir = "desc";
    definition.sorter = "number";
    definition.formatter = cell => StatsFormat.formatStat(column, cell.getValue(), rate);
    // The career row under the table (the server sums the seasons, so shares and rates are worked out from the sums)
    if (totals) {
      definition.bottomCalc = () => totals[column.field];
      definition.bottomCalcFormatter = cell => cell.getValue() == null ? "–" : StatsFormat.formatStat(column, cell.getValue(), rate);
      // Wide enough for the bold total
      definition.minWidth = String(StatsFormat.formatStat(column, totals[column.field], rate)).length * 9 + 22;
    }
    return definition;
  }

  const teamColumn = () => ({
    title: "Team", field: "team", sorter: "string", hozAlign: "center", minWidth: 100,
    formatter: cell => cell.getValue() ? StatsTeams.logos(cell.getValue(), teamNames, true) : "–",
  });

  // All-seasons table: the season (kept on screen while scrolling), the team's logos, then the stats
  const seasonTable = new StatsTableView(seasonTableEl, "No seasons to show");
  const seasonPicker = makePicker("player", () => { if (tableHistory) fillTable(form.elements.rate.value); });

  // Every team the player played for, oldest season first (a season with several teams is joined like "COL/DAL")
  function careerTeams() {
    const seasons = [...tableHistory.seasons].sort((first, second) => first.season.localeCompare(second.season));
    const teams = [];
    seasons.forEach(row => (row.team || "").split("/").filter(Boolean).forEach(team => { if (!teams.includes(team)) teams.push(team); }));
    return teams.join("/");
  }

  // Room for every team's logo side by side (each is about 34px wide, plus the gap)
  function teamColumnWidth() {
    const width = Math.max(100, careerTeams().split("/").length * 40 + 12);
    return width;
  }

  async function fillTable(rate) {
    const totals = tableHistory.totals;
    const plural = { player: "skaters", goalie: "goalies", team: "teams" }[kind];
    seasonPicker.setTable(`${plural}:${statType}`, tableHistory.columns);
    const definitions = [
      { title: "Season", field: "season", sorter: "string", frozen: true, minWidth: 110, ...(totals ? { bottomCalc: () => "Total" } : {}) },
      { ...teamColumn(), minWidth: teamColumnWidth(), ...(totals ? { bottomCalc: () => careerTeams(), bottomCalcFormatter: cell => cell.getValue() ? StatsTeams.logos(cell.getValue(), teamNames, true) : "" } : {}) },
      ...seasonPicker.visible(tableHistory.columns).map(column => numberColumn(column, rate, totals)),
    ];
    await seasonTable.show(definitions, tableHistory.seasons);
  }

  // Team pages: the team's final standings in every season, newest first
  const standingsEl = document.getElementById("team-standings-table");
  const standings = standingsEl ? (function () {
    const view = new StatsTableView(standingsEl, "No standings to show");
    let payload = null;
    const picker = makePicker("standings", () => { if (payload) view.show(definitions(), payload.rows); });

    function formatStanding(column, value) {
      if (value === null || value === undefined || value === "") return "–";
      if (column.kind === "ratio") return value.toFixed(3).replace(/^0/, "");
      if (column.kind === "diff") return value > 0 ? `+${value}` : String(value);
      return String(value);
    }

    function definitions() {
      return picker.visible(payload.columns).map(column => {
        const definition = StatsTitles.wrap({ title: StatsTitles.heading(column, titlesMode), field: column.field }, column, titlesMode);
        definition.formatter = cell => formatStanding(column, cell.getValue());
        if (column.kind === "text") {
          definition.sorter = "string";
          definition.hozAlign = column.field === "season" ? "left" : "center";
          if (column.field === "season") { definition.frozen = true; definition.minWidth = 110; }
        } else {
          definition.sorter = "number";
          definition.hozAlign = "right";
          // A rank sorts best first; the other numbers highest first
          definition.headerSortStartingDir = column.kind === "rank" ? "asc" : "desc";
        }
        return definition;
      });
    }

    return {
      async load() {
        setLoading(standingsEl, true);
        try {
          payload = await getJson(`/api/team/${encodeURIComponent(entityId)}/standings`);
          picker.setTable("standings:history", payload.columns);
          await view.show(definitions(), payload.rows, { field: "season", dir: "asc" });
        } catch (error) {
          standingsEl.textContent = `Could not load the standings: ${error.message}`;
          view.table = null;
        } finally {
          setLoading(standingsEl, false);
        }
      },
      redraw() { if (payload) view.show(definitions(), payload.rows); },
    };
  })() : null;

  // Team pages: the roster of a chosen season (forwards, defensemen, then goalies); click a heading to sort
  const rosterForm = document.getElementById("roster-filters");
  const roster = rosterForm ? (function () {
    // Every roster table starts on ice time (games played where a stat type has none)
    const startFields = () => ["toi", "gp"];
    const makeTable = name => ({
      name, columns: [], rows: [],
      view: new StatsTableView(document.getElementById(`roster-${name}-table`), `No ${name} played for the team in this season`),
    });
    const tables = { forwards: makeTable("forwards"), defensemen: makeTable("defensemen"), goalies: makeTable("goalies") };
    const typeInputs = document.querySelectorAll('#roster-stat-type input[name="roster_stat_type"]');
    const situationField = document.getElementById("roster-situation-field");
    let rosterType = "individual";
    const rosterPickers = {};
    Object.keys(tables).forEach(name => { rosterPickers[name] = makePicker(`roster-${name}`, () => draw(tables[name], false)); });
    const shownColumns = table => rosterPickers[table.name].visible(table.columns);
    let restartSort = false;
    let request = 0; // a slower, older response never replaces a newer one

    // A player's name links to the player's page and stays on screen while the stats scroll
    function nameColumn(column, goalie, totals) {
      const definition = StatsTitles.wrap({ title: StatsTitles.heading(column, titlesMode), field: column.field }, column, titlesMode);
      definition.sorter = "string";
      definition.frozen = true;
      definition.minWidth = 170;
      definition.formatter = cell => {
        const link = document.createElement("a");
        link.href = `/stats/${goalie ? "goalie" : "player"}/${cell.getData().player_id}`;
        link.textContent = cell.getValue();
        return link;
      };
      if (totals) definition.bottomCalc = () => "Total";
      return definition;
    }

    const definitionsFor = table => {
      const rate = rosterForm.elements.rate.value;
      return shownColumns(table).map(column => {
        if (column.field === "player") return nameColumn(column, table.name === "goalies", table.totals);
        if (column.kind !== "text") return numberColumn(column, rate, table.totals);
        const definition = StatsTitles.wrap({ title: StatsTitles.heading(column, titlesMode), field: column.field, sorter: "string" }, column, titlesMode);
        definition.hozAlign = "center";
        return definition;
      });
    };

    async function draw(table, restart) {
      if (!table.columns.length) return;
      const columns = shownColumns(table);
      const wanted = restart || !table.view.sorters().some(sorter => columns.some(c => c.field === sorter.field));
      const first = startFields(table.name).find(f => columns.some(c => c.field === f));
      const sort = wanted && first ? { field: first, dir: "desc" } : null;
      await table.view.show(definitionsFor(table), table.rows, sort);
    }

    async function load() {
      updateUrl();
      const mine = ++request;
      Object.values(tables).forEach(table => setLoading(table.view.element, true));
      const war = rosterType === "war";
      if (situationField) situationField.hidden = war; // WAR has no situation split
      const query = (which, type) => `/api/${which}?${new URLSearchParams({
        season: rosterForm.elements.season.value, season_end: rosterForm.elements.season.value, team_scope: `team:${entityId}`,
        situation: war ? "all" : rosterForm.elements.situation.value, rate: rosterForm.elements.rate.value, stat_type: type,
        ...(war ? { war_view: "all" } : {}) })}`;
      try {
        // Goalies have no on-ice stats, so they keep their individual ones
        const [skaters, goalies] = await Promise.all([
          getJson(query("skaters", rosterType)), getJson(query("goalies", rosterType === "on_ice" ? "individual" : rosterType))]);
        if (mine !== request) return;
        const keep = c => c.field !== "team"; // the team is the page's own
        tables.forwards.columns = tables.defensemen.columns = skaters.columns.filter(keep);
        // The goalie tables have no position column of their own, so a Pos column (always G) is added after the name like the skaters'
        const goalieColumns = goalies.columns.filter(keep);
        const position = { field: "position_code", kind: "text", name: "Position", title: "Pos" };
        tables.goalies.columns = goalieColumns.some(c => c.field === "position_code")
          ? goalieColumns
          : [...goalieColumns.slice(0, 1), position, ...goalieColumns.slice(1)];
        goalies.rows.forEach(row => { row.position_code = "G"; });
        tables.forwards.rows = skaters.rows.filter(row => row.position_code !== "D");
        tables.defensemen.rows = skaters.rows.filter(row => row.position_code === "D");
        tables.goalies.rows = goalies.rows;
        rosterPickers.forwards.setTable(`skaters:${rosterType}`, tables.forwards.columns);
        rosterPickers.defensemen.setTable(`skaters:${rosterType}`, tables.defensemen.columns, `skaters:${rosterType}:defensemen`);
        rosterPickers.goalies.setTable(`goalies:${rosterType === "on_ice" ? "individual" : rosterType}`, tables.goalies.columns);
        Object.values(tables).forEach(table => { table.totals = ((table.name === "goalies" ? goalies : skaters).totals || {})[table.name]; });
        // A new stat type, or a sort on a stat it lacks, goes back to the table's starting sort
        const restart = restartSort;
        restartSort = false;
        await Promise.all(Object.values(tables).map(table => draw(table, restart)));
      } catch (error) {
        if (mine !== request) return;
        Object.values(tables).forEach(table => { table.view.element.textContent = `Could not load stats: ${error.message}`; table.view.table = null; });
      } finally {
        if (mine === request) Object.values(tables).forEach(table => setLoading(table.view.element, false));
      }
    }

    const params = new URLSearchParams(window.location.search);
    ["situation", "rate"].forEach(name => { if (params.has(`roster_${name}`)) rosterForm.elements[name].value = params.get(`roster_${name}`); });
    if ([...rosterForm.elements.season.options].some(o => o.value === params.get("roster_season"))) rosterForm.elements.season.value = params.get("roster_season");
    if (["individual", "on_ice", "war"].includes(params.get("roster_stat_type"))) rosterType = params.get("roster_stat_type");
    typeInputs.forEach(input => { input.checked = input.value === rosterType; });
    typeInputs.forEach(input => input.addEventListener("change", () => { rosterType = input.value; restartSort = true; load(); }));
    // The stat type buttons are in the same form but already load on their own
    rosterForm.addEventListener("change", event => { if (event.target.name !== "roster_stat_type") load(); });

    return {
      load,
      redraw() { Object.values(tables).forEach(table => { if (table.columns.length) draw(table, false); }); },
      addToUrl(shown) {
        shown.set("roster_season", rosterForm.elements.season.value);
        shown.set("roster_situation", rosterForm.elements.situation.value);
        shown.set("roster_rate", rosterForm.elements.rate.value);
        shown.set("roster_stat_type", rosterType);
      },
    };
  })() : null;

  // Only the headings change, so no new request
  function changeTitles(mode) {
    titlesMode = mode;
    StatsTitles.save(mode);
    pickers.forEach(picker => picker.setTitles(mode));
    if (tableHistory) fillTable(form.elements.rate.value);
    if (roster) roster.redraw();
    if (standings) standings.redraw();
  }

  // The URL keeps every choice (the table's filters, the roster's season and filters) so a view can be shared
  function updateUrl() {
    const shown = new URLSearchParams({ situation: form.elements.situation.value, rate: form.elements.rate.value });
    if (form.elements.aggregate_teams && !form.elements.aggregate_teams.checked) shown.set("aggregate_teams", "0");
    if (statTypes.length > 1) shown.set("stat_type", statType);
    if (roster) roster.addToUrl(shown);
    window.history.replaceState(null, "", `${window.location.pathname}?${StatsTitles.addToParams(shown, titlesMode)}`);
  }

  // Only the all-seasons table has the Aggregate Teams choice
  const historyUrl = filters => {
    const query = new URLSearchParams({ situation: filters.elements.situation.value, rate: filters.elements.rate.value, stat_type: statType });
    if (filters.elements.aggregate_teams && !filters.elements.aggregate_teams.checked) query.set("aggregate_teams", "0");
    return `/api/${kind}/${encodeURIComponent(entityId)}?${query}`;
  };

  // Offer per 82 / per 84 games only for the eras the player's seasons cover; true when the chosen rate had to change (so the data is loaded again)
  function limitRates(filters, history) {
    const seasons = history.seasons.map(row => row.season).sort();
    if (!seasons.length) return false;
    const chosen = filters.elements.rate.value;
    StatsRates.limit(filters.elements.rate, seasons[0], seasons[seasons.length - 1]);
    return filters.elements.rate.value !== chosen;
  }

  let tableRequest = 0; // a slower, older response never turns the spinner off for a newer one
  async function loadTable() {
    updateUrl();
    const mine = ++tableRequest;
    setLoading(seasonTableEl, true);
    try {
      tableHistory = await getJson(historyUrl(form));
      if (limitRates(form, tableHistory)) return await loadTable();
      await fillTable(form.elements.rate.value);
    } catch (error) {
      seasonTableEl.textContent = `Could not load stats: ${error.message}`;
      seasonTable.table = null;
    } finally {
      if (mine === tableRequest) setLoading(seasonTableEl, false);
    }
  }

  ["situation", "rate"].forEach(name => {
    if (initialParams.has(name)) form.elements[name].value = initialParams.get(name);
  });
  if (form.elements.aggregate_teams && initialParams.get("aggregate_teams") === "0") form.elements.aggregate_teams.checked = false;

  // WAR and the record have no situation split, and the record has no rates, so those choices hide for them
  const rateField = document.getElementById("player-rate-field");
  const syncStatType = () => {
    if (situationField) situationField.hidden = statType === "war" || statType === "record";
    if (rateField) rateField.hidden = statType === "record";
  };
  syncStatType();
  statTypeInputs.forEach(input => input.addEventListener("change", () => {
    statType = input.value;
    syncStatType();
    loadTable();
  }));

  // The stat type buttons are in the same form but already load on their own
  form.addEventListener("change", event => { if (event.target.name !== "stat_type") loadTable(); });

  // Tabulator loads with the page (deferred), so the tables wait for it
  const start = () => { loadTable(); if (standings) standings.load(); if (roster) roster.load(); };
  if (window.Tabulator) start();
  else window.addEventListener("load", start);
})();
