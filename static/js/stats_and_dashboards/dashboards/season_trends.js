// NHL season trends: chosen skaters, goalies or teams followed through a season, game by game
// The page fetches each chosen player's or team's rows for the season (one per game played) and builds the lines here, so switching the stat never
// needs a new request. Each line is the stat for the whole season so far at every game. The x axis is the team's game number, so lines for players
// on different teams line up, and a game a player missed leaves their line flat.
(function () {
  const config = JSON.parse(document.getElementById("trend-config").textContent);
  const form = document.getElementById("trend-filters");
  const statusEl = document.getElementById("trend-status");
  const plotEl = document.getElementById("trend-plot");
  const svg = document.getElementById("trend-svg");
  const tip = document.getElementById("trend-tip");
  const emptyEl = document.getElementById("trend-empty");
  const noteEl = document.getElementById("trend-note");
  const chipsEl = document.getElementById("trend-chips");
  const addInput = document.getElementById("trend-add");
  const kindInputs = form.querySelectorAll('input[name="kind"]');
  const dashboardBase = window.location.pathname.split("/").slice(0, 3).join("/"); // /dashboards/<name>; the kind follows it
  const pathKind = window.location.pathname.split("/")[3];
  const seasonSelect = form.elements.season;
  const statSelect = form.elements.stat;
  const situationSelect = form.elements.situation;
  const rateSelect = form.elements.rate;
  const modeInputs = form.querySelectorAll('input[name="mode"]');
  // The Data Settings the chart is drawn with: they are read from the panel when the page opens and on Submit Settings, so changes wait
  let applied = {};
  const commit = () => {
    applied = { season: seasonSelect.value, situation: situationSelect.value, rate: rateSelect.value, mode: checked(modeInputs),
      labels: StatsLabels.choice(form) };
  };
  const eachGame = () => applied.mode === "each";   // each game's own value, or the season to date after every game
  const field = id => document.getElementById(id);
  const teamsList = field("trend-teams-list");
  const checked = inputs => [...inputs].find(input => input.checked).value;
  const setChecked = (inputs, value) => inputs.forEach(input => { input.checked = input.value === value; });
  const MAX_LINES = 10;   // the most players or goalies you can put on the chart (teams have no limit)
  const maxLines = () => (kind() === "teams" ? Infinity : MAX_LINES);
  // The stat the chart starts with for each kind
  const DEFAULT_STAT = { skaters: "points", goalies: "wins", teams: "points" };
  const TEAM_COLORS = config.colors || {};   // team -> [primary, secondary], each [r, g, b]

  // The stats each kind can chart
  // kind: 'sum' (a count; season to date is the running total), 'diff' (a minus b), 'pct' (a as a percent of a + b), 'share' (a as a percent of a + b + c),
  // 'ratio' (a as a percent of b), 'saves' (the save percentage: a is shots and b goals against), 'per60' (a for every 60 minutes), 'add' (a plus b)
  // or 'pdo' (shooting percentage, goals a of shots b, plus save percentage, shots c and goals against d)
  // individual: only has a value for all situations (the box score)
  const SKATER_STATS = [
    { id: "goals", label: "Goals", kind: "sum", a: "goals", individual: true },
    { id: "assists", label: "Assists", kind: "sum", a: "assists", individual: true },
    { id: "points", label: "Total Points", kind: "sum", a: "points", individual: true },
    { id: "plus_minus", label: "Plus/Minus", kind: "sum", a: "plus_minus", individual: true },
    { id: "shots", label: "Shots", kind: "sum", a: "shots", individual: true },
    { id: "sh_pct", label: "Shooting Percentage", kind: "ratio", a: "goals", b: "shots", individual: true },
    { id: "pim", label: "Penalty Minutes", kind: "sum", a: "pim", individual: true },
    { id: "points_60", label: "Points per 60", kind: "per60", a: "points", individual: true },
    { id: "toi", label: "Time on Ice", kind: "sum", a: "toi", digits: "time" },
    { id: "gf", label: "On-Ice Goals For", kind: "sum", a: "gf" },
    { id: "ga", label: "On-Ice Goals Against", kind: "sum", a: "ga" },
    { id: "gf_diff", label: "On-Ice Goal Differential", kind: "diff", a: "gf", b: "ga" },
    { id: "gf_pct", label: "On-Ice Goal Share", kind: "pct", a: "gf", b: "ga" },
    { id: "xgf", label: "On-Ice Expected Goals For", kind: "sum", a: "xgf", digits: 2 },
    { id: "xga", label: "On-Ice Expected Goals Against", kind: "sum", a: "xga", digits: 2 },
    { id: "xg_diff", label: "On-Ice Expected Goal Differential", kind: "diff", a: "xgf", b: "xga", digits: 2 },
    { id: "xgf_pct", label: "On-Ice Expected Goal Share", kind: "pct", a: "xgf", b: "xga" },
    { id: "cf", label: "On-Ice Corsi For", kind: "sum", a: "cf" },
    { id: "ca", label: "On-Ice Corsi Against", kind: "sum", a: "ca" },
    { id: "cf_pct", label: "On-Ice Corsi Share", kind: "pct", a: "cf", b: "ca" },
    { id: "ff_pct", label: "On-Ice Fenwick Share", kind: "pct", a: "ff", b: "fa" },
    { id: "sf_pct", label: "On-Ice Shot Share", kind: "pct", a: "sogf", b: "soga" },
    { id: "rbsf", label: "On-Ice Rebound Shots For", kind: "sum", a: "rbsf" },
    { id: "rbgf", label: "On-Ice Rebound Goals For", kind: "sum", a: "rbgf" },
    { id: "rbsa", label: "On-Ice Rebound Shots Against", kind: "sum", a: "rbsa" },
    { id: "rbga", label: "On-Ice Rebound Goals Against", kind: "sum", a: "rbga" },
    { id: "rusf", label: "On-Ice Rush Shots For", kind: "sum", a: "rusf" },
    { id: "rugf", label: "On-Ice Rush Goals For", kind: "sum", a: "rugf" },
    { id: "rusa", label: "On-Ice Rush Shots Against", kind: "sum", a: "rusa" },
    { id: "ruga", label: "On-Ice Rush Goals Against", kind: "sum", a: "ruga" },
    { id: "ozs_pct", label: "Offensive Zone Start Percentage", kind: "share", a: "oz_starts", b: "nz_starts", c: "dz_starts" },
    { id: "assists_primary", label: "Primary Assists", kind: "sum", a: "assists_primary" },
    { id: "assists_secondary", label: "Secondary Assists", kind: "sum", a: "assists_secondary" },
    { id: "primary_points", label: "Primary Points", kind: "add", a: "goals", b: "assists_primary" },
    { id: "ipp", label: "Individual Point Percentage", kind: "ratio", a: "points", b: "gf" },
    { id: "i_xg", label: "Individual Expected Goals", kind: "sum", a: "i_xg", digits: 2 },
    { id: "gax", label: "Goals Above Expected", kind: "diff", a: "goals", b: "i_xg", digits: 2 },
    { id: "i_cf", label: "Individual Corsi For", kind: "sum", a: "i_cf" },
    { id: "i_ff", label: "Individual Fenwick For", kind: "sum", a: "i_ff" },
    { id: "i_lds", label: "Individual Low-Danger Shots", kind: "sum", a: "i_lds" },
    { id: "i_mds", label: "Individual Medium-Danger Shots", kind: "sum", a: "i_mds" },
    { id: "i_hds", label: "Individual High-Danger Shots", kind: "sum", a: "i_hds" },
    { id: "rebounds_created", label: "Rebound Shots Created", kind: "sum", a: "rebounds_created" },
    { id: "rebound_shots", label: "Rebound Shots Taken", kind: "sum", a: "rebound_shots" },
    { id: "rebound_goals", label: "Rebound Goals", kind: "sum", a: "rebound_goals" },
    { id: "rush_attempts", label: "Rush Shots", kind: "sum", a: "rush_attempts" },
    { id: "rush_goals", label: "Rush Goals", kind: "sum", a: "rush_goals" },
    { id: "blocks", label: "Blocks", kind: "sum", a: "blocks" },
    { id: "faceoff_wins", label: "Faceoff Wins", kind: "sum", a: "faceoff_wins" },
    { id: "faceoff_losses", label: "Faceoff Losses", kind: "sum", a: "faceoff_losses" },
    { id: "fo_pct", label: "Faceoff Percentage", kind: "pct", a: "faceoff_wins", b: "faceoff_losses" },
    { id: "hits", label: "Hits Given", kind: "sum", a: "hits" },
    { id: "hits_taken", label: "Hits Taken", kind: "sum", a: "hits_taken" },
    { id: "giveaways", label: "Giveaways", kind: "sum", a: "giveaways" },
    { id: "takeaways", label: "Takeaways", kind: "sum", a: "takeaways" },
    { id: "penalties_taken", label: "Penalties Taken", kind: "sum", a: "penalties_taken" },
    { id: "penalties_drawn", label: "Penalties Drawn", kind: "sum", a: "penalties_drawn" },
    { id: "ff", label: "On-Ice Fenwick For", kind: "sum", a: "ff" },
    { id: "fa", label: "On-Ice Fenwick Against", kind: "sum", a: "fa" },
    { id: "sogf", label: "On-Ice Shots For", kind: "sum", a: "sogf" },
    { id: "soga", label: "On-Ice Shots Against", kind: "sum", a: "soga" },
    { id: "ldsf", label: "On-Ice Low-Danger Shots For", kind: "sum", a: "ldsf" },
    { id: "ldsa", label: "On-Ice Low-Danger Shots Against", kind: "sum", a: "ldsa" },
    { id: "ldsf_pct", label: "On-Ice Low-Danger Shot Share", kind: "pct", a: "ldsf", b: "ldsa" },
    { id: "ldgf", label: "On-Ice Low-Danger Goals For", kind: "sum", a: "ldgf" },
    { id: "ldga", label: "On-Ice Low-Danger Goals Against", kind: "sum", a: "ldga" },
    { id: "mdsf", label: "On-Ice Medium-Danger Shots For", kind: "sum", a: "mdsf" },
    { id: "mdsa", label: "On-Ice Medium-Danger Shots Against", kind: "sum", a: "mdsa" },
    { id: "mdsf_pct", label: "On-Ice Medium-Danger Shot Share", kind: "pct", a: "mdsf", b: "mdsa" },
    { id: "mdgf", label: "On-Ice Medium-Danger Goals For", kind: "sum", a: "mdgf" },
    { id: "mdga", label: "On-Ice Medium-Danger Goals Against", kind: "sum", a: "mdga" },
    { id: "hdsf", label: "On-Ice High-Danger Shots For", kind: "sum", a: "hdsf" },
    { id: "hdsa", label: "On-Ice High-Danger Shots Against", kind: "sum", a: "hdsa" },
    { id: "hdsf_pct", label: "On-Ice High-Danger Shot Share", kind: "pct", a: "hdsf", b: "hdsa" },
    { id: "hdgf", label: "On-Ice High-Danger Goals For", kind: "sum", a: "hdgf" },
    { id: "hdga", label: "On-Ice High-Danger Goals Against", kind: "sum", a: "hdga" },
    { id: "oi_sh_pct", label: "On-Ice Shooting Percentage", kind: "ratio", a: "gf", b: "sogf" },
    { id: "oi_sv_pct", label: "On-Ice Save Percentage", kind: "saves", a: "soga", b: "ga" },
    { id: "pdo", label: "PDO", kind: "pdo", a: "gf", b: "sogf", c: "ga", d: "soga" },
    { id: "oz_starts", label: "Offensive Zone Starts", kind: "sum", a: "oz_starts" },
    { id: "nz_starts", label: "Neutral Zone Starts", kind: "sum", a: "nz_starts" },
    { id: "dz_starts", label: "Defensive Zone Starts", kind: "sum", a: "dz_starts" },
    { id: "nzs_pct", label: "Neutral Zone Start Percentage", kind: "share", a: "nz_starts", b: "oz_starts", c: "dz_starts" },
    { id: "dzs_pct", label: "Defensive Zone Start Percentage", kind: "share", a: "dz_starts", b: "oz_starts", c: "nz_starts" },
  ];
  const TEAM_STATS = [
    { id: "points", label: "Standings Points", kind: "sum", a: "points", individual: true },
    { id: "point_pct", label: "Points Percentage", kind: "ratio", a: "points", b: "points_possible", individual: true },
    { id: "win", label: "Wins", kind: "sum", a: "win", individual: true },
    { id: "loss", label: "Regulation Losses", kind: "sum", a: "loss", individual: true },
    { id: "otl", label: "Overtime and Shootout Losses", kind: "sum", a: "otl", individual: true },
    { id: "league_rank", label: "League Rank", kind: "level", a: "league_rank", rank: "league", individual: true },
    { id: "conference_rank", label: "Conference Rank", kind: "level", a: "conference_rank", rank: "conference", individual: true },
    { id: "division_rank", label: "Division Rank", kind: "level", a: "division_rank", rank: "division", individual: true },
    { id: "gf", label: "Goals For", kind: "sum", a: "gf" },
    { id: "ga", label: "Goals Against", kind: "sum", a: "ga" },
    { id: "gf_diff", label: "Goal Differential", kind: "diff", a: "gf", b: "ga" },
    { id: "gf_pct", label: "Goal Share", kind: "pct", a: "gf", b: "ga" },
    { id: "xgf", label: "Expected Goals For", kind: "sum", a: "xgf", digits: 2 },
    { id: "xga", label: "Expected Goals Against", kind: "sum", a: "xga", digits: 2 },
    { id: "xg_diff", label: "Expected Goal Differential", kind: "diff", a: "xgf", b: "xga", digits: 2 },
    { id: "xgf_pct", label: "Expected Goal Share", kind: "pct", a: "xgf", b: "xga" },
    { id: "gax", label: "Goals Above Expected", kind: "diff", a: "gf", b: "xgf", digits: 2 },
    { id: "cf", label: "Corsi For", kind: "sum", a: "cf" },
    { id: "ca", label: "Corsi Against", kind: "sum", a: "ca" },
    { id: "cf_pct", label: "Corsi Share", kind: "pct", a: "cf", b: "ca" },
    { id: "ff_pct", label: "Fenwick Share", kind: "pct", a: "ff", b: "fa" },
    { id: "sf", label: "Shots For", kind: "sum", a: "sogf" },
    { id: "sa", label: "Shots Against", kind: "sum", a: "soga" },
    { id: "sf_pct", label: "Shot Share", kind: "pct", a: "sogf", b: "soga" },
    { id: "toi", label: "Time on Ice", kind: "sum", a: "toi", digits: "time" },
    { id: "ff", label: "Fenwick For", kind: "sum", a: "ff" },
    { id: "fa", label: "Fenwick Against", kind: "sum", a: "fa" },
    { id: "ldsf", label: "Low-Danger Shots For", kind: "sum", a: "ldsf" },
    { id: "ldsa", label: "Low-Danger Shots Against", kind: "sum", a: "ldsa" },
    { id: "ldsf_pct", label: "Low-Danger Shot Share", kind: "pct", a: "ldsf", b: "ldsa" },
    { id: "ldgf", label: "Low-Danger Goals For", kind: "sum", a: "ldgf" },
    { id: "ldga", label: "Low-Danger Goals Against", kind: "sum", a: "ldga" },
    { id: "mdsf", label: "Medium-Danger Shots For", kind: "sum", a: "mdsf" },
    { id: "mdsa", label: "Medium-Danger Shots Against", kind: "sum", a: "mdsa" },
    { id: "mdsf_pct", label: "Medium-Danger Shot Share", kind: "pct", a: "mdsf", b: "mdsa" },
    { id: "mdgf", label: "Medium-Danger Goals For", kind: "sum", a: "mdgf" },
    { id: "mdga", label: "Medium-Danger Goals Against", kind: "sum", a: "mdga" },
    { id: "hdsf", label: "High-Danger Shots For", kind: "sum", a: "hdsf" },
    { id: "hdsa", label: "High-Danger Shots Against", kind: "sum", a: "hdsa" },
    { id: "hdsf_pct", label: "High-Danger Shot Share", kind: "pct", a: "hdsf", b: "hdsa" },
    { id: "hdgf", label: "High-Danger Goals For", kind: "sum", a: "hdgf" },
    { id: "hdga", label: "High-Danger Goals Against", kind: "sum", a: "hdga" },
    { id: "sh_pct", label: "Shooting Percentage", kind: "ratio", a: "gf", b: "sogf" },
    { id: "sv_pct", label: "Save Percentage", kind: "saves", a: "soga", b: "ga" },
    { id: "pdo", label: "PDO", kind: "pdo", a: "gf", b: "sogf", c: "ga", d: "soga" },
    { id: "hits", label: "Hits Given", kind: "sum", a: "hits" },
    { id: "hits_taken", label: "Hits Taken", kind: "sum", a: "hits_taken" },
    { id: "giveaways", label: "Giveaways", kind: "sum", a: "giveaways" },
    { id: "takeaways", label: "Takeaways", kind: "sum", a: "takeaways" },
    { id: "pim", label: "Penalty Minutes", kind: "sum", a: "pim" },
    { id: "faceoff_wins", label: "Faceoff Wins", kind: "sum", a: "faceoff_wins" },
    { id: "faceoff_losses", label: "Faceoff Losses", kind: "sum", a: "faceoff_losses" },
    { id: "fo_pct", label: "Faceoff Percentage", kind: "pct", a: "faceoff_wins", b: "faceoff_losses" },
    { id: "rebounds_created", label: "Rebound Shots For", kind: "sum", a: "rebounds_created" },
    { id: "rebound_goals", label: "Rebound Goals For", kind: "sum", a: "rebound_goals" },
    { id: "rebound_attempts_against", label: "Rebound Shots Against", kind: "sum", a: "rebound_attempts_against" },
    { id: "rebound_goals_against", label: "Rebound Goals Against", kind: "sum", a: "rebound_goals_against" },
    { id: "rush_attempts", label: "Rush Shots For", kind: "sum", a: "rush_attempts" },
    { id: "rush_goals", label: "Rush Goals For", kind: "sum", a: "rush_goals" },
    { id: "rush_attempts_against", label: "Rush Shots Against", kind: "sum", a: "rush_attempts_against" },
    { id: "rush_goals_against", label: "Rush Goals Against", kind: "sum", a: "rush_goals_against" },
    { id: "blocks", label: "Blocks", kind: "sum", a: "blocks" },
    { id: "penalties_taken", label: "Penalties Taken", kind: "sum", a: "penalties_taken" },
    { id: "penalties_drawn", label: "Penalties Drawn", kind: "sum", a: "penalties_drawn" },
    { id: "oz_starts", label: "Offensive Zone Starts", kind: "sum", a: "oz_starts" },
    { id: "nz_starts", label: "Neutral Zone Starts", kind: "sum", a: "nz_starts" },
    { id: "dz_starts", label: "Defensive Zone Starts", kind: "sum", a: "dz_starts" },
    { id: "ozs_pct", label: "Offensive Zone Start Percentage", kind: "share", a: "oz_starts", b: "nz_starts", c: "dz_starts" },
    { id: "nzs_pct", label: "Neutral Zone Start Percentage", kind: "share", a: "nz_starts", b: "oz_starts", c: "dz_starts" },
    { id: "dzs_pct", label: "Defensive Zone Start Percentage", kind: "share", a: "dz_starts", b: "oz_starts", c: "nz_starts" },
  ];
  const GOALIE_STATS = [
    { id: "shots_against", label: "Shots Against", kind: "sum", a: "shots_against" },
    { id: "saves", label: "Saves", kind: "diff", a: "shots_against", b: "goals_against" },
    { id: "goals_against", label: "Goals Against", kind: "sum", a: "goals_against" },
    { id: "sv_pct", label: "Save Percentage", kind: "saves", a: "shots_against", b: "goals_against" },
    { id: "xg_against", label: "Expected Goals Against", kind: "sum", a: "xg_against", digits: 2 },
    { id: "gsax", label: "Goals Saved Above Expected", kind: "diff", a: "xg_against", b: "goals_against", digits: 2 },
    { id: "toi", label: "Time on Ice", kind: "sum", a: "toi", digits: "time" },
    { id: "ld_shots_against", label: "Low-Danger Shots Against", kind: "sum", a: "ld_shots_against" },
    { id: "ld_saves", label: "Low-Danger Saves", kind: "diff", a: "ld_shots_against", b: "ld_goals_against" },
    { id: "ld_goals_against", label: "Low-Danger Goals Against", kind: "sum", a: "ld_goals_against" },
    { id: "ld_sv_pct", label: "Low-Danger Save Percentage", kind: "saves", a: "ld_shots_against", b: "ld_goals_against" },
    { id: "md_shots_against", label: "Medium-Danger Shots Against", kind: "sum", a: "md_shots_against" },
    { id: "md_saves", label: "Medium-Danger Saves", kind: "diff", a: "md_shots_against", b: "md_goals_against" },
    { id: "md_goals_against", label: "Medium-Danger Goals Against", kind: "sum", a: "md_goals_against" },
    { id: "md_sv_pct", label: "Medium-Danger Save Percentage", kind: "saves", a: "md_shots_against", b: "md_goals_against" },
    { id: "hd_shots_against", label: "High-Danger Shots Against", kind: "sum", a: "hd_shots_against" },
    { id: "hd_saves", label: "High-Danger Saves", kind: "diff", a: "hd_shots_against", b: "hd_goals_against" },
    { id: "hd_goals_against", label: "High-Danger Goals Against", kind: "sum", a: "hd_goals_against" },
    { id: "hd_sv_pct", label: "High-Danger Save Percentage", kind: "saves", a: "hd_shots_against", b: "hd_goals_against" },
    { id: "rebound_attempts_against", label: "Rebound Shots Against", kind: "sum", a: "rebound_attempts_against" },
    { id: "rush_attempts_against", label: "Rush Shots Against", kind: "sum", a: "rush_attempts_against" },
    { id: "ld_xg_against", label: "Low-Danger Expected Goals Against", kind: "sum", a: "ld_xg_against", digits: 2 },
    { id: "md_xg_against", label: "Medium-Danger Expected Goals Against", kind: "sum", a: "md_xg_against", digits: 2 },
    { id: "hd_xg_against", label: "High-Danger Expected Goals Against", kind: "sum", a: "hd_xg_against", digits: 2 },
    { id: "rebound_xg_against", label: "Rebound Expected Goals Against", kind: "sum", a: "rebound_xg_against", digits: 2 },
    { id: "rebound_goals_against", label: "Rebound Goals Against", kind: "sum", a: "rebound_goals_against" },
    { id: "rush_xg_against", label: "Rush Expected Goals Against", kind: "sum", a: "rush_xg_against", digits: 2 },
    { id: "rush_goals_against", label: "Rush Goals Against", kind: "sum", a: "rush_goals_against" },
    { id: "gs", label: "Games Started", kind: "sum", a: "gs", individual: true },
    { id: "wins", label: "All Wins", kind: "add", fields: { rw: 1, otw: 1, sow: 1 }, individual: true },
    { id: "rw", label: "Regulation Wins", kind: "sum", a: "rw", individual: true },
    { id: "otw", label: "Overtime Wins", kind: "sum", a: "otw", individual: true },
    { id: "sow", label: "Shootout Wins", kind: "sum", a: "sow", individual: true },
    { id: "l", label: "Regulation Losses", kind: "sum", a: "l", individual: true },
    { id: "ol", label: "Overtime Losses", kind: "sum", a: "ol", individual: true },
    { id: "sol", label: "Shootout Losses", kind: "sum", a: "sol", individual: true },
    { id: "otl", label: "Overtime and Shootout Losses", kind: "add", fields: { ol: 1, sol: 1 }, individual: true },
    { id: "all_l", label: "All Losses", kind: "add", fields: { l: 1, ol: 1, sol: 1 }, individual: true },
    { id: "win_pct", label: "Win Percentage", kind: "record_share", fields: { rw: 1, otw: 1, sow: 1 }, of: { rw: 1, otw: 1, sow: 1, l: 1, ol: 1, sol: 1 }, individual: true },
    { id: "pts_pct", label: "Points Percentage", kind: "record_share", fields: { rw: 2, otw: 2, sow: 2, ol: 1, sol: 1 }, of: { rw: 2, otw: 2, sow: 2, l: 2, ol: 2, sol: 2 }, individual: true },
    { id: "pts", label: "Points", kind: "add", fields: { rw: 2, otw: 2, sow: 2, ol: 1, sol: 1 }, individual: true },
    { id: "so", label: "Shutouts", kind: "sum", a: "so", individual: true },
  ];
  // The skaters' menu has two groups, as the scatter plot's does: the player's own stats (the Individual stat type) and the stats while on the ice
  const INDIVIDUAL_IDS = new Set(["goals", "assists", "points", "plus_minus", "shots", "sh_pct", "pim", "points_60", "toi", "assists_primary", "assists_secondary",
    "primary_points", "ipp", "i_xg", "i_cf", "i_ff", "i_lds", "i_mds", "i_hds", "rebounds_created", "rebound_shots", "rebound_goals", "rush_attempts", "rush_goals", "gax", "blocks", "faceoff_wins", "faceoff_losses", "fo_pct",
    "hits", "hits_taken", "giveaways", "takeaways", "penalties_taken", "penalties_drawn"]);
  SKATER_STATS.forEach(def => { def.group = INDIVIDUAL_IDS.has(def.id) ? "Individual" : "On-Ice"; });
  SKATER_STATS.sort((a, b) => (a.group === b.group ? 0 : a.group === "Individual" ? -1 : 1));   // stable: each group keeps its order
  // The teams' menu has a Standings group (the points, record and rank, which only exist for all situations) above the Stats group
  TEAM_STATS.forEach(def => { def.group = def.individual ? "Standings" : "Stats"; });
  // The goalies' menu has the same two groups as their table: the Stats and the Record (which only exists for all situations)
  GOALIE_STATS.forEach(def => { def.group = def.individual ? "Record" : "Stats"; });
  const STATS = { skaters: SKATER_STATS, goalies: GOALIE_STATS, teams: TEAM_STATS };
  const NOUNS = { skaters: "Skater", goalies: "Goalie", teams: "Team" };
  const PLURALS = { skaters: "Skaters", goalies: "Goalies", teams: "Teams" };

  let entities = [];        // who can be followed: { id, name, team, n }
  let entityKey = "";
  let chosen = [];          // the ids on the chart, in order
  let series = null;        // the fetched rows by entity
  let totalGames = 82;
  let pending = null;
  let drawn = null;         // what the chart is showing, for hovering
  let loadedOnce = false;   // whether the first load has finished (until then an empty chart just means the games are still coming)
  let styles = {};          // id -> { rgb, color }: each line is in its team's colour (see assignColors)
  let pickedTeams = [];     // the teams ticked in the team checklist

  const kind = () => checked(kindInputs);
  // A rate turns a count (or a difference) into a per 60, per game or per 82 (84) games value, from the running totals; time on ice, percentages and the
  // stats that are already rates have none
  const RATE_GAMES = { per82: 82, per84: 84 };
  const isCount = def => def.kind === "sum" || def.kind === "diff" || def.kind === "add";   // counts start at zero and can be shown as rates
  const rateApplies = def => isCount(def) && def.digits !== "time";
  const rateOf = def => (rateApplies(def) ? applied.rate : "total");
  const statDef = () => STATS[kind()].find(s => s.id === statSelect.value) || STATS[kind()][0];
  const cssVar = name => (name.startsWith("--") ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() : name);
  const colorOf = id => (styles[id] || { color: cssVar("--text-muted") }).color;

  // Controls
  function fillStats(preferred) {
    const individualOk = applied.situation === "all";
    const list = STATS[kind()].filter(s => individualOk || !s.individual);
    const option = s => `<option value="${s.id}">${s.label}</option>`;
    const groups = [...new Set(list.map(s => s.group).filter(Boolean))];
    statSelect.innerHTML = groups.length > 1
      ? groups.map(name => `<optgroup label="${name}">${list.filter(s => s.group === name).map(option).join("")}</optgroup>`).join("")
      : list.map(option).join("");
    const wanted = list.some(s => s.id === preferred) ? preferred : DEFAULT_STAT[kind()];
    statSelect.value = list.some(s => s.id === wanted) ? wanted : list[0].id;
  }

  function syncControls() {
    field("trend-labels-field").hidden = kind() === "teams";
    const k = kind();
    const teams = k === "teams";
    // Teams are ticked in a checklist; players and goalies are added by name
    field("trend-teams-field").hidden = !teams;
    field("trend-add-field").hidden = teams;
    document.getElementById("trend-searchbar").dataset.kind = k;
    chipsEl.hidden = teams;   // the teams checklist is the only way to pick teams, so there are no chips for them
    field("trend-add-label").textContent = `Search a ${NOUNS[k]} to Add`;
    addInput.placeholder = "";
  }

  // Teams
  const groupsOfSeason = () => (config.groups || {})[applied.season] || { conferences: {}, divisions: {} };
  let teamDefaultsApplied = false;

  // Who the chart starts with: the top of the list, which is the points leader (skaters and teams) or the wins leader (goalies)
  const defaultIds = () => entities.slice(0, 1).map(e => String(e.id));
  let panelKey = "";

  function applyPickedTeams() {
    pickedTeams = pickedTeams.filter(t => entities.some(e => String(e.id) === t));
    if (!pickedTeams.length && !teamDefaultsApplied) { pickedTeams = defaultIds(); teamDefaultsApplied = true; }
    chosen = pickedTeams.slice();
  }

  // The checklist of every team in the season: ticking one puts it on the chart. At the top are tick boxes for all the teams, each conference and each
  // division, which tick (or untick) all of their teams at once.
  function renderTeamsPanel() {
    const available = entities.map(e => String(e.id));
    const g = groupsOfSeason();
    const sets = [{ label: "Select All", teams: available }];
    Object.keys(g.conferences).sort().forEach(c => sets.push({ label: `${CONFERENCE_NAMES[c] || c} Conference`, teams: g.conferences[c] }));
    Object.keys(g.divisions).sort().forEach(d => sets.push({ label: `${d} Division`, teams: g.divisions[d] }));

    const checkbox = (labelText, onChange, extra) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.addEventListener("change", () => onChange(box));
      if (extra) Object.assign(box.dataset, extra);
      label.append(box, document.createTextNode(labelText));
      return { label, box };
    };
    const groupRows = sets.map(set => {
      const members = set.teams.filter(t => available.includes(t));
      const { label, box } = checkbox(set.label, box => {
        pickedTeams = box.checked ? [...new Set([...pickedTeams, ...members])] : pickedTeams.filter(t => !members.includes(t));
        chosen = pickedTeams.slice();
        assignColors();
        update(true);
      }, { members: members.join(",") });
      label.classList.add("trend-teams-group");
      return members.length ? label : null;
    }).filter(Boolean);
    const divider = document.createElement("hr");
    divider.className = "trend-teams-divider";

    const sorted = [...entities].sort((a, b) => a.name.localeCompare(b.name));
    const teamRows = sorted.map(entity => {
      const { label, box } = checkbox(entity.name, box => {
        pickedTeams = box.checked ? [...pickedTeams, box.value] : pickedTeams.filter(t => t !== box.value);
        chosen = pickedTeams.slice();
        assignColors();
        update(true);
      });
      box.value = String(entity.id);
      return label;
    });
    teamsList.replaceChildren(...groupRows, divider, ...teamRows);
    updateTeamsPanel();
  }

  function updateTeamsPanel() {
    teamsList.querySelectorAll("input").forEach(box => {
      if (box.dataset.members !== undefined) {
        // A group box is ticked when all its teams are, and shows a dash when only some are
        const members = box.dataset.members.split(",");
        const picked = members.filter(t => pickedTeams.includes(t)).length;
        box.checked = picked === members.length;
        box.indeterminate = picked > 0 && picked < members.length;
      } else {
        box.checked = pickedTeams.includes(box.value);
      }
    });
    field("trend-teams-summary").textContent = `${pickedTeams.length} Team${pickedTeams.length === 1 ? "" : "s"} Selected`;
  }

  // Who is on the chart
  async function loadEntities() {
    const key = `${kind()}|${applied.season}`;
    if (key === entityKey) return;
    const response = await fetch(`/api/game-series/entities?${new URLSearchParams({ kind: kind(), season: applied.season })}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the list");
    entities = data.entities;
    totalGames = data.games;
    entityKey = key;
  }

  // Team colours
  // Every line is in its team's primary colour (the player cards' colour). On the light background a colour too close to it is darkened so it can be seen;
  // lightening the dark colours on the dark background is switched off (set LIGHTEN_ON_DARK to true to bring it back).
  const parseColor = text => {
    const m = (text || "").match(/\d+(\.\d+)?/g);
    if (text && text.startsWith("#")) { const h = text.slice(1); const f = h.length === 3 ? [...h].map(c => c + c).join("") : h; return [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16)); }
    return m ? m.slice(0, 3).map(Number) : [32, 32, 35];
  };
  const luminance = ([r, g, b]) => { const c = [r, g, b].map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const toCss = rgb => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

  const LIGHTEN_ON_DARK = false;

  function visible(rgb) {
    const background = parseColor(cssVar("--bg-section"));
    const darkBackground = luminance(background) < 0.4;
    if (darkBackground && !LIGHTEN_ON_DARK) return rgb;
    const toward = darkBackground ? [255, 255, 255] : [0, 0, 0];
    let color = rgb;
    for (let i = 0; i < 10 && contrast(color, background) < 2; i++) color = mix(color, toward, 0.18);
    return color;
  }

  // The glow around a line is the opposite of the theme: white on the dark theme, black on the light one
  function glowOf() {
    return luminance(parseColor(cssVar("--bg-section"))) < 0.4 ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)";
  }

  const glowOfId = id => (styles[id] && styles[id].glow) || "transparent";

  // The colour a team's line is drawn in (the same as the colour assigned to a line for that team)
  const teamColor = team => toCss(visible((TEAM_COLORS[team] || [[141, 147, 163]])[0]));

  function assignColors() {
    const stillChosen = new Set(chosen.map(String));
    Object.keys(styles).forEach(id => { if (!stillChosen.has(id)) delete styles[id]; });
    chosen.forEach(id => {
      if (styles[id]) return;
      const entity = entities.find(e => String(e.id) === String(id));
      const team = ((entity && entity.team) || String(id)).split("/").pop();
      const [primary] = TEAM_COLORS[team] || [[141, 147, 163]];
      const rgb = visible(primary);
      styles[id] = { rgb, color: toCss(rgb), glow: glowOf() };
    });
  }

  // Five lines is the most; with five on the chart, the add box asks to remove one first
  function syncAdd() {
    const full = chosen.length >= maxLines();
    addInput.disabled = full;
    addInput.placeholder = full ? `Max ${PLURALS[kind()]} Selected` : "";
  }

  function renderChips() {
    syncAdd();
    chipsEl.replaceChildren(...chosen.map((id, i) => {
      const entity = entities.find(e => String(e.id) === String(id));
      const chip = document.createElement("span");
      chip.className = "trend-chip";
      const dot = document.createElementNS(SVG_NS, "svg");
      dot.setAttribute("class", "trend-chip-sample");
      dot.setAttribute("viewBox", "0 0 26 8");
      dot.setAttribute("aria-hidden", "true");
      // The same glow as on the chart: the line a little wider and blurred in the glow colour, under the line
      const glowId = `trend-chip-glow-${i}`;
      const defs = document.createElementNS(SVG_NS, "defs");
      const blur = document.createElementNS(SVG_NS, "filter");
      Object.entries({ id: glowId, filterUnits: "userSpaceOnUse", x: -10, y: -10, width: 46, height: 28 }).forEach(([k, v]) => blur.setAttribute(k, v));
      const gaussian = document.createElementNS(SVG_NS, "feGaussianBlur");
      gaussian.setAttribute("stdDeviation", 2.7);
      blur.appendChild(gaussian);
      defs.appendChild(blur);
      const glow = document.createElementNS(SVG_NS, "line");
      Object.entries({ x1: 1, y1: 4, x2: 25, y2: 4, stroke: glowOfId(id), "stroke-width": 5, "stroke-linecap": "round", opacity: 0.45, filter: `url(#${glowId})` }).forEach(([k, v]) => glow.setAttribute(k, v));
      dot.append(defs, glow);
      const sample = document.createElementNS(SVG_NS, "line");
      Object.entries({ x1: 1, y1: 4, x2: 25, y2: 4, stroke: colorOf(id), "stroke-width": 2, "stroke-linecap": "round" }).forEach(([k, v]) => sample.setAttribute(k, v));
      dot.appendChild(sample);
      // The name comes first, then the line with the team's logo on its end, as on the chart
      const team = (entity && entity.team ? String(entity.team) : kind() === "teams" ? String(id) : "").split("/").pop();
      const logo = document.createElement("img");
      logo.className = "trend-chip-logo";
      logo.alt = "";
      if (team) logo.src = `/static/assets/team_logos/${team}_${document.documentElement.classList.contains("dark-mode") ? "dark" : "light"}.svg`;
      else logo.hidden = true;
      const name = document.createElement("span");
      name.textContent = entity ? entity.name : id;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${entity ? entity.name : id}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => {
        chosen = chosen.filter(other => other !== id);
        if (kind() === "teams") pickedTeams = chosen.slice();
        assignColors();
        update(true);
      });
      chip.append(name, dot, logo, remove);
      chip.dataset.id = id;
      logo.draggable = false;   // the picture's own drag would take over from moving the pill
      if (chosen.length > 1) {
        chip.classList.add("is-movable");
        chip.title = "Drag to reorder. The first is drawn on top.";
        chip.addEventListener("pointerdown", event => startDrag(event, chip));
      }
      return chip;
    }));
  }

  // Pills are dragged into a new order, which is the order the lines are layered in (the first pill's line on top). Pointer events
  // are used so it works with a mouse and with a finger; the listeners are on the document, as the pill moves while it is dragged.
  function startDrag(event, chip) {
    if (event.button !== 0 || event.target.closest("button")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    const move = e => {
      if (e.pointerId !== event.pointerId) return;
      if (!dragging && Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
      dragging = true;
      chip.classList.add("is-dragging");
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(".trend-chip");
      if (!over || over === chip || over.parentNode !== chipsEl) return;
      const forward = chip.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING;
      chipsEl.insertBefore(chip, forward ? over.nextSibling : over);
    };
    const end = e => {
      if (e.pointerId !== event.pointerId) return;
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      if (!dragging) return;
      chip.classList.remove("is-dragging");
      const order = [...chipsEl.children].map(el => el.dataset.id);
      chosen = order.map(id => chosen.find(other => String(other) === id)).filter(other => other !== undefined);
      if (kind() === "teams") pickedTeams = chosen.slice();
      renderChips();
      draw();
      writeUrl();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
  }

  // Fetching the rows
  async function loadSeries() {
    if (!chosen.length) { series = null; return; }
    if (pending) pending.abort();
    pending = new AbortController();
    const query = new URLSearchParams({ kind: kind(), season: applied.season, situation: applied.situation, ids: chosen.join(",") });
    const response = await fetch(`/api/game-series?${query}`, { signal: pending.signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Request failed");
    series = data;
    totalGames = Math.max(totalGames, data.games);
  }

  // Building a line
  const weigh = (totals, weights) => Object.entries(weights).reduce((sum, [field, weight]) => sum + weight * totals[field], 0);
  const NUMBERS = def => [...new Set([def.a, def.b, def.c, def.d, ...Object.keys(def.fields || {}), ...Object.keys(def.of || {})])].filter(Boolean).concat(def.kind === "per60" || rateOf(def) === "per60" ? ["toi"] : []);

  function lineFor(entity, def) {
    const index = Object.fromEntries(series.fields.map((f, i) => [f, i]));
    // A traded player can have two games with the same game number (one for each team, whose schedules differ); they are merged into one point
    // at that number, adding up their counts, so every game is counted and the games the player missed still show as gaps
    const byGame = new Map();
    entity.rows.forEach(row => {
      const earlier = byGame.get(row[index.game_no]);
      if (!earlier) { byGame.set(row[index.game_no], row); return; }
      const [first, second] = earlier[index.date] <= row[index.date] ? [earlier, row] : [row, earlier];
      byGame.set(row[index.game_no], second.map((value, i) => (typeof value === "number" && typeof first[i] === "number" && i !== index.game_no ? value + first[i] : value ?? first[i])));
    });
    const needed = NUMBERS(def);
    // Game 0 is the start of the season: counts and differences begin at zero, and rates and percentages have no value yet
    // Each game keeps the team the player was on, so a traded player's line changes colour at the trade (a missed game keeps the team before it)
    const rowTeam = row => (row && index.team !== undefined ? row[index.team] : null);
    let teamNow = rowTeam(entity.rows[0]) || (entity.team || "").split("/")[0];
    const values = [{ value: isCount(def) && rateOf(def) === "total" && !eachGame() ? 0 : null, played: false, game: 0, opponent: null, date: null, team: teamNow }];
    const history = [];   // each game's numbers
    // While the season is in progress the line stops at its team's latest game, though the axis runs to the end of the season
    const through = entity.through ?? totalGames;
    for (let g = 1; g <= Math.min(totalGames, through); g++) {
      const row = byGame.get(g);
      teamNow = rowTeam(row) || teamNow;
      const numbers = row ? Object.fromEntries(needed.map(f => [f, row[index[f]] ?? null])) : null;
      const usable = numbers && needed.every(f => numbers[f] !== null);
      history.push(usable ? numbers : null);
      const sofar = eachGame() || def.kind === "level" ? (usable ? [numbers] : (def.kind === "level" ? history.filter(Boolean).slice(-1) : [])) : history.filter(Boolean);
      const total = Object.fromEntries(needed.map(f => [f, sofar.reduce((sum, n) => sum + n[f], 0)]));
      // A count that has not started yet (the player missed the start of the season) stays at its starting zero, so its dashed line runs from game 1
      const atStart = !sofar.length && values[0].value === 0;
      values.push({ value: sofar.length ? ratedValue(def, total, sofar.length) : (atStart ? 0 : null), played: Boolean(usable), missed: !usable, team: teamNow, game: g,
                    opponent: row ? row[index.opponent] : null, date: row ? row[index.date] : null });
    }
    // The games not played yet have no value (so the line stops), but they stay in the list so the hover can find any game on the axis
    for (let g = values.length; g <= totalGames; g++) values.push({ value: null, played: false, game: g, opponent: null, date: null });
    return values;
  }

  function ratedValue(def, t, gamesPlayed) {
    const value = formulaOf(def, t);
    const rate = rateOf(def);
    if (value === null || rate === "total") return value;
    if (rate === "per60") return t.toi > 0 ? 60 * value / t.toi : null;
    return gamesPlayed > 0 ? value * (RATE_GAMES[rate] || 1) / gamesPlayed : null;
  }

  function formulaOf(def, t) {
    switch (def.kind) {
      case "sum": case "level": return t[def.a];
      case "diff": return t[def.a] - t[def.b];
      // A record stat weighs several columns (points are two for each kind of win and one for each overtime or shootout loss)
      case "add": return def.fields ? weigh(t, def.fields) : t[def.a] + t[def.b];
      case "record_share": return weigh(t, def.of) > 0 ? weigh(t, def.fields) / weigh(t, def.of) : null;
      case "pdo": return t[def.b] > 0 && t[def.d] > 0 ? t[def.a] / t[def.b] + (1 - t[def.c] / t[def.d]) : null;
      case "pct": return t[def.a] + t[def.b] > 0 ? t[def.a] / (t[def.a] + t[def.b]) : null;
      case "share": { const all = t[def.a] + t[def.b] + t[def.c]; return all > 0 ? t[def.a] / all : null; }
      case "ratio": return t[def.b] > 0 ? t[def.a] / t[def.b] : null;
      case "saves": return t[def.a] > 0 ? (t[def.a] - t[def.b]) / t[def.a] : null;
      case "per60": return t.toi > 0 ? 60 * t[def.a] / t.toi : null;
      default: return null;
    }
  }

  // Formatting
  const { formatNumber, formatTime } = StatsFormat;
  function formatValue(def, value) {
    if (value === null || value === undefined) return "-";
    if (def.digits === "time") return formatTime(value);
    if (["pct", "share", "ratio", "saves", "pdo", "record_share"].includes(def.kind)) return formatNumber(value, 3);
    if (def.kind === "per60" || rateOf(def) !== "total") return formatNumber(value, 2);
    const base = typeof def.digits === "number" ? def.digits : 0;
    return formatNumber(value, base);
  }

  // Drawing
  const node = (name, attrs, text) => {
    const el = document.createElementNS(SVG_NS, name);
    Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function niceTicks(low, high) {
    if (low === high) { low -= 1; high += 1; }
    const raw = (high - low) / 6;
    const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
    const fraction = raw / magnitude;
    const step = (fraction >= 5 ? 10 : fraction >= 2 ? 5 : fraction >= 1.5 ? 2 : 1) * magnitude;
    const ticks = [];
    for (let t = Math.ceil(low / step) * step; t <= high + 1e-9; t += step) ticks.push(Math.round(t / step) * step || 0);
    return { ticks, low: Math.min(low, ticks[0] ?? low), high: Math.max(high, ticks[ticks.length - 1] ?? high) };
  }

  // The stat menu titles the Y axis, so its stats name the rate they are shown at, as the scatter plot's do
  function labelStats() {
    const rate = [...form.elements.rate.options].find(o => o.value === applied.rate);
    [...statSelect.options].forEach(option => {
      const def = STATS[kind()].find(s => s.id === option.value);
      if (def) option.textContent = rateApplies(def) && applied.rate !== "total" ? `${def.label} (${rate.textContent})` : def.label;
    });
  }

  function draw() {
    labelStats();
    svg.replaceChildren();
    tip.hidden = true;
    drawn = null;
    emptyEl.hidden = true;
    // With nobody chosen the chart is still drawn, just without lines
    const noLines = !series || !series.entities.length;
    if (noLines && chosen.length && !loadedOnce) return;
    if (noLines && chosen.length) {
      return;
    }
    const def = statDef();
    // In the order of the pills
    const place = entity => chosen.findIndex(id => String(id) === String(entity.id));
    const lines = noLines ? [] : [...series.entities].sort((a, b) => place(a) - place(b)).map(entity => ({ entity, points: lineFor(entity, def) }));

    const width = plotEl.clientWidth;
    if (width < 200) return;   // the page is not laid out yet (or the box is hidden), so there is nothing to draw on
    const height = Math.max(340, Math.min(520, Math.round(width * 0.5)));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const defs = node("defs", {});
    const blur = node("filter", { id: "trend-glow", filterUnits: "userSpaceOnUse", x: -20, y: -20, width: width + 40, height: height + 40 });
    blur.appendChild(node("feGaussianBlur", { stdDeviation: 2.5 }));
    defs.appendChild(blur);
    svg.appendChild(defs);
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    plotEl.style.height = `${height}px`;
    const margin = { left: 88, right: 24, top: 16, bottom: 60 };
    const titleDistance = 24;   // from the axis numbers to the middle of the axis title
    const all = lines.flatMap(line => line.points.map(p => p.value)).filter(v => v !== null);
    if (!all.length && lines.length) return;
    let low = all.length ? Math.min(...all) : 0;
    let high = all.length ? Math.max(...all) : 1;
    // A rank axis runs from 1 (best, at the top) down to the last place of that group: the league, a conference or a division
    const isRank = def.kind === "level";
    const rankSizes = Object.values(groupsOfSeason()[def.rank === "conference" ? "conferences" : "divisions"] || {}).map(teams => teams.length);
    const rankLast = isRank ? (def.rank === "league" ? Math.max(entities.length, high) : Math.max(...rankSizes, high)) : 0;
    // Running totals start from zero; the rest fit what they show
    if (def.kind === "sum" || def.kind === "add") low = Math.min(low, 0);
    const pad = (high - low) * 0.06 || 1;
    // Shares (percentages, shooting and save percentage) are fractions of one, so their axis always runs from 0 to 1, with 0.5 (an even split) marked
    const isShare = ["pct", "share", "ratio", "saves", "record_share"].includes(def.kind);
    const rankStep = rankLast > 16 ? 4 : rankLast > 8 ? 2 : 1;
    const rankTicks = [];
    if (isRank) { rankTicks.push(1); for (let r = rankStep; r < rankLast; r += rankStep) if (r > 1) rankTicks.push(r); rankTicks.push(rankLast); }
    const scale = isRank ? { ticks: rankTicks, low: 1, high: rankLast } : isShare ? { ticks: [0, 0.25, 0.5, 0.75, 1], low: 0, high: 1 } : niceTicks(low - ((def.kind === "sum" || def.kind === "add") && low === 0 ? 0 : pad), high + pad);
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const x = g => margin.left + ((g - 1) / Math.max(1, totalGames - 1)) * plotWidth;   // the axis starts at game 1
    const y = v => margin.top + (isRank ? (v - scale.low) / (scale.high - scale.low) : 1 - (v - scale.low) / (scale.high - scale.low)) * plotHeight;

    scale.ticks.forEach(t => {
      svg.appendChild(node("line", { class: "dash-grid", x1: margin.left, x2: margin.left + plotWidth, y1: y(t), y2: y(t) }));
      svg.appendChild(node("text", { class: "dash-tick", x: margin.left - 8, y: y(t) + 4, "text-anchor": "end" }, t.toLocaleString(undefined, { maximumFractionDigits: 3 })));
    });
    const xStep = plotWidth < 160 ? 20 : totalGames > 60 ? 10 : 5;
    // Game 1 and the season's last game, with a tick every few games between (one that would sit too close to the last game, such as 80
    // next to 82 on a narrow chart, is left out)
    const tickGames = [1];
    for (let g = xStep; g < totalGames; g += xStep) if (x(totalGames) - x(g) >= 20) tickGames.push(g);
    if (totalGames > 1) tickGames.push(totalGames);
    for (const g of tickGames) {
      svg.appendChild(node("text", { class: "dash-tick", x: x(g), y: margin.top + plotHeight + 18, "text-anchor": "middle" }, String(g)));
    }
    svg.appendChild(node("rect", { class: "dash-frame", x: margin.left, y: margin.top, width: plotWidth, height: plotHeight }));
    // The title under the axis (the numbers end 21 under it). It is written ten times larger and scaled back down, like the event
    // map's "Attacking": Save Image's library rounds font sizes down, which would shrink the word
    const titleAt = `translate(${margin.left + plotWidth / 2} ${margin.top + plotHeight + 21 + titleDistance}) scale(0.1)`;
    svg.appendChild(node("text", { class: "trend-axis-title", transform: titleAt, "font-size": 140, "text-anchor": "middle", "dominant-baseline": "central" }, "Game"));
    // The stat menu takes the place of the Y axis title, rotated along the axis
    const numberWidth = Math.max(0, ...[...svg.querySelectorAll('.dash-tick[text-anchor="end"]')].map(t => t.getComputedTextLength()));
    statSelect.style.left = `${Math.max(16, margin.left - 8 - numberWidth - titleDistance)}px`;
    statSelect.style.top = `${margin.top + plotHeight / 2}px`;
    statSelect.style.width = `${Math.min(plotHeight, 340)}px`;

    // A missed game is one step of the axis; its stretch of line is a gap, one dash, and a gap
    const step = x(1) - x(0);
    const missedDash = `0 ${(step * 0.3).toFixed(2)} ${(step * 0.4).toFixed(2)} ${(step * 0.3).toFixed(2)}`;
    // A line is broken where it has no value (before the first game for a rate or a percentage)
    // Drawn from the last pill to the first, so the first pill's line ends up on top
    [...lines].reverse().forEach(({ entity, points }) => {
      const color = colorOf(entity.id);
      // The line carries on level through the games the player missed, dashed: each missed game gets a gap, one dash and a gap, centred on the game
      // (where the hover dot sits), and the line is solid up to where the first of them starts. A traded player's line is drawn in each team's colour
      // for the games with that team.
      const half = (x(1) - x(0)) / 2;
      const strokeW = lines.length > 8 ? 1.2 : 1.8;
      const pieces = new Map();   // team -> { solid, dashed, lastKind, endGame }
      const piecesOf = team => { if (!pieces.has(team)) pieces.set(team, { solid: "", dashed: "", start: "", lastKind: null, endGame: -1 }); return pieces.get(team); };
      let prev = null;
      points.filter(p => p.game > 0).forEach(p => {
        if (p.value === null) { prev = null; return; }
        // A player who missed the first game starts with a short dash at the start of the axis, then the usual dash for each missed game
        if (!prev && p.missed && p.game === 1) piecesOf(p.team || "").start += `M${x(1).toFixed(1)} ${y(p.value).toFixed(1)} L${(x(1) + half).toFixed(1)} ${y(p.value).toFixed(1)} `;
        if (prev) {
          const piece = piecesOf(p.team || "");
          const here = `${x(p.game).toFixed(1)} ${y(p.value).toFixed(1)}`;
          // After a missed game the line leaves the level once the dash's gap is over, half a game past the missed game
          const from = `${(x(prev.game) + (prev.missed ? half : 0)).toFixed(1)} ${y(prev.value).toFixed(1)}`;
          const joins = piece.lastKind === "solid" && piece.endGame === prev.game;
          if (p.missed) {
            const py = y(p.value).toFixed(1);
            if (!prev.missed) {
              piece.solid += `${joins ? "L" : `M${from} L`}${(x(p.game) - half).toFixed(1)} ${py} `;
            }
            piece.dashed += `M${(x(p.game) - half).toFixed(1)} ${py} L${(x(p.game) + half).toFixed(1)} ${py} `;
            piece.lastKind = "dash";
          } else {
            piece.solid += joins ? `L${here} ` : `M${from} L${here} `;
            piece.lastKind = "solid";
          }
          piece.endGame = p.game;
        }
        prev = p;
      });
      // The glow: the same line wider and blurred in the glow colour, under the line (an SVG filter, since CSS filters do not apply to SVG shapes in every browser)
      pieces.forEach((piece, team) => {
        const stroke = team && TEAM_COLORS[team] && kind() !== "teams" ? teamColor(team) : color;
        // The glow follows the dashes too: the dashed stretch has its own dashed glow under it
        [[piece.solid, null], [piece.dashed, missedDash]].forEach(([d, dash]) => {
          if (!d) return;
          const glow = { class: "trend-glow", d, fill: "none", stroke: glowOfId(entity.id), "stroke-width": strokeW + 3, opacity: 0.45,
            "stroke-linejoin": "round", "stroke-linecap": dash ? "butt" : "round", filter: "url(#trend-glow)" };
          if (dash) glow["stroke-dasharray"] = dash;
          svg.appendChild(node("path", glow));
        });
        if (piece.solid) svg.appendChild(node("path", { class: "trend-line", d: piece.solid, fill: "none", stroke, "stroke-width": strokeW, "stroke-linejoin": "round", "stroke-linecap": "round" }));
        if (piece.start) {
          const startDash = `${(step * 0.2).toFixed(2)} ${(step * 0.8).toFixed(2)}`;
          svg.appendChild(node("path", { class: "trend-glow", d: piece.start, fill: "none", stroke: glowOfId(entity.id), "stroke-width": strokeW + 3, opacity: 0.45, "stroke-dasharray": startDash, "stroke-linecap": "butt", filter: "url(#trend-glow)" }));
          svg.appendChild(node("path", { class: "trend-line trend-line--missed", d: piece.start, fill: "none", stroke, "stroke-width": strokeW, "stroke-dasharray": startDash, "stroke-linecap": "butt" }));
        }
        if (piece.dashed) svg.appendChild(node("path", { class: "trend-line trend-line--missed", d: piece.dashed, fill: "none", stroke, "stroke-width": strokeW, "stroke-dasharray": missedDash, "stroke-linecap": "butt" }));
      });
      const last = [...points].reverse().find(p => p.value !== null);
      if (last) {
        // The team's logo marks where the line ends, smaller the more lines there are (a line with no team keeps a dot)
        const team = (entity.team || "").split("/").pop();
        if (team) {
          const size = lines.length > 16 ? 15 : lines.length > 8 ? 17 : 22;
          const mode = document.documentElement.classList.contains("dark-mode") ? "dark" : "light";
          svg.appendChild(node("image", { x: x(last.game) - size / 2, y: y(last.value) - size / 2, width: size, height: size, href: `/static/assets/team_logos/${team}_${mode}.svg` }));
        } else {
          svg.appendChild(node("circle", { cx: x(last.game), cy: y(last.value), r: lines.length > 8 ? 2.5 : 4, fill: color }));
        }
        if (kind() !== "teams" && lines.length <= 16) {
          const label = node("text", { class: "trend-end-label", x: x(last.game), y: y(last.value) + 9, "text-anchor": "middle", "dominant-baseline": "central" });
          label.textContent = StatsLabels.text(applied.labels, [entity.name], [entity.id], numbers);
          if (label.textContent) svg.appendChild(label);
        }
      }
    });

    const guide = node("line", { class: "trend-guide", y1: margin.top, y2: margin.top + plotHeight, visibility: "hidden" });
    svg.appendChild(guide);
    const dots = lines.map(line => node("circle", { r: 3, fill: colorOf(line.entity.id), stroke: "var(--bg-section)", "stroke-width": 1.5, visibility: "hidden" }));
    [...dots].reverse().forEach(dot => svg.appendChild(dot));   // layered like their lines
    drawn = { lines, def, x, y, margin, plotWidth, plotHeight, guide, dots };
  }

  // Hover: every line's value at the game under the pointer
  function onMove(event) {
    if (!drawn) return;
    const box = svg.getBoundingClientRect();
    const px = event.clientX - box.left;
    const { margin, plotWidth, lines, def } = drawn;
    if (px < margin.left - 4 || px > margin.left + plotWidth + 4) { hide(); return; }
    const game = Math.min(totalGames, Math.max(1, 1 + Math.round(((px - margin.left) / plotWidth) * Math.max(1, totalGames - 1))));
    drawn.guide.setAttribute("x1", drawn.x(game));
    drawn.guide.setAttribute("x2", drawn.x(game));
    drawn.guide.setAttribute("visibility", "visible");
    tip.innerHTML = "";
    const title = document.createElement("strong");
    title.textContent = `Game ${game}`;
    tip.appendChild(title);
    const rows = lines.map((line, i) => {
      const point = line.points[game];
      const dot = drawn.dots[i];
      const hasValue = point.value !== null;
      dot.setAttribute("visibility", hasValue ? "visible" : "hidden");
      if (hasValue) {
        dot.setAttribute("cx", drawn.x(game)); dot.setAttribute("cy", drawn.y(point.value));
        dot.setAttribute("fill", point.team && TEAM_COLORS[point.team] && kind() !== "teams" ? teamColor(point.team) : colorOf(line.entity.id));
      }
      return { line, point, hasValue };
    });
    // With many lines, the list is the best and the worst at that game, best first
    let shownRows = rows;
    // The team chart's hover always lists every selected team (best first), in two columns when there are many so the list fits; the skater and
    // goalie charts list just the best and the worst when there are many lines
    const allTeams = kind() === "teams";
    const list = document.createElement("div");
    list.className = allTeams && rows.length > 14 ? "dash-tip-list dash-tip-list--columns" : "dash-tip-list";
    if (allTeams) {
      shownRows = [...rows].sort((p, q) => (q.hasValue ? q.point.value : -Infinity) - (p.hasValue ? p.point.value : -Infinity));
    } else if (rows.length > 14) {
      const ranked = [...rows].sort((p, q) => (q.hasValue ? q.point.value : -Infinity) - (p.hasValue ? p.point.value : -Infinity));
      shownRows = [...ranked.slice(0, 7), null, ...ranked.slice(-7)];
    } else if (rows.length > 6) {
      shownRows = [...rows].sort((p, q) => (q.hasValue ? q.point.value : -Infinity) - (p.hasValue ? p.point.value : -Infinity));
    }
    shownRows.forEach(item => {
      const row = document.createElement("span");
      row.className = "dash-tip-row";
      if (!item) { row.textContent = "…"; list.appendChild(row); return; }
      const label = document.createElement("span");
      const swatch = document.createElement("i");
      swatch.className = "trend-swatch";
      swatch.style.backgroundColor = colorOf(item.line.entity.id);
      const entity = entities.find(e => String(e.id) === String(item.line.entity.id));
      label.append(swatch, document.createTextNode(entity ? entity.name : item.line.entity.id));
      const value = document.createElement("b");
      value.textContent = item.hasValue ? formatValue(def, item.point.value) : "-";
      row.append(label, value);
      list.appendChild(row);
    });
    tip.appendChild(list);
    tip.hidden = false;
    const wrap = plotEl.getBoundingClientRect();
    let left = event.clientX - wrap.left + 16;
    let top = event.clientY - wrap.top + 12;
    if (left + tip.offsetWidth > wrap.width - 4) left = event.clientX - wrap.left - tip.offsetWidth - 16;
    if (top + tip.offsetHeight > wrap.height - 4) top = Math.max(4, wrap.height - tip.offsetHeight - 4);
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, top)}px`;
  }

  function hide() {
    tip.hidden = true;
    if (drawn) { drawn.guide.setAttribute("visibility", "hidden"); drawn.dots.forEach(d => d.setAttribute("visibility", "hidden")); }
  }

  svg.addEventListener("mousemove", onMove);
  svg.addEventListener("mouseleave", hide);
  svg.addEventListener("click", onMove);

  // Putting it together
  function writeUrl() {
    const shown = new URLSearchParams({ season: applied.season, stat: statSelect.value });
    shown.set("situation", applied.situation);
    if (rateApplies(statDef())) shown.set("rate", applied.rate);
    if (eachGame()) shown.set("mode", "each");
    if (chosen.length) shown.set("ids", chosen.join(","));
    if (kind() !== "teams") StatsLabels.save(applied.labels, shown);
    window.history.replaceState(null, "", `${dashboardBase}/${kind()}?${shown}`);
  }

  function describe() {
    const def = statDef();
    statusEl.textContent = "";
    field("trend-rate-field").hidden = !rateApplies(def);
    noteEl.textContent = "";
  }

  // What changed decides what is fetched: who or what season needs the rows, anything else only redraws them
  // The spinner shows from the start (the player list loads first) until the newest update is done
  let numbers = {};   // jersey numbers by player id, for the labels at the ends of the lines
  let updates = 0;
  async function update(refetch) {
    const mine = ++updates;
    plotEl.classList.add("is-loading");
    try {
      syncControls();
      if (kind() !== "teams") numbers = await StatsLabels.load(kind());
      await loadEntities();
      if (kind() === "teams") {
        applyPickedTeams();
        if (panelKey !== entityKey) { panelKey = entityKey; renderTeamsPanel(); } else updateTeamsPanel();
      } else {
        chosen = chosen.filter(id => entities.some(e => String(e.id) === String(id)));
        if (!chosen.length && !chosenDefaultsApplied) { chosen = defaultIds(); chosenDefaultsApplied = true; }
      }
      assignColors();
      renderChips();
      if (refetch) { statusEl.textContent = ""; await loadSeries(); }
      loadedOnce = true;
      draw();
      describe();
      writeUrl();
    } catch (error) {
      if (error.name === "AbortError") return;
      statusEl.textContent = "";
    } finally {
      if (mine === updates) plotEl.classList.remove("is-loading");
    }
  }

  let chosenDefaultsApplied = false;
  const params = new URLSearchParams(window.location.search);
  if (pathKind) setChecked(kindInputs, pathKind);
  StatsLabels.restore(form, params);
  seasonSelect.value = params.has("season") && [...seasonSelect.options].some(o => o.value === params.get("season")) ? params.get("season") : seasonSelect.options[0].value;
  if (params.has("situation")) situationSelect.value = params.get("situation");
  if (params.get("mode") === "each") setChecked(modeInputs, params.get("mode"));
  if (params.has("rate") && [...rateSelect.options].some(o => o.value === params.get("rate"))) rateSelect.value = params.get("rate");
  if (params.has("ids")) {
    chosen = params.get("ids").split(",").filter(Boolean).slice(0, maxLines());
    chosenDefaultsApplied = true;
    if (kind() === "teams") { pickedTeams = chosen.slice(); teamDefaultsApplied = true; }
  }
  commit();
  fillStats(params.get("stat"));

  // Data Settings (season, situation, rate, values) opens under the buttons; it always starts closed
  const moreToggle = field("trend-more-toggle");
  const setMore = open => {
    form.classList.toggle("is-more-open", open);
    moreToggle.setAttribute("aria-expanded", String(open));
  };
  moreToggle.addEventListener("click", () => setMore(!form.classList.contains("is-more-open")));
  field("trend-reset-button").addEventListener("click", () => { window.location.href = window.location.pathname; });

  const filtersToggle = field("trend-filters-toggle");
  filtersToggle.addEventListener("click", () => {
    const open = form.classList.toggle("is-open");
    filtersToggle.setAttribute("aria-expanded", String(open));
  });

  StatsSuggest.attach(addInput, () => entities.filter(e => !chosen.includes(String(e.id))).map(e => e.name));
  function addFromInput() {
    const match = entities.find(e => normalize(e.name) === normalize(addInput.value.trim()));
    if (!match || chosen.includes(String(match.id)) || chosen.length >= maxLines()) return;
    chosen = [...chosen, String(match.id)];
    addInput.value = "";
    assignColors();
    update(true);
  }
  addInput.addEventListener("input", () => { clearTimeout(addInput.timer); addInput.timer = setTimeout(addFromInput, 200); });

  let resetOnSubmit = false; // a new season starts the chart over with that season's players
  const settingsSubmit = StatsSubmit.attach(form, document.getElementById("trend-submit-button"), () => {
    commit();
    fillStats(statSelect.value);   // the stats on offer follow the situation
    if (resetOnSubmit) { entityKey = ""; styles = {}; resetOnSubmit = false; }
    update(true);
  });
  form.addEventListener("change", event => {
    const name = event.target.name;
    if (event.target === addInput) return;
    if (name === "kind") {
      chosen = []; chosenDefaultsApplied = false; styles = {};
      pickedTeams = []; teamDefaultsApplied = false;
      settingsSubmit.clear(); resetOnSubmit = false;
      commit(); fillStats(null); update(true); return;
    }
    // Everything in Data Settings waits for the Submit Settings button
    if (!event.target.closest(".stats-more")) return;
    if (name === "season") resetOnSubmit = true;
    settingsSubmit.mark();
  });
  // The stat menu sits on the chart's Y axis, outside the form
  statSelect.addEventListener("change", () => { draw(); describe(); writeUrl(); });
  document.addEventListener("click", event => { const box = field("trend-teams-box"); if (box.open && !box.contains(event.target)) box.open = false; });

  new ResizeObserver(() => { clearTimeout(plotEl.timer); plotEl.timer = setTimeout(() => { draw(); }, 120); }).observe(plotEl);
  new MutationObserver(() => { styles = {}; assignColors(); draw(); renderChips(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  update(true);
})();
