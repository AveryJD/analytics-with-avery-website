// Navigation: dropdowns (desktop) and hamburger menu (mobile)
const navBar = document.querySelector(".nav-bar");
const navMenuToggle = document.querySelector(".nav-menu-toggle");
const navDropdowns = document.querySelectorAll(".nav-dropdown");

function setNavDropdownOpen(dropdown, open) {
  const toggle = dropdown.querySelector(".nav-dropdown-toggle");
  dropdown.classList.toggle("open", open);
  if (toggle) toggle.setAttribute("aria-expanded", String(open));
}

// Closes every dropdown except the one given (if any)
function closeNavDropdowns(except) {
  navDropdowns.forEach((dropdown) => {
    if (dropdown === except) return;
    setNavDropdownOpen(dropdown, false);
    stopLingering(dropdown);
  });
}

// A hovered menu stays up while the cursor is still in the nav bar, so cutting across the gap between a button and its menu doesn't close it
// however slowly the cursor moves. It closes shortly after the cursor leaves the bar, or at once if the cursor reaches another nav item.
const LINGER_MS = 250;
const lingerTimers = new Map();

function stopLingering(dropdown) {
  clearTimeout(lingerTimers.get(dropdown));
  dropdown.classList.remove("lingering");
}

function setMobileMenuOpen(open) {
  if (!navBar || !navMenuToggle) return;
  navBar.classList.toggle("menu-open", open);
  navMenuToggle.setAttribute("aria-expanded", String(open));
  if (!open) closeNavDropdowns();
}

function closeNavMenus() {
  closeNavDropdowns();
  setMobileMenuOpen(false);
}

navDropdowns.forEach((dropdown) => {
  const toggle = dropdown.querySelector(".nav-dropdown-toggle");
  if (toggle) {
    toggle.addEventListener("click", () => {
      const open = !dropdown.classList.contains("open");
      closeNavDropdowns(dropdown);
      setNavDropdownOpen(dropdown, open);
      dropdown.classList.remove("dismissed");
    });
  }

  // Choosing a link closes the menu (a link to a part of the page you are already on doesn't reload it, and the cursor would keep the menu open)
  dropdown.addEventListener("click", (event) => {
    if (!event.target.closest(".nav-dropdown-menu a")) return;
    closeNavMenus();
    dropdown.classList.add("dismissed");
  });
  dropdown.addEventListener("mouseleave", () => {
    const dismissed = dropdown.classList.contains("dismissed");
    dropdown.classList.remove("dismissed");
    if (dismissed || !window.matchMedia("(min-width: 861px)").matches) return;
    dropdown.classList.add("lingering");
  });

  // On a wide screen, hovering a dropdown closes any other one that was opened by a click, so two menus are never shown over each other
  dropdown.addEventListener("mouseenter", () => {
    stopLingering(dropdown);
    if (window.matchMedia("(min-width: 861px)").matches) closeNavDropdowns(dropdown);
  });
});

if (navBar) {
  navBar.addEventListener("mouseleave", () => {
    navDropdowns.forEach((dropdown) => {
      if (!dropdown.classList.contains("lingering")) return;
      clearTimeout(lingerTimers.get(dropdown));
      lingerTimers.set(dropdown, setTimeout(() => stopLingering(dropdown), LINGER_MS));
    });
  });
  navBar.addEventListener("mouseenter", () => lingerTimers.forEach((timer) => clearTimeout(timer)));
  navBar.querySelectorAll(".site-brand, .nav-controls").forEach((item) => {
    item.addEventListener("mouseenter", () => navDropdowns.forEach(stopLingering));
  });
}

if (navMenuToggle) {
  navMenuToggle.addEventListener("click", () => {
    setMobileMenuOpen(!navBar.classList.contains("menu-open"));
  });
}

// Close menus when clicking outside of the nav
document.addEventListener("click", (event) => {
  if (navBar && !navBar.contains(event.target)) closeNavMenus();
});

// Close menus on Escape
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeNavMenus();
});

// Close menus when the viewport width changes (ignores the height-only resizes mobile browsers fire while scrolling)
let lastViewportWidth = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth !== lastViewportWidth) {
    lastViewportWidth = window.innerWidth;
    closeNavMenus();
  }
});

