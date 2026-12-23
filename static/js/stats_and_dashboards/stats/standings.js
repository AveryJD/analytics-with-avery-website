// Standings: filters -> /api/standings -> Tabulator table, redrawn in place with no page reload
(function () {
  const config = JSON.parse(document.getElementById("stats-config").textContent);
  const form = document.getElementById("standings-filters");
  const statusEl = document.getElementById("stats-status");
  const tableEl = document.getElementById("stats-table");
  const selectFields = ["season", "group_by"];

  let titlesMode = StatsTitles.init(null); // the choice itself is in the Columns panel
  let lastPayload = null;

  const resetButton = document.getElementById("stats-reset-button");

  // How teams show (logos or names) is a setting in the Data and Team Settings section, remembered in this browser
  form.querySelectorAll('input[name="team_display"]').forEach(radio => { radio.checked = radio.value === StatsTeams.getDisplay(); });

  // The Columns button and its panel (column titles, the Basic and Advanced presets, and every column): remembered in this browser
  const columnPicker = StatsColumns.create({
    mount: resetButton,
    panelContainer: document.getElementById("stats-panels"),
    label: column => StatsTitles.heading(column, "full"),
    onChange: () => { if (table && lastPayload) table.setColumns(buildColumns(lastPayload.columns)); },
  });
  columnPicker.setTitles(titlesMode);

  // Data and Team Settings opens the season, grouping and how teams show; it always starts closed
  const moreToggle = document.getElementById("stats-more-toggle");
  const setMore = open => {
    form.classList.toggle("is-more-open", open);
    moreToggle.setAttribute("aria-expanded", String(open));
  };
  moreToggle.addEventListener("click", () => setMore(!form.classList.contains("is-more-open")));

  // Reset Settings: forget the saved column, title and team display choices and reload with no filters in the address
  resetButton.addEventListener("click", () => {
    ["statsHiddenColumns", "statsColumnTitles", "statsTeamDisplay"].forEach(key => { try { window.localStorage.removeItem(key); } catch (error) { /* blocked storage */ } });
    window.location.href = window.location.pathname;
  });

  // Search filters the teams shown (by name or abbreviation)
  const searchInput = form.elements.q;
  const teamMatches = (row, text) => {
    const name = (config.team_names[row.team] || "").toLowerCase();
    return !text || name.includes(text) || String(row.team).toLowerCase().includes(text);
  };
  const applySearch = () => {
    if (!table) return;
    const text = searchInput.value.trim().toLowerCase();
    if (text) table.setFilter(row => teamMatches(row, text)); else table.clearFilter();
  };

  let table = null;
  let pendingRequest = null;

  // Starting filters come from the URL so a view can be shared
  const params = new URLSearchParams(window.location.search);
  selectFields.forEach(name => {
    if (params.has(name)) form.elements[name].value = params.get(name);
  });

  // The conference and wild card views are faded out in the seasons that had no such format (a view the season lacks switches to Division)
  let preferredGroup = form.elements.group_by.value;   // the view picked, which comes back when a season that has it is chosen again
  function applyAvailability() {
    const available = config.availability[form.elements.season.value] || {};
    [...form.elements.group_by.options].forEach(option => {
      option.disabled = (option.value === "conference" || option.value === "wildcard") && available[option.value] === false;
    });
    const wanted = [...form.elements.group_by.options].find(option => option.value === preferredGroup);
    form.elements.group_by.value = wanted && !wanted.disabled ? preferredGroup : "division";
  }
  applyAvailability();

  const currentQuery = () => new URLSearchParams(selectFields.map(name => [name, form.elements[name].value]));

  // Formatting
  function formatCell(column, value) {
    if (value === null || value === undefined || value === "") return "-";
    if (column.kind === "pct") return value.toFixed(3).replace(/^0/, ""); // .634
    if (column.kind === "diff") return value > 0 ? `+${value}` : String(value);
    if (column.kind === "count") return value.toLocaleString();
    return value;
  }

  // The team is the leftmost column, pinned with the grey bar to its right. There is no rank column: the table is in standings order, which is
  // the order of the points column (see pointsSorter), so the order of the rows is the rank
  function buildColumns(columns) {
    const shown = columnPicker.visible(columns).filter(column => column.field !== "rank");
    return shown.map(column => StatsTitles.wrap(buildColumn(column), column, titlesMode));
  }

  // Sorting by points breaks ties the way the NHL does: fewer games played, then more regulation wins, regulation and overtime wins and wins,
  // then the better goal differential and the more goals for (the NHL's head-to-head points between the teams are not in the data, so they are skipped)
  const TIEBREAKERS = [["points", 1], ["gp", -1], ["rw", 1], ["row", 1], ["w", 1], ["diff", 1], ["gf", 1]];
  function pointsSorter(a, b, aRow, bRow) {
    const first = aRow.getData(), second = bRow.getData();
    for (const [field, direction] of TIEBREAKERS) {
      const difference = (Number(first[field]) - Number(second[field])) * direction;
      if (difference) return difference > 0 ? 1 : -1;
    }
    return 0;
  }

  function buildColumn(column) {
    const definition = {
      title: StatsTitles.heading(column, titlesMode),
      field: column.field,
      headerSort: column.field !== "team",
      formatter: cell => formatCell(column, cell.getValue()),
    };

    if (column.field === "team") {
      // Teams show as the logo alone or the full name (Team Settings), linking to the team's page
      const logosOnly = StatsTeams.getDisplay() === "logos";
      definition.minWidth = logosOnly ? 70 : 200;
      definition.frozen = true;
      if (logosOnly) definition.hozAlign = "center";
      definition.formatter = cell => {
        const value = cell.getValue();
        if (!value) return "-";
        const link = document.createElement("a");
        link.className = "team-link";
        link.href = `/stats/team/${value}`;
        if (logosOnly) {
          link.setAttribute("aria-label", config.team_names[value] || value);
          link.appendChild(StatsTeams.logos(value, config.team_names));
        } else {
          const name = document.createElement("span");
          name.textContent = config.team_names[value] || value;
          link.appendChild(name);
        }
        return link;
      };
      return definition;
    }

    if (column.kind === "text") {
      // Records: sort by the wins first, which is the leading number
      definition.sorter = "string";
      definition.hozAlign = "right";
      return definition;
    }

    definition.hozAlign = "right";
    definition.sorter = column.field === "points" ? pointsSorter : "number";
    definition.headerSortStartingDir = column.field === "ga" ? "asc" : "desc";
    return definition;
  }

  // Fetch and draw
  async function load() {
    const query = currentQuery();
    StatsTitles.addToParams(query, titlesMode);
    window.history.replaceState(null, "", `${window.location.pathname}?${query}`);
    // The link to the team stats carries the season chosen
    const statsLink = document.querySelector('.stats-segmented a[href^="/stats/teams"]');
    if (statsLink) statsLink.href = `/stats/teams?season=${form.elements.season.value}&season_end=${form.elements.season.value}`;

    if (pendingRequest) pendingRequest.abort();
    const request = pendingRequest = new AbortController();
    statusEl.textContent = "";
    tableEl.classList.add("is-loading");

    try {
      const response = await fetch(`/api/standings?${query}`, { signal: pendingRequest.signal });
      const text = await response.text();
      let payload;
      try {
        payload = JSON.parse(text);
      } catch (error) {
        throw new Error(`The server sent an unexpected response (status ${response.status})`);
      }
      if (!response.ok) throw new Error(payload.error || "Request failed");

      lastPayload = payload;
      columnPicker.setTable("standings:table", payload.columns);

      // Rows are already in standings order (group, then rank); a single group (the league view) needs no group headings
      const grouped = payload.meta.groups.length > 1;
      const options = {
        data: payload.rows,
        columns: buildColumns(payload.columns),
        layout: "fitData",
        height: "70vh",
        placeholder: "No standings for this season",
        groupBy: grouped ? "group" : false,
        groupValues: grouped ? [payload.meta.groups] : undefined,   // the groups stay in standings order whichever column is sorted
        groupStartOpen: true,
        groupToggleElement: "header",
        groupHeader: value => value, // just the name (Tabulator adds an item count by default)
        // Standings order is the points order, so the points column is sorted when it is shown
        initialSort: payload.columns.some(column => column.field === "points") && columnPicker.visible(payload.columns).some(column => column.field === "points") ? [{ column: "points", dir: "desc" }] : [],
        // The last wild card spot gets a line under it
        rowFormatter: row => { if (row.getData().playoff_line) row.getElement().classList.add("standings-playoff-line"); },
      };

      // The grouping and columns can change with the filters, so the table is rebuilt each time
      if (table) table.destroy();
      table = new Tabulator(tableEl, options);
      table.on("tableBuilt", () => { applySearch(); table.redraw(true); });
      table.on("renderComplete", () => tableEl.style.setProperty("--stats-first-column", `${table.getColumns().filter(column => column.getDefinition().frozen).reduce((sum, column) => sum + column.getWidth(), 0)}px`));
      statusEl.textContent = "";
    } catch (error) {
      if (error.name === "AbortError") return;
      statusEl.textContent = ""; // failures show nothing
    } finally {
      // Only the newest request takes the spinner away
      if (pendingRequest === request) tableEl.classList.remove("is-loading");
    }
  }

  // The download is the standings as shown, with the group (division, conference, wild card) as the first column when there is more than one
  StatsDownload.attach(tableEl, () => {
    if (!table || !lastPayload) return null;
    const grouped = lastPayload.meta.groups.length > 1;
    const columns = columnPicker.visible(lastPayload.columns);
    const headers = columns.map(column => StatsTitles.heading(column, titlesMode));
    // The table lists the rows group by group (in the order the groups come in), each in its current sort
    const order = group => lastPayload.meta.groups.indexOf(group);
    const shown = table.getData("active").map((row, i) => ({ row, i })).sort((a, b) => order(a.row.group) - order(b.row.group) || a.i - b.i).map(item => item.row);
    // Teams download as full names, like the table shows them
    const rows = shown.map(row => columns.map(column => column.field === "team" ? (config.team_names[row.team] || row.team) : row[column.field]));
    if (grouped) {
      headers.unshift("Group");
      shown.forEach((row, i) => rows[i].unshift(row.group));
    }
    const filename = StatsDownload.slug("nhl-standings", form.elements.season.value, form.elements.group_by.value) + ".csv";
    return { headers, rows, filename };
  });

  form.addEventListener("change", event => {
    // The Columns and Team Settings panels' own checkboxes are handled by their pickers
    if (event.target.closest(".stats-columns-panel") && event.target.name !== "titles") return;
    if (event.target === searchInput) return;
    if (event.target.name === "team_display") {
      StatsTeams.setDisplay(event.target.value);
      if (table && lastPayload) table.setColumns(buildColumns(lastPayload.columns));
      return;
    }
    // Only the headings change, so the table is redrawn without a new request
    if (event.target.name === "titles") {
      titlesMode = form.elements.titles.value;
      StatsTitles.save(titlesMode);
      if (table && lastPayload) table.setColumns(buildColumns(lastPayload.columns));
      return;
    }
    if (event.target.name === "group_by") preferredGroup = event.target.value;
    if (event.target.name === "season") applyAvailability();
    load();
  });

  searchInput.addEventListener("input", applySearch);

  const start = () => load();
  if (window.Tabulator) start();
  else window.addEventListener("load", start);
})();
