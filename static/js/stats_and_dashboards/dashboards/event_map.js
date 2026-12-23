// NHL event map: the shots, hits, giveaways, takeaways and penalties of a skater, goalie, line or team on the whole rink
// The rink is drawn to scale (feet) the way the methodology page's rink figures are; the events are dots on a canvas on top of it. Every event is in
// the attacking frame of the team the map is of, so that team always attacks the net on the right (x = 89), and an arrow under the rink says so.
(function () {
  const config = JSON.parse(document.getElementById("shot-config").textContent);
  const form = document.getElementById("shot-filters");
  const statusEl = document.getElementById("shot-status");
  const plotEl = document.getElementById("shot-plot");
  const rinkEl = document.getElementById("shot-rink");
  const canvas = document.getElementById("shot-canvas");
  const tip = document.getElementById("shot-tip");
  const emptyEl = document.getElementById("shot-empty");
  const noteEl = document.getElementById("shot-note");
  const kindInputs = form.querySelectorAll('input[name="kind"]');
  const dashboardBase = window.location.pathname.split("/").slice(0, 3).join("/"); // /dashboards/<name>; the kind follows it
  const pathKind = window.location.pathname.split("/")[3];
  const seasonStart = form.elements.season;
  const seasonEnd = form.elements.season_end;
  // Changed settings (seasons, situation, line type, team) wait for the Submit Settings button before the map reloads
  const settingsSubmit = StatsSubmit.attach(form, document.getElementById("shot-submit-button"), () => { commit(); fillTeams(teamSelect.value); refresh(false); });
  const teamSelect = form.elements.team;
  const entitySelect = form.elements.entity;   // who is mapped when it is a line (skaters and goalies are found with the search box)
  const searchInput = document.getElementById("shot-search");
  const situationSelect = form.elements.situation;
  const lineTypeSelect = form.elements.line_type;   // F and D (5v5 forward lines and defense pairs), PP and PK
  const sideInputs = form.querySelectorAll('input[name="side"]');
  const viewInputs = form.querySelectorAll('input[name="view"]');
  const eventSelect = form.elements.event;
  const resultInputs = () => [...form.querySelectorAll('input[name="result"]')];
  const field = id => document.getElementById(id);
  const checked = inputs => [...inputs].find(input => input.checked).value;

  const filtersToggle = field("shot-filters-toggle");
  filtersToggle.addEventListener("click", () => {
    const open = form.classList.toggle("is-open");
    filtersToggle.setAttribute("aria-expanded", String(open));
  });

  const NET_X = 89;
  const VIEW = { left: -102, right: 102, top: 44, bottom: -54 };   // the feet the plot shows: the whole rink, with room under it for the arrow
  // The non-shot events, as the map's events and what each is called
  const EVENT_NOUNS = { shots: "shots", hits: "hits", possession: "giveaways and takeaways", penalties: "penalties" };
  // The parts of each event the dot toggles switch on and off (the name the data gives it, what the toggle says, and the colour of its dots), in the
  // order they are drawn from the bottom up
  const RESULT_DEFS = {
    shots: [["Goal", "Goals", "--primary-red"], ["Shot", "Shots on Goal", "--primary-blue"], ["Miss", "Missed Shots", "--primary-purple"], ["Block", "Blocked Shots", "--text-muted"]],
    hits: [["Hit", "Hits Given", "--primary-red"], ["Hit Taken", "Hits Taken", "--primary-blue"]],
    possession: [["Giveaway", "Giveaways", "--primary-red"], ["Takeaway", "Takeaways", "--primary-blue"]],
    penalties: [["Penalty", "Penalties Taken", "--primary-red"], ["Penalty Drawn", "Penalties Drawn", "--primary-blue"]],
  };
  const turnedOff = new Set();   // the parts switched off, by name (they stay off when the event or who is mapped changes)
  const eventKey = () => (kind() === "goalies" ? "shots" : eventSelect.value);
  // Shots for and against are a choice only for a team's shots (the other events are always the team's own)
  const sideOf = () => (kind() === "teams" && eventKey() === "shots" ? checked(sideInputs) : "for");
  // A team's shots against, and the shots a goalie faced, are drawn flipped, so they land at the defending end of the rink (the left), as the shots for land at the other
  const flipX = () => Boolean(payload && payload.event === "shots" && payload.meta && (payload.meta.side === "against" || kind() === "goalies"));
  const shotX = row => (flipX() ? -row[0] : row[0]);

  let teamPicked = false;  // whether the team was chosen (or came in the address), so it stops following who is mapped
  let entities = [];       // who can be mapped: { id, name, team, n }
  let entityKey = "";      // what the entities list was loaded for
  let entityId = null;     // the skater, goalie or line chosen
  let payload = null;      // the shots on screen
  let pending = null;
  let fetching = false;   // the newest shots request is still on its way
  let refreshes = 0;
  let debounce = null;
  let screen = [];         // each drawn shot's pixel position, for hovering
  let grid = new Map();
  let hovered = -1;
  let arrowEl = null;      // the arrow under the rink
  let arrowLabelEl = null; // its word: "Attacking", or "Defending" for a team's shots against

  const kind = () => checked(kindInputs);
  const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // The rink, to scale in feet (the numbers are from the NHL rules, as in model_results/rink_diagrams.py)
  function drawRink() {
    const el = (name, attrs, parent) => {
      const node = document.createElementNS(SVG_NS, name);
      Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
      (parent || group).appendChild(node);
      return node;
    };
    rinkEl.innerHTML = "";
    const defs = document.createElementNS(SVG_NS, "defs");
    rinkEl.appendChild(defs);
    const group = document.createElementNS(SVG_NS, "g");
    group.setAttribute("transform", "scale(1 -1)");   // feet with y up, like the figures
    rinkEl.appendChild(group);

    const outline = "M -72 42.5 L 72 42.5 A 28 28 0 0 0 100 14.5 L 100 -14.5 A 28 28 0 0 0 72 -42.5 L -72 -42.5 A 28 28 0 0 0 -100 -14.5 L -100 14.5 A 28 28 0 0 0 -72 42.5 Z";
    const clip = el("clipPath", { id: "shot-rink-clip" }, defs);
    el("path", { d: outline }, clip);
    const line = "var(--text-main)";
    const THIN = 0.3;
    const bar = (x0, y0, x1, y1, width, clipped) => {
      const length = Math.hypot(x1 - x0, y1 - y0);
      const nx = -(y1 - y0) / length * width / 2;
      const ny = (x1 - x0) / length * width / 2;
      const pts = [[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]].map(p => p.join(",")).join(" ");
      el("polygon", { points: pts, fill: line, ...(clipped ? { "clip-path": "url(#shot-rink-clip)" } : {}) });
    };
    const ring = (cx, cy, radius, width) => el("circle", { cx, cy, r: radius, fill: "none", stroke: line, "stroke-width": width });
    const spot = (cx, cy, radius) => el("circle", { cx, cy, r: radius, fill: line });

    const half = Math.acos(4.5 / 6);   // the crease's arc spans this angle either side of straight out from the goal line
    [1, -1].forEach(side => {
      // Goal line, the goalkeeper's restricted area (trapezoid) and the crease
      bar(side * NET_X, -42.5, side * NET_X, 42.5, THIN, true);
      [1, -1].forEach(sign => {
        bar(side * NET_X, sign * 9, side * 100, sign * 14, THIN, true);
        bar(side * NET_X, sign * 4, side * (NET_X - 4.5), sign * 4, THIN, false);
      });
      const centre = side === 1 ? Math.PI : 0;
      const arc = [centre - half, centre + half].map(a => [side * NET_X + 6 * Math.cos(a), 6 * Math.sin(a)]);
      el("path", { d: `M ${arc[0][0]} ${arc[0][1]} A 6 6 0 0 1 ${arc[1][0]} ${arc[1][1]}`, fill: "none", stroke: line, "stroke-width": THIN });
      // The end zone's faceoff circles and spots, with the hash marks at the circles' sides
      [-22, 22].forEach(y => {
        const x = side * (NET_X - 20);
        ring(x, y, 15, THIN);
        spot(x, y, 1);
        [-1.5, 1.5].forEach(dx => [1, -1].forEach(sign => bar(x + dx, y + sign * 15, x + dx, y + sign * 17, THIN, true)));
      });
      // The net, seen from above: open at the goal line, sloping in to a flat back with rounded corners
      const n = value => side * (NET_X + value);
      el("path", {
        d: `M ${n(0)} -3 L ${n(3.22)} -2.2 Q ${n(3.67)} -2.1 ${n(3.67)} -1.3 L ${n(3.67)} 1.3 Q ${n(3.67)} 2.1 ${n(3.22)} 2.2 L ${n(0)} 3 Z`,
        fill: "var(--bg-section)", stroke: "var(--text-main)", "stroke-width": 0.35, "stroke-linejoin": "round",
      });
      // The blue line, and the two neutral-zone spots on this side of the centre
      bar(side * 24.5, -42.5, side * 24.5, 42.5, 1, true);
      [-22, 22].forEach(y => spot(side * 19, y, 1));
    });
    // The red line, the centre circle and the centre spot
    bar(0, -42.5, 0, 42.5, 1, true);
    ring(0, 0, 15, THIN);
    spot(0, 0, 1);
    // The outline last, on top
    el("path", { d: outline, fill: "none", stroke: "var(--text-main)", "stroke-width": 0.45, "stroke-linejoin": "round" });

    // Which way the map is attacking: an arrow under the rink (outside the flipped group, so the text reads the right way up)
    const note = document.createElementNS(SVG_NS, "g");
    rinkEl.appendChild(note);
    const add = (name, attrs, text) => {
      const node = document.createElementNS(SVG_NS, name);
      Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
      if (text !== undefined) node.textContent = text;
      note.appendChild(node);
    };
    // The arrow runs either side of the word, with no box behind it
    // (the arrow's parts are a group of their own, so the arrow can point the other way for a team's shots against)
    arrowEl = document.createElementNS(SVG_NS, "g");
    note.appendChild(arrowEl);
    const addArrow = (name, attrs) => {
      const node = document.createElementNS(SVG_NS, name);
      Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
      arrowEl.appendChild(node);
    };
    addArrow("line", { x1: -40, y1: 49, x2: -14, y2: 49, stroke: "var(--text-main)", "stroke-width": 0.7 });
    addArrow("line", { x1: 14, y1: 49, x2: 36, y2: 49, stroke: "var(--text-main)", "stroke-width": 0.7 });
    addArrow("polygon", { points: "41,49 35,46 35,52", fill: "var(--text-main)" });
    // Written ten times larger and scaled back down: Save Image's library rounds font sizes down to whole numbers, which would
    // shrink a 4.6 unit word, and this way the page never has to be changed for the picture
    add("text", { transform: "translate(0 50.5) scale(0.1)", "text-anchor": "middle", fill: "var(--text-main)", "font-size": 46, "font-weight": 700 }, "Attacking");
    arrowLabelEl = note.lastChild;
  }

  // Heatmap: the events' density, smoothed, in the site's blue, purple and red, clipped to the rink
  const HEAT_BIN = 1;          // feet per cell
  const HEAT_BLUR = 2.0;       // the smoothing, in feet (the standard deviation of the blur)
  const HEAT_COLORS = [[99, 99, 255], [210, 110, 210], [255, 99, 99]];
  // The colour is the same on every map for the same density: every shot adds the same heat, so a map with more shots is hotter. Density (events per
  // square foot, after the smoothing) is put on a log scale so one skater's season and a team's whole history both show a readable range: it runs
  // from nothing to HEAT_TOP events per square foot.
  const HEAT_BASE = 0.1;
  const HEAT_TOP = 10;
  const HEAT_SPAN = Math.log10(1 + HEAT_TOP / HEAT_BASE);

  function blur(values, columns, rows, sigma) {
    const radius = Math.ceil(sigma * 3);
    const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
    const total = kernel.reduce((a, b) => a + b, 0);
    kernel.forEach((v, i) => { kernel[i] = v / total; });
    const pass = (source, horizontal) => {
      const out = new Float32Array(source.length);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          let sum = 0;
          for (let k = -radius; k <= radius; k++) {
            const xx = horizontal ? x + k : x;
            const yy = horizontal ? y : y + k;
            if (xx >= 0 && xx < columns && yy >= 0 && yy < rows) sum += source[yy * columns + xx] * kernel[k + radius];
          }
          out[y * columns + x] = sum;
        }
      }
      return out;
    };
    return pass(pass(values, true), false);
  }

  function drawHeat(context, width, height, rows, visible) {
    const columns = Math.round((VIEW.right - VIEW.left) / HEAT_BIN);
    const lines = Math.round((VIEW.top - VIEW.bottom) / HEAT_BIN);
    const counts = new Float32Array(columns * lines);
    rows.forEach(row => {
      const x = shotX(row);
      if (!isVisible(payload.results[row[2]], visible) || x < VIEW.left || x >= VIEW.right) return;
      const cx = Math.floor((x - VIEW.left) / HEAT_BIN);
      const cy = Math.floor((VIEW.top - row[1]) / HEAT_BIN);
      if (cy >= 0 && cy < lines) counts[cy * columns + cx] += 1;
    });
    const smooth = blur(counts, columns, lines, HEAT_BLUR / HEAT_BIN);
    const small = document.createElement("canvas");
    small.width = columns;
    small.height = lines;
    const image = small.getContext("2d").createImageData(columns, lines);
    for (let i = 0; i < smooth.length; i++) {
      const t = Math.min(1, Math.log10(1 + smooth[i] / HEAT_BASE) / HEAT_SPAN);
      if (t < 0.04) continue;
      const position = t * (HEAT_COLORS.length - 1);
      const lower = Math.min(HEAT_COLORS.length - 2, Math.floor(position));
      const mix = position - lower;
      for (let c = 0; c < 3; c++) image.data[i * 4 + c] = Math.round(HEAT_COLORS[lower][c] * (1 - mix) + HEAT_COLORS[lower + 1][c] * mix);
      image.data[i * 4 + 3] = Math.round(255 * Math.min(0.9, 0.3 + 0.65 * t));
    }
    small.getContext("2d").putImageData(image, 0, 0);

    // Clip to the rink's outline (the same shape the SVG draws), then stretch the cells over it with smoothing
    const scale = width / (VIEW.right - VIEW.left);
    const px = x => toPixelX(x, width);
    const py = y => toPixelY(y, height);
    context.save();
    context.beginPath();
    context.moveTo(px(-72), py(42.5));
    context.lineTo(px(72), py(42.5));
    context.arc(px(72), py(14.5), 28 * scale, -Math.PI / 2, 0, false);
    context.lineTo(px(100), py(-14.5));
    context.arc(px(72), py(-14.5), 28 * scale, 0, Math.PI / 2, false);
    context.lineTo(px(-72), py(-42.5));
    context.arc(px(-72), py(-14.5), 28 * scale, Math.PI / 2, Math.PI, false);
    context.lineTo(px(-100), py(14.5));
    context.arc(px(-72), py(14.5), 28 * scale, Math.PI, Math.PI * 1.5, false);
    context.closePath();
    context.clip();
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(small, 0, 0, width, height);
    context.restore();
  }

  // Canvas: one dot per event
  const toPixelX = (x, width) => ((x - VIEW.left) / (VIEW.right - VIEW.left)) * width;
  const toPixelY = (y, height) => ((VIEW.top - y) / (VIEW.top - VIEW.bottom)) * height;
  // The results drawn: the ones switched on for shots; every other event has just the one kind
  const shown = () => new Set(resultInputs().filter(input => input.checked).map(input => input.value));
  // A goal is also a shot on goal, so with Shots on Goal switched on a goal is drawn (and counted) as one, even when Goals is switched off
  const asShotOnGoal = (result, visible) => payload.event === "shots" && result === "Goal" && visible.has("Shot");
  const isVisible = (result, visible) => visible.has(result) || asShotOnGoal(result, visible);

  function resultColor(result) {
    const part = (RESULT_DEFS[payload ? payload.event : "shots"] || RESULT_DEFS.shots).find(def => def[0] === result);
    return cssVar(part ? part[2] : "--primary-blue");
  }

  const stageEl = plotEl.parentElement;

  function draw() {
    const width = plotEl.clientWidth;
    const height = Math.round(width * (VIEW.top - VIEW.bottom) / (VIEW.right - VIEW.left));
    plotEl.style.height = `${height}px`;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    screen = [];
    grid = new Map();
    // The arrow points toward the end the shots are drawn at: right normally, left for a team's shots against and a goalie's shots faced
    if (arrowEl) arrowEl.setAttribute("transform", flipX() ? "scale(-1 1)" : "");
    // A goalie's map is of the shots they faced, so the goalie is defending the net on the left
    if (arrowLabelEl) arrowLabelEl.textContent = flipX() ? "Defending" : "Attacking";
    // The note under the map: where blocked shots are placed (only while blocked shots are on)
    const notes = [];
    if (shown().has("Block")) notes.push("Blocked shots are placed where they were blocked.");
    noteEl.textContent = notes.join(" ");
    hideTip();
    plotEl.classList.toggle("is-empty", !payload);   // nothing to save until someone's events have arrived
    if (!payload) return;

    const visible = shown();
    const rows = payload.shots;
    if (checked(viewInputs) === "heat") {
      drawHeat(context, width, height, rows, visible);
      return;
    }
    // One dot size for every map: the small one the busiest maps use, so a map looks the same whoever is on it
    const radiusBase = Math.max(2.2, width * 0.003);
    const order = payload.results.slice().reverse();   // for shots, blocked first and goals last
    const cell = 24;
    // The goals are drawn twice when both are on: first as blue shots on goal, then as the larger red goals over them (the order is blocked, missed, shot, goal)
    const passes = [];
    order.forEach(result => {
      if (result === "Goal" && asShotOnGoal("Goal", visible)) passes.push({ result, as: "Shot", under: true });
      if (visible.has(result)) passes.push({ result, as: result, under: false });
    });
    passes.forEach(({ result, as, under }) => {
      const index = payload.results.indexOf(result);
      context.fillStyle = resultColor(as);
      rows.forEach((row, i) => {
        const x = shotX(row);
        if (row[2] !== index || x < VIEW.left || x > VIEW.right) return;
        const px = toPixelX(x, width);
        const py = toPixelY(row[1], height);
        const isGoal = payload.event === "shots" && as === "Goal";
        const radius = isGoal ? radiusBase * 1.35 : radiusBase;
        context.globalAlpha = 0.7;   // see-through, so goals (and shots) in the same spot show up as a deeper colour
        context.beginPath();
        context.arc(px, py, radius, 0, Math.PI * 2);
        context.fill();
        // The hover finds a goal once: by its red dot when that is drawn, else by its blue one
        if (under && visible.has("Goal")) return;
        screen.push({ i, px, py, radius });
        const key = `${Math.floor(px / cell)},${Math.floor(py / cell)}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(screen.length - 1);
      });
    });
    context.globalAlpha = 1;
  }

  // Hover
  function hideTip() {
    tip.hidden = true;
    hovered = -1;
  }

  function nearest(mx, my) {
    const cell = 24;
    const cx = Math.floor(mx / cell);
    const cy = Math.floor(my / cell);
    let best = -1;
    let bestDistance = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        (grid.get(`${cx + dx},${cy + dy}`) || []).forEach(slot => {
          const dot = screen[slot];
          const distance = Math.hypot(dot.px - mx, dot.py - my);
          // Later dots are drawn on top, so they win a tie
          if (distance <= dot.radius + 3 && distance <= bestDistance) { best = slot; bestDistance = distance; }
        });
      }
    }
    return best;
  }

  function showTip(slot, event) {
    const [, , result, player, other, , , detail] = payload.shots[screen[slot].i];
    const name = id => payload.names[String(id)] || "";
    tip.innerHTML = "";
    const add = (text, className) => {
      const span = document.createElement(className === "title" ? "strong" : "span");
      span.textContent = text;
      if (className !== "title") span.className = className;
      tip.appendChild(span);
    };
    const type = payload.event;
    if (type === "shots") {
      // The shooter
      add(name(player) || "Shooter unknown", "title");
      // What the shot was and the goalie it was on (a miss is at the goalie in net, and a block is by the player who blocked it)
      const kindOfShot = payload.results[result];
      if (kindOfShot === "Block") {
        add(other ? "Blocked Shot by" : "Blocked Shot", "dash-tip-team");
        if (other) add(name(other), "dash-tip-goalie");
      } else {
        add({ Goal: "Goal on", Shot: "Shot on", Miss: "Missed Shot on" }[kindOfShot], "dash-tip-team");
        add(other ? name(other) : "Empty Net", "dash-tip-goalie");
      }
      // The model's xG for the shot (a blocked shot has none); for shots, the field that holds an event's detail holds the xG
      if (detail !== null && detail !== undefined) add(`xG: ${detail.toFixed(3)}`, "dash-tip-team");
    } else if (type === "hits") {
      // On a hits taken dot the player the map is of was the one hit, so the two names swap places
      const taken = payload.results[result] === "Hit Taken";
      const hitter = taken ? other : player;
      const hittee = taken ? player : other;
      add(name(hitter) || "Hit", "title");
      if (hittee) { add("Hit on", "dash-tip-team"); add(name(hittee), "dash-tip-goalie"); } else add("Hit", "dash-tip-team");
    } else if (type === "possession") {
      add(name(player) || "Player unknown", "title");
      add(payload.results[result], "dash-tip-team");
    } else {
      // Penalties: the penalized player, the penalty, and who drew it
      const drawnOne = payload.results[result] === "Penalty Drawn";
      const committer = drawnOne ? other : player;
      const drawer = drawnOne ? player : other;
      add(name(committer) || "Penalty", "title");
      add(detail >= 0 ? payload.details[detail] : "Penalty", "dash-tip-team");
      if (drawer) add(`Drawn by ${name(drawer)}`, "dash-tip-goalie");
    }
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

  canvas.addEventListener("mousemove", event => {
    const box = canvas.getBoundingClientRect();
    const slot = nearest(event.clientX - box.left, event.clientY - box.top);
    if (slot < 0) { hideTip(); canvas.style.cursor = "default"; return; }
    canvas.style.cursor = "pointer";
    if (slot !== hovered) { hovered = slot; showTip(slot, event); } else placeTip(event);
  });
  canvas.addEventListener("mouseleave", hideTip);
  canvas.addEventListener("click", event => {
    const box = canvas.getBoundingClientRect();
    const slot = nearest(event.clientX - box.left, event.clientY - box.top);
    if (slot < 0) hideTip(); else { hovered = slot; showTip(slot, event); }
  });

  // The Data Settings the map is drawn with: they are read from the panel when the page opens and on Submit Settings, so changes wait
  let applied = {};
  const commit = () => { applied = { season: seasonStart.value, seasonEnd: seasonEnd.value, situation: situationSelect.value }; };

  // Filters
  function teamsInRange() {
    const inRange = Object.keys(config.scopes).filter(s => s >= applied.season && s <= applied.seasonEnd);
    return [...new Set(inRange.flatMap(s => config.scopes[s].teams))]
      .map(t => ({ t, name: config.team_names[t] || t }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function fillTeams(preferred) {
    const option = (value, label) => `<option value="${value}">${label}</option>`;
    const teams = teamsInRange().map(({ t, name }) => option(t, name));
    teamSelect.innerHTML = teams.join("");
    const available = [...teamSelect.options].map(o => o.value);
    teamSelect.value = available.includes(preferred) ? preferred : available[0];
  }

  // The shot type toggles are coloured like their dots, except on the heatmap, where nothing is coloured by type
  function plain() {
    form.querySelector(".shot-results").classList.toggle("is-heat", checked(viewInputs) === "heat");
  }

  // What shows depends on who is being mapped
  function syncControls() {
    plain();
    const k = kind();
    const lines = k === "lines";
    field("shot-line-type-field").hidden = !lines;
    field("shot-situation-field").hidden = lines;
    // Goalies only have the shots they faced, so the other events are greyed out for them
    [...eventSelect.options].forEach(option => { option.disabled = k === "goalies" && option.value !== "shots"; });
    if (k === "goalies") eventSelect.value = "shots";
    field("shot-side-field").hidden = !(k === "teams" && eventKey() === "shots");
    // Skaters, goalies and lines are found by name (a line by any of its players); teams are picked from the team list
    const byName = k !== "teams";
    field("shot-search-field").hidden = !byName;
    field("shot-team-field").hidden = byName;
    field("shot-entity-field").hidden = true;
    field("shot-entity-label").textContent = "Line";
    searchInput.placeholder = "";
    field("shot-search-label").textContent = k === "goalies" ? "Search a Goalie" : lines ? "Search a Line" : "Search a Skater";
    buildToggles();
  }

  // The dot toggles for the chosen event: one per part of it, in the colour of its dots. Goalies only face shots on goal and goals, so the misses and
  // blocks have nothing to show for them.
  function buildToggles() {
    const defs = RESULT_DEFS[eventKey()].filter(def => kind() !== "goalies" || def[0] === "Goal" || def[0] === "Shot");
    field("shot-result-toggles").replaceChildren(...defs.map(([name, label, color]) => {
      const wrap = document.createElement("label");
      wrap.className = "stats-toggle-option shot-result";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.name = "result";
      box.value = name;
      box.checked = !turnedOff.has(name);
      const dot = document.createElement("span");
      dot.className = "stats-toggle-dot shot-dot";
      dot.style.setProperty("--dot", `var(${color})`);
      dot.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.className = "shot-result-label";
      text.textContent = label;
      wrap.append(box, dot, text);
      return wrap;
    }));
  }

  const lineType = () => lineTypeSelect.value;

  // Who can be mapped
  async function loadEntities() {
    const k = kind();
    const key = [k, applied.season, applied.seasonEnd, k === "lines" ? lineType() : ""].join("|");
    if (key === entityKey) return;
    const query = new URLSearchParams({ kind: k, season: applied.season, season_end: applied.seasonEnd, line_type: lineType(), min_toi: 10 });
    const response = await fetch(`/api/shot-map/entities?${query}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the list");
    entities = data.entities;
    entityKey = key;
  }

  function fillEntities() {
    const k = kind();
    // Lines come with the most ice time first (the order they are listed in), so their shot leader is looked for
    const mostShots = list => (k === "lines" ? list.reduce((top, e) => (!top || e.shots > top.shots ? e : top), null) : list[0]);
    // Until a team is picked, the map starts on the team of who is mapped (or of the one with the most shots), their latest team in the range
    if (!teamPicked && entities.length) {
      const start = entities.find(e => String(e.id) === String(entityId)) || mostShots(entities);
      const own = start.team.split("/").reverse().find(t => [...teamSelect.options].some(o => o.value === t));
      if (own) teamSelect.value = own;
    }
    if (k === "teams") return;
    // Anyone (or any line) in the range can be searched for; the map starts on whoever has the most shots
    if (!entities.some(e => String(e.id) === String(entityId))) entityId = entities.length ? String(mostShots(entities).id) : null;
    const current = entities.find(e => String(e.id) === String(entityId));
    searchInput.value = current ? current.name : "";
    // A line is of its team, which the shots are looked up with
    if (k === "lines" && current) teamSelect.value = current.team;
  }

  function chosenEntity() {
    const k = kind();
    if (k === "teams") return teamSelect.value;
    return entityId;
  }

  // The two title lines Save Image writes over the map: who it is of, then the event, situation and seasons
  function imageTitle() {
    const k = kind();
    const text = select => (select.selectedIndex >= 0 ? select.options[select.selectedIndex].text.trim() : "");
    const who = k === "teams" ? text(teamSelect) : (entities.find(e => String(e.id) === String(entityId)) || {}).name || "";
    let event = text(eventSelect);
    if (eventKey() === "shots" && k === "teams") event = sideOf() === "against" ? "Shots Against" : "Shots For";
    if (k === "goalies") event = "Shots Against";   // a goalie's map is of the shots they faced
    // A line's situation comes with its line type
    const labelOf = (select, value) => ([...select.options].find(o => o.value === value) || {}).textContent?.trim() || "";
    const situation = k === "lines" ? { PP: "5v4", PK: "4v5" }[lineType()] || "5v5" : labelOf(situationSelect, applied.situation);
    const start = labelOf(seasonStart, applied.season);
    const end = labelOf(seasonEnd, applied.seasonEnd);
    return { title: who, subtitle: [event, situation, end && end !== start ? `${start} to ${end}` : start].filter(Boolean).join(" · ") };
  }

  // Loading the shots
  function writeUrl() {
    const shown = new URLSearchParams({ season: applied.season, season_end: applied.seasonEnd });
    if (teamSelect.value) shown.set("team", teamSelect.value);
    if (entityId !== null && kind() !== "teams") shown.set("entity", entityId);
    if (kind() === "lines") shown.set("line_type", lineType());
    else shown.set("situation", applied.situation);
    if (sideOf() !== "for") shown.set("side", sideOf());
    if (checked(viewInputs) === "heat") shown.set("view", "heat");
    if (eventKey() !== "shots") shown.set("event", eventKey());
    if (turnedOff.size) shown.set("off", [...turnedOff].join(","));
    window.history.replaceState(null, "", `${dashboardBase}/${kind()}?${shown}`);
  }

  function describe() {
    if (!payload) return;
    field("shot-legend").hidden = checked(viewInputs) !== "heat";
    plain();
    const counts = payload.meta.counts;
    const noun = EVENT_NOUNS[payload.event];
    resultInputs().forEach(input => {
      const label = input.closest(".shot-result").querySelector(".shot-result-label");
      const def = RESULT_DEFS[payload.event].find(d => d[0] === input.value);
      label.textContent = def ? def[1] : input.value;
    });
    // A goal that is drawn as a shot on goal is counted once, even when Goals is on too
    const visible = shown();
    const total = Object.keys(counts).filter(result => isVisible(result, visible)).reduce((sum, result) => sum + (counts[result] || 0), 0);
    // Only when nothing matches does a line above the rink say so (it no longer says how many there are)
    statusEl.textContent = "";
    emptyEl.hidden = true;
    emptyEl.textContent = "";
  }

  let loadedOnce = false; // the first load has finished (until then an empty map just means the shots are still coming)

  async function loadShots() {
    const k = kind();
    entityId = chosenEntity();
    writeUrl();
    if (entityId === null || entityId === "") {
      if (pending) pending.abort();
      pending = null;
      fetching = false;
      payload = null;
      draw();
      emptyEl.hidden = true;
      statusEl.textContent = !loadedOnce || k === "lines" ? "" : "Pick who to map";
      return;
    }
    if (pending) pending.abort();
    const request = pending = new AbortController();
    emptyEl.hidden = true;
    statusEl.textContent = "";
    plotEl.classList.add("is-loading");
    fetching = true;
    const heading = imageTitle();   // as asked for now: the settings can change before Submit Settings reloads the map
    try {
      const query = new URLSearchParams({ kind: k, entity: entityId, season: applied.season, season_end: applied.seasonEnd, event: eventKey() });
      if (k === "lines") { query.set("line_type", lineType()); query.set("team", teamSelect.value); }
      else query.set("situation", applied.situation);
      if (k === "teams") query.set("side", sideOf());
      const response = await fetch(`/api/event-map?${query}`, { signal: pending.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Request failed");
      payload = data;
      Object.assign(plotEl.dataset, heading);
      describe();
      draw();
    } catch (error) {
      if (error.name === "AbortError") return;
      emptyEl.hidden = true;
      statusEl.textContent = "";
    } finally {
      // Only the newest request takes the spinner away
      if (pending === request) { fetching = false; plotEl.classList.remove("is-loading"); }
    }
  }

  // Everything that changes who is mapped reloads the list first, then the shots
  async function refresh(fromKind) {
    const mine = ++refreshes;
    plotEl.classList.add("is-loading");
    try {
      syncControls();
      if (fromKind || !teamSelect.options.length) fillTeams(teamSelect.value);
      await loadEntities();
      fillEntities();
      loadedOnce = true;
      await loadShots();
    } catch (error) {
      statusEl.textContent = "";
    } finally {
      // A newer change, or shots still on their way, keeps the spinner (and Save Image off)
      if (mine === refreshes && !fetching) plotEl.classList.remove("is-loading");
    }
  }

  // Starting values from the URL
  const params = new URLSearchParams(window.location.search);
  if (pathKind) kindInputs.forEach(input => { input.checked = input.value === pathKind; });
  if (params.has("season") && [...seasonStart.options].some(o => o.value === params.get("season"))) seasonStart.value = params.get("season");
  else seasonStart.value = seasonStart.options[0].value;
  seasonEnd.value = params.has("season_end") && [...seasonEnd.options].some(o => o.value === params.get("season_end")) ? params.get("season_end") : seasonStart.value;
  if (seasonEnd.value < seasonStart.value) seasonEnd.value = seasonStart.value;
  SeasonRange.fit(seasonStart, seasonEnd);
  if (params.has("situation")) situationSelect.value = params.get("situation");
  // The line type is F, D, PP or PK (older links had a strength of es, pp or pk and a line type of F or D)
  const wantedType = ["pp", "pk"].includes(params.get("strength")) ? params.get("strength").toUpperCase() : params.get("line_type");
  if (wantedType && form.querySelector(`input[name="line_type"][value="${wantedType}"]`)) lineTypeSelect.value = wantedType;
  if (params.has("event") && [...eventSelect.options].some(o => o.value === params.get("event"))) eventSelect.value = params.get("event");
  if (params.has("view")) viewInputs.forEach(input => { input.checked = input.value === params.get("view"); });
  if (params.has("side")) sideInputs.forEach(input => { input.checked = input.value === params.get("side"); });
  (params.get("off") || "").split(",").filter(Boolean).forEach(value => turnedOff.add(value));
  if (params.has("entity")) entityId = params.get("entity");
  teamPicked = params.has("team");
  syncControls();
  commit();
  fillTeams(params.get("team") || "");

  // Picking a name from the search box maps that skater or goalie at once
  StatsSuggest.attach(searchInput, () => entities.map(e => e.name));
  searchInput.addEventListener("focus", () => searchInput.select());
  searchInput.addEventListener("input", () => {
    const match = entities.find(e => normalize(e.name) === normalize(searchInput.value.trim()));
    if (!match || String(match.id) === String(entityId)) return;
    entityId = String(match.id);
    if (kind() === "lines") teamSelect.value = match.team;   // a line is of its team
    loadShots();
  });
  // Leaving the box without a name that matches puts back the name that is on the map
  searchInput.addEventListener("blur", () => {
    const current = entities.find(e => String(e.id) === String(entityId));
    if (current && normalize(current.name) !== normalize(searchInput.value.trim())) searchInput.value = current.name;
  });

  form.addEventListener("change", event => {
    const name = event.target.name;
    if (event.target === searchInput) return;
    if (name === "result") { if (event.target.checked) turnedOff.delete(event.target.value); else turnedOff.add(event.target.value); describe(); draw(); writeUrl(); return; }
    if (name === "view") { describe(); draw(); writeUrl(); return; }
    if (name === "side") { loadShots(); return; }   // For / Against sits outside Data Settings, so it applies at once
    if (name === "event") { syncControls(); loadShots(); return; }
    if (name === "entity") { entityId = entitySelect.value; loadShots(); return; }
    if (name === "kind") { entityId = null; teamPicked = false; settingsSubmit.clear(); commit(); refresh(true); return; }
    if (name === "team") teamPicked = true;
    if (name === "season" || name === "season_end") {
      if (seasonEnd.value < seasonStart.value) { if (name === "season") seasonEnd.value = seasonStart.value; else seasonStart.value = seasonEnd.value; }
      SeasonRange.fit(seasonStart, seasonEnd);
    }
    if (name === "line_type") entityId = null;
    // The team and line type sit outside Data Settings, so they apply at once
    if (name === "team" || name === "line_type") { refresh(false); return; }
    syncControls();
    settingsSubmit.mark();
  });
  new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  let resizeTimer = null;
  new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(draw, 100); }).observe(stageEl);
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(draw, 100); });

  drawRink();
  refresh(false);
})();