function getSiteMode() {
  return document.documentElement.classList.contains("dark-mode") ? "dark" : "light";
}

function updatePreviewThemeCards() {
  const isDark = document.documentElement.classList.contains("dark-mode");
  const themedImages = document.querySelectorAll(".preview-theme-card, .cv-image, .download-image, .model-figure-img");

  themedImages.forEach(img => {
    img.src = isDark ? img.dataset.dark : img.dataset.light;
  });
}

// Card pickers: a season's teams and players are fetched once from the site (so the page itself stays small) and shared by every picker on the page
const cardSeasonData = new Map();

function loadCardSeason(kind, season) {
  const key = `${kind}:${season}`;

  if (!cardSeasonData.has(key)) {
    const request = fetch(`/api/card_${kind}?season=${encodeURIComponent(season)}`)
      .then(response => {
        if (!response.ok) throw new Error(`No ${kind} found for ${season}`);
        return response.json();
      })
      .catch(error => {
        cardSeasonData.delete(key);
        throw error;
      });
    cardSeasonData.set(key, request);
  }

  return cardSeasonData.get(key);
}

function addPlaceholderOption(select, text) {
  const opt = document.createElement("option");
  opt.text = text;
  opt.disabled = true;
  opt.selected = true;
  select.add(opt);
}

function setupPlayerFilter(suffix) {
  const season = document.getElementById(`season-${suffix}`);
  const team = document.getElementById(`team-${suffix}`);
  const position = document.getElementById(`position-${suffix}`);
  const player = document.getElementById(`player-${suffix}`);
  const form = document.getElementById(`filter-form-${suffix}`);
  const card = document.getElementById(`card-img-${suffix}`);
  const spinner = document.getElementById(`loading-spinner-${suffix}`);
  const generateBtn = form.querySelector(".generate-button");

  const preload = PRELOAD_CARDS[suffix];

  let seasonData = null; // { teams: {code: name}, players: [[name, team, position], ...] } for the selected season
  let loadCount = 0;

  function fillPlayers() {
    const previousValue = player.value;
    player.innerHTML = "";

    const filtered = seasonData
      ? seasonData.players.filter(([, t, p]) =>
          (!team.value || t === team.value) && (!position.value || p === position.value))
      : [];

    if (filtered.length === 0) {
      addPlaceholderOption(player, "No Players Available");
      return;
    }

    filtered.forEach(([name, t, p]) => {
      const opt = document.createElement("option");
      opt.value = name;
      opt.text = name;
      opt.dataset.season = season.value;
      opt.dataset.team = t;
      opt.dataset.position = p;
      player.add(opt);
    });

    if (previousValue && Array.from(player.options).some(o => o.value === previousValue)) {
      player.value = previousValue;
    }
  }

  function fillTeams() {
    const previousValue = team.value;
    team.innerHTML = "";

    const teams = seasonData
      ? Object.entries(seasonData.teams).sort((a, b) => a[1].localeCompare(b[1]))
      : [];

    if (teams.length === 0) {
      addPlaceholderOption(team, "No Teams Available");
      return;
    }

    teams.forEach(([code, name]) => {
      const opt = document.createElement("option");
      opt.value = code;
      opt.text = name;
      team.add(opt);
    });

    if (previousValue && Array.from(team.options).some(o => o.value === previousValue)) {
      team.value = previousValue;
    }
  }

  // Fetch the selected season's teams and players, then fill both lists. Returns false if a newer season was chosen meanwhile.
  async function loadSeason() {
    const thisLoad = ++loadCount;

    let data = null;
    try {
      data = await loadCardSeason("players", season.value);
    } catch (error) {
      console.error(error);
    }

    if (thisLoad !== loadCount) return false;

    seasonData = data;
    fillTeams();
    fillPlayers();
    return true;
  }

  function updateCardImage() {
    // Hidden pickers (the compare view until it is opened) don't download a card
    if (form.offsetParent === null) return;

    const selected = player.selectedOptions[0];
    if (!selected || selected.disabled) return;

    const mode = getSiteMode();
    const imgSrc = `/player_card_image?season=${selected.dataset.season}&team=${selected.dataset.team}&position=${selected.dataset.position}&player=${encodeURIComponent(selected.value)}&mode=${mode}`;

    // If this exact card is already showing, the browser won't fire a new
    // load event for an unchanged src, so just make sure it's visible.
    if (card.src === new URL(imgSrc, window.location.href).href) {
      if (spinner) spinner.style.display = "none";
      card.style.visibility = "";
      return;
    }

    card.style.visibility = "hidden"; // hidden, not removed, so the frame keeps the old card's size
    if (spinner) spinner.style.display = "flex";

    card.onload = () => {
      if (spinner) spinner.style.display = "none";
      card.style.visibility = "";
    };

    card.onerror = () => {
      if (spinner) spinner.style.display = "none";
      console.error(`Failed to load card image for ${selected.value}`);
    };

    card.src = imgSrc;
  }

  season.addEventListener("change", loadSeason);
  position.addEventListener("change", fillPlayers);
  team.addEventListener("change", fillPlayers);
  generateBtn.addEventListener("click", updateCardImage);

  (async () => {
    if (preload) {
      season.value = preload.season;
      position.value = preload.position;
    }

    if (!(await loadSeason()) || !preload) return;

    team.value = preload.team;
    fillPlayers();

    const preloadOption = Array.from(player.options).find(
      opt =>
        opt.value === preload.player &&
        opt.dataset.season === preload.season &&
        opt.dataset.position === preload.position &&
        opt.dataset.team === preload.team
    );

    if (preloadOption) {
      player.value = preload.player;
      updateCardImage();
    }
  })();

  return { updateCardImage };
}

// Each picker shows the chosen team's card, which flips over to its lineup card
function setupTeamFilter(suffix) {
  const season = document.getElementById(`team-season-${suffix}`);
  const team = document.getElementById(`team-select-${suffix}`);
  const form = document.getElementById(`team-filter-form-${suffix}`);
  const generateBtn = form.querySelector(".generate-button");

  const preload = PRELOAD_TEAM_CARDS[suffix];

  let loadCount = 0;

  // Fetch the selected season's teams and fill the list. Returns false if a newer season was chosen meanwhile.
  async function loadTeams() {
    const thisLoad = ++loadCount;
    const previousValue = team.value;

    let teams = [];
    try {
      teams = (await loadCardSeason("teams", season.value)).teams;
    } catch (error) {
      console.error(error);
    }

    if (thisLoad !== loadCount) return false;

    team.innerHTML = "";

    if (teams.length === 0) {
      addPlaceholderOption(team, "No Teams Available");
      return true;
    }

    teams.forEach(name => {
      const opt = document.createElement("option");
      opt.value = name;
      opt.text = name;
      team.add(opt);
    });

    if (previousValue && teams.includes(previousValue)) {
      team.value = previousValue;
    }
    return true;
  }

  function updateTeamCardImage() {
    // Hidden pickers (the compare view until it is opened) don't download a card
    if (form.offsetParent === null) return;

    const selectedTeam = team.value;
    const selectedSeason = season.value;
    const mode = getSiteMode();

    if (!selectedTeam || !selectedSeason) return;
    if (team.selectedOptions[0] && team.selectedOptions[0].disabled) return;

    const query = `season=${selectedSeason}&team=${encodeURIComponent(selectedTeam)}&mode=${mode}`;

    ["team", "lineup"].forEach(kind => showTeamImage(kind, `/${kind}_card_image?${query}`, selectedTeam));
  }

  function showTeamImage(kind, imgSrc, selectedTeam) {
    const card = document.getElementById(`${kind}-card-img-${suffix}`);
    const spinner = document.getElementById(`${kind}-loading-spinner-${suffix}`);

    // If this exact card is already showing, the browser won't fire a new
    // load event for an unchanged src, so just make sure it's visible.
    if (card.src === new URL(imgSrc, window.location.href).href) {
      if (spinner) spinner.style.display = "none";
      card.style.visibility = "";
      return;
    }

    card.style.visibility = "hidden"; // hidden, not removed, so the frame keeps the old card's size
    if (spinner) spinner.style.display = "flex";

    card.onload = () => {
      if (spinner) spinner.style.display = "none";
      card.style.visibility = "";
    };

    card.onerror = () => {
      if (spinner) spinner.style.display = "none";
      console.error(`Failed to load ${kind} card image for ${selectedTeam}`);
    };

    card.src = imgSrc;
  }

  const flip = document.getElementById(`team-card-flip-${suffix}`);

  function setFlipped(flipped) {
    flip.classList.toggle("flipped", flipped);
    flip.setAttribute("aria-pressed", String(flipped));
  }

  flip.addEventListener("click", () => setFlipped(!flip.classList.contains("flipped")));
  flip.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    flip.click();
  });

  season.addEventListener("change", loadTeams);
  generateBtn.addEventListener("click", () => {
    setFlipped(false);   // a newly chosen team starts on its team card
    updateTeamCardImage();
  });

  (async () => {
    if (preload) season.value = preload.season;

    if (!(await loadTeams()) || !preload) return;

    if (Array.from(team.options).some(o => o.value === preload.team)) {
      team.value = preload.team;
      updateTeamCardImage();
    }
  })();

  return { updateTeamCardImage };
}

const PRELOAD_CARDS = {
  0: { season: "2026-2027", position: "F", team: "EDM", player: "Connor McDavid" },
  1: { season: "2026-2027", position: "D", team: "COL", player: "Cale Makar" },
  2: { season: "2026-2027", position: "D", team: "MIN", player: "Quinn Hughes" }
};

const PRELOAD_TEAM_CARDS = {
  0: { season: "2026-2027", team: "Carolina Hurricanes" },
  1: { season: "2026-2027", team: "Toronto Maple Leafs" },
  2: { season: "2026-2027", team: "Montreal Canadiens" }
};

// Toggle between the single-card view and the compare-cards view on a
// card page using a pair of buttons marked with data-view="single"/"compare".
// onChange, if given, runs after every switch.
function setupViewToggle(toggleId, singleId, compareId, onChange) {
  const toggle = document.getElementById(toggleId);
  const singleView = document.getElementById(singleId);
  const compareView = document.getElementById(compareId);
  if (!toggle || !singleView || !compareView) return;

  const buttons = Array.from(toggle.querySelectorAll("button"));

  function setView(view) {
    singleView.style.display = view === "single" ? "" : "none";
    compareView.style.display = view === "compare" ? "" : "none";
    buttons.forEach(btn => btn.classList.toggle("active", btn.dataset.view === view));
    if (typeof onChange === "function") onChange();
  }

  buttons.forEach(btn => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  setView("single");
}

// Schedule GA page: swap the calendar image between the full league view and each team's individual schedule. 
// File names and alt text are derived directly from the selected option, so this needs no page-specific data.
function setupScheduleFilter() {
  const select = document.getElementById("schedule-select");
  const img = document.getElementById("schedule-calendar-img");
  if (!select || !img) return;

  select.addEventListener("change", () => {
    const selected = select.selectedOptions[0];
    if (!selected) return;

    const value = selected.value;
    const isLeague = value === "league";
    const fileTeam = isLeague ? "entire" : value.toLowerCase();

    img.src = `/static/assets/projects/schedule_ga/calendars/${fileTeam}_schedule.webp`;
    img.alt = isLeague
      ? "Entire 2026-2027 NHL season schedule generated by the genetic algorithm"
      : `${selected.textContent.trim()} 2026-2027 season schedule generated by the genetic algorithm`;
  });
}

const playerFilters = [];
["0", "1", "2"].forEach(suffix => {
  if (document.getElementById(`filter-form-${suffix}`)) {
    playerFilters.push(setupPlayerFilter(suffix));
  }
});

const teamFilters = [];
["0", "1", "2"].forEach(suffix => {
  if (document.getElementById(`team-filter-form-${suffix}`)) {
    teamFilters.push(setupTeamFilter(suffix));
  }
});

// Opening the compare view loads its cards (they are not downloaded while it is hidden)
setupViewToggle("player-view-toggle", "player-single-view", "player-compare-view", () => playerFilters.forEach(filter => filter.updateCardImage()));
setupViewToggle("team-view-toggle", "team-single-view", "team-compare-view", () => teamFilters.forEach(filter => filter.updateTeamCardImage()));

setupScheduleFilter();

document.addEventListener("DOMContentLoaded", () => {
  const toggleBtn = document.getElementById("theme-toggle");

  function refreshVisibleCards() {
    playerFilters.forEach(filter => {
      filter.updateCardImage();
    });

    teamFilters.forEach(filter => {
      filter.updateTeamCardImage();
    });
  }

  function setTheme(theme) {
    document.documentElement.classList.toggle("dark-mode", theme === "dark");
    localStorage.setItem("theme", theme);

    if (toggleBtn) {
      toggleBtn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
    }

    updatePreviewThemeCards();
  }

  const savedTheme = localStorage.getItem("theme");
  setTheme(savedTheme ? savedTheme : "dark");

  refreshVisibleCards();

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      const isDark = document.documentElement.classList.contains("dark-mode");
      setTheme(isDark ? "light" : "dark");
      refreshVisibleCards();
    });
  }
});

// Methodologies page: open whatever a link points to (page load, hash change, or in-page link)
// Handles a whole section (e.g. #war-model) or a single glossary term (e.g. #term-gsax), which lives inside
// the glossary section and one of its group dropdowns.
function openModelWriteup(hash) {
  if (!hash || hash.length < 2) return;
  let target = null;
  try {
    target = document.querySelector(hash);
  } catch (e) {
    return;
  }
  if (!target) return;

  let opened = false;
  const openDetails = (details) => {
    if (!details.open) {
      details.open = true;
      opened = true;
    }
  };

  const own = target.querySelector(":scope > details.model-details");
  if (own) openDetails(own);
  for (let el = target.parentElement; el; el = el.parentElement) {
    if (el.tagName === "DETAILS") openDetails(el);
  }

  // The browser's own jump happened while the target was hidden, so scroll again now that it's open
  if (opened) target.scrollIntoView({ block: "start" });
}

openModelWriteup(window.location.hash);
window.addEventListener("hashchange", () => openModelWriteup(window.location.hash));
document.addEventListener("click", (event) => {
  const link = event.target.closest('a[href^="#"]');
  if (link) openModelWriteup(link.getAttribute("href"));
});

// Glossary search: filter terms, open the groups that have matches, and restore the groups afterward
(function setupGlossarySearch() {
  const input = document.getElementById("glossary-search");
  if (!input) return;

  const groups = Array.from(document.querySelectorAll(".glossary-group"));
  const emptyMessage = document.getElementById("glossary-empty");
  let savedOpenStates = null;

  function normalize(text) {
    return text.toLowerCase().replace(/\s+/g, " ");
  }

  input.addEventListener("input", () => {
    const query = normalize(input.value.trim());

    if (!query) {
      groups.forEach((group, i) => {
        group.hidden = false;
        group.querySelectorAll(".glossary-term").forEach(term => { term.hidden = false; });
        if (savedOpenStates) group.open = savedOpenStates[i];
      });
      savedOpenStates = null;
      if (emptyMessage) emptyMessage.hidden = true;
      return;
    }

    if (!savedOpenStates) savedOpenStates = groups.map(group => group.open);

    let anyMatch = false;
    groups.forEach(group => {
      let groupMatches = 0;
      group.querySelectorAll(".glossary-term").forEach(term => {
        const matches = normalize(term.textContent).includes(query);
        term.hidden = !matches;
        if (matches) groupMatches += 1;
      });
      group.hidden = groupMatches === 0;
      group.open = groupMatches > 0;
      if (groupMatches > 0) anyMatch = true;
    });
    if (emptyMessage) emptyMessage.hidden = anyMatch;
  });
})();

// Toggles on the Methodologies page (e.g. AUC / Log Loss / Calibration): one panel visible at a time
document.querySelectorAll("[data-tabs]").forEach((group) => {
  const tabs = Array.from(group.querySelectorAll('[role="tab"]'));
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));

  function select(index) {
    tabs.forEach((tab, i) => {
      const selected = i === index;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (panels[i]) panels[i].hidden = !selected;
    });
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(i));
    tab.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const next = (i + step + tabs.length) % tabs.length;
      select(next);
      tabs[next].focus();
      event.preventDefault();
    });
  });
});
