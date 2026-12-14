# ====================================================================================================
# THE STATS AND DASHBOARDS PAGES AND DATA API
#
# One Flask blueprint (bp) with every stats page (tables, player/goalie/team pages, standings), the dashboards (X vs. Y, compare,
# season trends, event map) and the JSON the pages read. The pages' templates, scripts and styles live in this site (templates/
# stats_and_dashboards, static/js/stats_and_dashboards, static/css/stats_and_dashboards.css); the queries and the database come from
# the stats and dashboards project (stats_dashboard_project).
# ====================================================================================================

# Imports
import gzip
import io
import json
import os
import re
import threading
from collections import OrderedDict
from datetime import date
from functools import lru_cache, wraps

from flask import Blueprint, Response, abort, current_app, jsonify, render_template, request

from stats_dashboard_project.database import (
    read_shots, shot_seasons, read_events, read_game_table, game_seasons, read_player_names, read_stats_range, read_team_meta,
    read_player_rows, read_team_rows, read_team_standings, read_bios, read_bio, read_bio_players, read_standings,
    read_standings_range,
)
from stats_dashboard_project.queries import constants, query_functions
from stats_dashboard_project.queries.constants import AWARDS, TEAM_COLORS, TEAM_NAMES


# Payload cache: the stats, event map, standings and game tables only change when the site is redeployed, so each one is built once and
# kept. Only the gzipped JSON is kept (about a fifth of the size of the JSON itself; a multi-season table can be 90 MB of JSON), and the
# cache as a whole is limited by size, least recently used first, so it can't grow past what a small server has room for.
PAYLOAD_CACHE_MAX_BYTES = int(os.environ.get('PAYLOAD_CACHE_MAX_MB', 40)) * 1024 * 1024
_payload_cache = OrderedDict()
_payload_cache_bytes = 0
_payload_cache_lock = threading.Lock()


def gzip_json(payload):
    """The payload as gzipped JSON, written in pieces so the JSON text itself (up to ~90 MB for a big table) is never held whole in memory."""
    provider = current_app.json
    encoder = json.JSONEncoder(default=provider.default, ensure_ascii=provider.ensure_ascii, sort_keys=provider.sort_keys, separators=(',', ':'))
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode='wb', compresslevel=6, mtime=0) as file:
        batch = []
        for piece in encoder.iterencode(payload):
            batch.append(piece)
            if len(batch) >= 20000:
                file.write(''.join(batch).encode())
                batch.clear()
        file.write(''.join(batch).encode())
    return out.getvalue()


def payload_cache(build):
    """Cache what a function returns (a dict) as gzipped JSON bytes, which is what the function now returns, within the size limit above."""
    @wraps(build)
    def cached(*args):
        global _payload_cache_bytes
        key = (build.__name__, args)
        with _payload_cache_lock:
            if key in _payload_cache:
                _payload_cache.move_to_end(key)
                return _payload_cache[key]
        zipped = gzip_json(build(*args))
        with _payload_cache_lock:
            if key not in _payload_cache:
                _payload_cache[key] = zipped
                _payload_cache_bytes += len(zipped)
            while _payload_cache_bytes > PAYLOAD_CACHE_MAX_BYTES and len(_payload_cache) > 1:
                _, dropped = _payload_cache.popitem(last=False)
                _payload_cache_bytes -= len(dropped)
        return zipped
    return cached


def json_response(zipped):
    """A cached payload as the JSON response, still gzipped for browsers that accept that."""
    if request.accept_encodings['gzip']:
        return Response(zipped, mimetype='application/json', headers={'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding'})
    return Response(gzip.decompress(zipped), mimetype='application/json')

bp = Blueprint('stats', __name__)


# Stats dashboard: allowed values for the filters, checked before anything reaches the database
STATS_SITUATIONS = {'all': 'All Situations', '5v5': 'Even Strength (5v5)', '5v4': 'Power Play (5v4)', '4v5': 'Penalty Kill (4v5)'}


def situations_for(kind: str) -> dict:
    """The strength situations a kind of table offers: every kind has all four (a goalie's 5v4 is the shots faced while their own team is on the power play)."""
    return STATS_SITUATIONS


STATS_RATES = {'total': 'Totals', 'per60': 'Per 60 Minutes', 'per_game': 'Per Game', 'per82': 'Per 82 Games', 'per84': 'Per 84 Games'}
# Lines only have totals and per 60 (a line's games together vary too much for per game or per 82)
LINES_RATES = {key: STATS_RATES[key] for key in ('total', 'per60')}
LINES_MAX_SEASONS = 5
STATS_POSITIONS = {
    'all': 'All Skaters', 'forward': 'Forwards', 'center': 'Centers', 'winger': 'Wingers',
    'left_wing': 'Left Wingers', 'right_wing': 'Right Wingers', 'defenseman': 'Defensemen',
}
STATS_STAT_TYPES = {'individual': 'Individual', 'on_ice': 'On-Ice', 'record': 'Record', 'war': 'GAR/WAR', 'bios': 'Bios'}
# Which stat types each stats page offers (teams have only the one table)
STATS_PAGE_STAT_TYPES = {'skaters': ('individual', 'on_ice', 'war', 'bios'), 'goalies': ('individual', 'record', 'war', 'bios'), 'teams': ('individual',),
                         'lines': ('individual',)}


# The dashboards page of each kind: an X vs. Y plot of any two stats, with the filters that kind's stats page has
DASHBOARD_PAGES = {
    'skaters': {
        'heading': 'NHL Skater Dashboards', 'noun': 'players', 'api': {'individual': '/api/skaters', 'on_ice': '/api/skaters', 'war': '/api/skaters'},
        'show_position': True, 'default_situation': 'all', 'default_min_by': 'toi', 'default_min_value': 200,
        'default_x': 'individual:xg', 'default_y': 'individual:goals',
        'description': 'Plot any two NHL skater stats against each other, with every player shown as their team logo.',
    },
    'goalies': {
        'heading': 'NHL Goalie Dashboards', 'noun': 'goalies', 'api': {'individual': '/api/goalies', 'record': '/api/goalies', 'war': '/api/goalies'},
        'default_situation': 'all', 'default_min_by': 'gp', 'default_min_value': 10,
        'default_x': 'individual:xg_against', 'default_y': 'individual:goals_against',
        'description': 'Plot any two NHL goalie stats against each other, with every goalie shown as their team logo.',
    },
    'lines': {
        'heading': 'NHL Line Dashboards', 'noun': 'lines', 'api': {'individual': '/api/lines'},
        'show_line_type': True, 'show_strength': True, 'locked_situation': '5v5',
        'default_min_by': 'toi', 'default_min_value': 50,
        'default_x': 'individual:xgf', 'default_y': 'individual:xga',
        'description': 'Plot any two NHL line stats against each other, with every forward line, defense pair or special teams unit shown as its team logo.',
    },
    'teams': {
        'heading': 'NHL Team Dashboards', 'noun': 'teams', 'api': {'individual': '/api/teams'},
        'default_situation': 'all', 'default_min_by': 'toi', 'default_min_value': 1,
        'default_x': 'individual:xgf', 'default_y': 'individual:xga',
        'description': 'Plot any two NHL team stats against each other, with every team shown as its logo.',
    },
}


# The Compare dashboard: what each kind of comparison starts with
COMPARE_DEFAULTS = {
    'skaters': {'situation': 'all', 'stat_type': 'individual'},
    'goalies': {'situation': 'all', 'stat_type': 'record'},
    'lines': {'situation': '5v5', 'stat_type': 'individual'},
    'teams': {'situation': '5v5', 'stat_type': 'individual'},
}


@bp.route('/dashboards/compare/<string:kind>')
def dashboards_compare(kind):
    if kind not in DASHBOARD_PAGES:
        abort(404)
    seasons, _ = stats_options()
    return render_template(
        'stats_and_dashboards/dashboards/compare.html',
        seasons=seasons,
        team_names=TEAM_NAMES,
        situations=STATS_SITUATIONS,
        rates=STATS_RATES,
        positions=STATS_POSITIONS,
        stat_types=STATS_STAT_TYPES,
        defaults=COMPARE_DEFAULTS,
        description='Compare two NHL skaters, goalies, lines or teams stat by stat, with the better value in each stat highlighted and a tally of who leads in more.',
    )


@bp.route('/dashboards/season-trends/<string:kind>')
def dashboards_season_trends(kind):
    if kind not in ('skaters', 'goalies', 'teams'):   # there are no lines to follow game by game
        abort(404)
    seasons = sorted(game_seasons(), reverse=True)
    # The teams of each conference and division in each season, for the team groups
    team_meta = get_stats_team_meta()
    groups = {}
    for season, rows in team_meta.groupby('season'):
        groups[season] = {
            'conferences': {name: sorted(group['team']) for name, group in rows.groupby('conference')},
            'divisions': {name: sorted(group['team']) for name, group in rows.groupby('division')},
        }
    return render_template(
        'stats_and_dashboards/dashboards/season_trends.html',
        seasons=seasons,
        team_names=TEAM_NAMES,
        team_groups=groups,
        rates=STATS_RATES,
        team_colors={team: [list(primary), list(secondary)] for team, (primary, secondary) in TEAM_COLORS.items()},
        description='Follow any NHL skaters, goalies or teams through a season, game by game: totals building up, or averages over the last few games.',
    )


@bp.route('/dashboards/event-map/<string:kind>')
def dashboards_event_map(kind):
    if kind not in DASHBOARD_PAGES:
        abort(404)
    seasons, scopes_by_season = stats_options()
    available = set(shot_seasons())
    return render_template(
        'stats_and_dashboards/dashboards/event_map.html',
        kind=kind,
        seasons=[s for s in seasons if s in available] or seasons,
        scopes_by_season=scopes_by_season,
        team_names=TEAM_NAMES,
        situations={key: STATS_SITUATIONS[key] for key in ('all', '5v5', '5v4', '4v5')},
        shot_results=[(key, constants.SHOT_RESULT_NAMES[key]) for key in constants.SHOT_RESULTS],
        events=list(constants.EVENT_MAP_NAMES.items()),
        description='Map the shots, hits, giveaways, takeaways and penalties of any NHL skater, line or team (and the shots faced by any goalie) on the whole rink.',
    )


@bp.route('/dashboards/scatter/<string:kind>')
def dashboards_kind(kind):
    if kind not in DASHBOARD_PAGES:
        abort(404)
    seasons, scopes_by_season = stats_options()
    return render_template(
        'stats_and_dashboards/dashboards/scatter.html',
        kind=kind,
        page=DASHBOARD_PAGES[kind],
        seasons=seasons,
        scopes_by_season=scopes_by_season,
        team_names=TEAM_NAMES,
        situations=situations_for(kind),
        rates=LINES_RATES if kind == 'lines' else STATS_RATES,
        positions=STATS_POSITIONS,
        stat_type_labels=STATS_STAT_TYPES,
    )

# Each stats page: what it shows and which filters apply to it
STATS_PAGES = {
    'skaters': {
        'heading': 'NHL Skater Stats', 'noun': 'players', 'initial_sort': 'points',
        'show_position': True, 'show_min_gp': True, 'show_stat_type': True, 'show_aggregate_teams': True,
        'show_war_view': True, 'show_bios': True,
        'description': 'Sortable NHL skater stats for every season since 2009-10. Filter by team, position, and situation, with totals or per-60, per-game, and per-82 rates.',
        'keywords': 'NHL skater stats, NHL player stats, 5v5 stats, per 60 stats, ixG',
    },
    'goalies': {
        'heading': 'NHL Goalie Stats', 'noun': 'goalies', 'initial_sort': 'gsax',
        'show_position': False, 'show_min_gp': True, 'show_stat_type': True, 'show_aggregate_teams': True,
        'show_war_view': True, 'show_bios': True,
        'description': 'Sortable NHL goalie stats for every season since 2009-10, including save percentage by shot danger and goals saved above expected.',
        'keywords': 'NHL goalie stats, save percentage, GSAx, goals saved above expected, high danger save percentage',
    },
    'lines': {
        'heading': 'NHL Line Stats', 'noun': 'lines', 'initial_sort': 'toi', 'default_min_by': 'toi', 'default_min_value': 20,
        'show_position': False, 'show_min_gp': False, 'show_stat_type': False, 'show_aggregate_teams': False,
        'show_line_type': True, 'show_strength': True, 'locked_situation': '5v5',
        'description': 'On-ice stats for NHL forward lines and defense pairs since 2009-10: shot attempts, goals, expected goals, and danger-zone chances for and against.',
        'keywords': 'NHL line stats, NHL forward lines, NHL defense pairs, line combinations, Corsi, expected goals',
    },
    'teams': {
        'heading': 'NHL Team Stats', 'noun': 'teams', 'initial_sort': 'xgf_pct', 'default_situation': '5v5',
        'show_position': False, 'show_min_gp': False, 'show_stat_type': False, 'show_aggregate_teams': False,
        'show_team_views': True,
        'description': 'Sortable NHL team stats for every season since 2009-10, including shot attempt, expected goal, and scoring chance shares by situation.',
        'keywords': 'NHL team stats, Corsi, Fenwick, expected goals, scoring chances, PDO',
    },
}


def stats_options():
    team_meta = get_stats_team_meta()

    # Teams, divisions and conferences per season, so the team-scope filter can follow the chosen season
    scopes_by_season = {}
    for season, group in team_meta.groupby('season'):
        scopes_by_season[season] = {
            'teams': sorted(group['team']),
            'divisions': sorted(group['division'].unique()),
            'conferences': sorted(group['conference'].unique()),
            # Who is in each division and conference that season, so the team picker's presets can select them
            'division_teams': {d: sorted(part['team']) for d, part in group.groupby('division')},
            'conference_teams': {c: sorted(part['team']) for c, part in group.groupby('conference')},
        }
    return sorted(team_meta['season'].unique(), reverse=True), scopes_by_season


def render_stats_page(kind):
    seasons, scopes_by_season = stats_options()
    return render_template(
        'stats_and_dashboards/stats/table.html',
        kind=kind,
        page=STATS_PAGES[kind],
        seasons=seasons,
        scopes_by_season=scopes_by_season,
        team_names=TEAM_NAMES,
        situations=situations_for(kind),
        rates=LINES_RATES if kind == 'lines' else STATS_RATES,
        positions=STATS_POSITIONS,
        stat_types={key: STATS_STAT_TYPES[key] for key in STATS_PAGE_STAT_TYPES[kind]},
        line_types=constants.LINE_TYPES,
        countries=bio_countries(kind) if STATS_PAGES[kind].get('show_bios') else [],
    )


@bp.route('/stats/skaters')
def stats_skaters():
    return render_stats_page('skaters')


@bp.route('/stats/goalies')
def stats_goalies():
    return render_stats_page('goalies')


@bp.route('/stats/teams')
def stats_teams():
    return render_stats_page('teams')


@bp.route('/stats/lines')
def stats_lines():
    return render_stats_page('lines')


# Player, goalie, and team pages share one template; this is what differs between them
STATS_ENTITY_PAGES = {
    'player': {'noun': 'skaters', 'back_url': '/stats/skaters', 'back_label': 'Back to Skater Stats'},
    'goalie': {'noun': 'goalies', 'back_url': '/stats/goalies', 'back_label': 'Back to Goalie Stats'},
    'team': {'noun': 'teams', 'back_url': '/stats/teams', 'back_label': 'Back to Team Stats'},
}


# The awards on a player's page: (bio field, full award name), in the order of the bios table
AWARD_NAMES = [(field, name) for field, name in AWARDS.values()]


def ordinal(number):
    """
    A number with its ending, like 1st, 2nd or 23rd.

    :param number: A positive whole number
    :return: The number as text with its ending
    """
    ending = 'th' if 10 <= number % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(number % 10, 'th')
    text = f'{number}{ending}'
    return text


def build_player_bio(player_id, kind):
    """
    A skater's or goalie's bio as (label, value) pairs for their page, leaving out whatever the bio doesn't have.
    The awards come as a list of (award name, times won) pairs.

    :param player_id: NHL player ID
    :param kind: 'skaters' or 'goalies'
    :return: A list of (label, value) pairs, or None if there is no bio
    """
    bio = read_bio(player_id, kind)
    if bio is None:
        return None

    def value(key):
        v = bio.get(key)
        return None if v is None or (isinstance(v, float) and v != v) else v

    pairs = []
    born = date.fromisoformat(value('birth_date')) if value('birth_date') else None
    if value('sweater_number'):
        pairs.append(('Jersey Number', f"#{int(value('sweater_number'))}"))
    if born:
        today = date.today()
        pairs.append(('Age', str(today.year - born.year - ((today.month, today.day) < (born.month, born.day)))))
    if born:
        pairs.append(('Born', f"{born.strftime('%B')} {born.day}, {born.year}"))
    place = [value('birth_city'), value('birth_state_province'), constants.COUNTRY_NAMES.get(value('birth_country'), value('birth_country'))]
    if any(place):
        pairs.append(('Birthplace', ', '.join(p for p in place if p)))
    if value('height_in'):
        inches = int(value('height_in'))
        centimeters = f" ({int(value('height_cm'))} cm)" if value('height_cm') else ''
        pairs.append(('Height', f"{inches // 12}'{inches % 12}\"{centimeters}"))
    if value('weight_lb'):
        kilograms = f" ({int(value('weight_kg'))} kg)" if value('weight_kg') else ''
        pairs.append(('Weight', f"{int(value('weight_lb'))} lb{kilograms}"))
    if value('shoots_catches'):
        pairs.append(('Catches' if kind == 'goalies' else 'Shoots', value('shoots_catches')))
    if value('draft_year'):
        spot = []
        if value('draft_round'):
            spot.append(f"Round {int(value('draft_round'))}")
        if value('draft_pick_in_round'):
            spot.append(f"Pick {int(value('draft_pick_in_round'))}")
        if value('draft_overall_pick'):
            spot.append(f"{ordinal(int(value('draft_overall_pick')))} Overall")
        team = TEAM_NAMES.get(value('draft_team'), value('draft_team'))
        drafted = ', '.join(p for p in (str(int(value('draft_year'))), team) if p)
        pairs.append(('Draft', f"{', '.join(spot)} ({drafted})" if spot else drafted))
    else:
        pairs.append(('Draft', 'Undrafted'))
    awards = [(name, int(value(field))) for field, name in AWARD_NAMES if value(field)]
    if awards:
        pairs.append(('Awards', awards))
    return pairs


def render_stats_entity(kind, entity_id, name, seasons, bio=None):
    return render_template(
        'stats_and_dashboards/stats/entity.html',
        kind=kind,
        page=STATS_ENTITY_PAGES[kind],
        entity_id=entity_id,
        name=name,
        seasons=sorted(seasons, reverse=True),
        bio=bio,
        team_names=TEAM_NAMES,
        situations=situations_for(kind),
        rates=STATS_RATES,
        stat_types={key: STATS_STAT_TYPES[key] for key in TREND_TABLES[kind]},
    )


@bp.route('/stats/player/<int:player_id>')
def stats_player(player_id):
    history = query_functions.get_player_history(read_player_rows(player_id, 'all'), player_id, 'all', 'total')
    if history is None:
        abort(404)

    return render_stats_entity('player', player_id, history['player'], [s['season'] for s in history['seasons']],
                               build_player_bio(player_id, 'skaters'))


@bp.route('/stats/goalie/<int:player_id>')
def stats_goalie(player_id):
    history = query_functions.get_player_history(read_player_rows(player_id, 'all', 'goalie_stats'), player_id, 'all',
                                             'total', 'goalies')
    if history is None:
        abort(404)

    return render_stats_entity('goalie', player_id, history['player'], [s['season'] for s in history['seasons']],
                               build_player_bio(player_id, 'goalies'))


@bp.route('/stats/team/<string:team>')
def stats_team(team):
    history = query_functions.get_team_history(read_team_rows(team, 'all'), team, 'all', 'total')
    if history is None:
        abort(404)

    name = TEAM_NAMES.get(team, team)
    return render_stats_entity('team', team, name, [s['season'] for s in history['seasons']])


# Which stats table and query table each kind of entity page charts, for each stat type it offers
TREND_TABLES = {
    'player': {'individual': ('skater_individual', 'skaters'), 'on_ice': ('skater_on_ice', 'skaters_on_ice'), 'war': ('skater_war', 'skaters_war')},
    'goalie': {'individual': ('goalie_stats', 'goalies'), 'record': ('goalie_record', 'goalies_record'), 'war': ('goalie_war', 'goalies_war')},
    'team': {'individual': ('team_stats', 'teams')},
}


@lru_cache(maxsize=64)
def trend_ranges(kind, situation, rate, stat_type='individual'):
    """One y-axis range per trend stat, covering every player (or team) over every season, so charts share a scale."""
    table, table_key = TREND_TABLES[kind][stat_type]
    seasons = sorted(get_stats_team_meta()['season'].unique())
    return query_functions.get_trend_ranges(read_stats_range(table, seasons[0], seasons[-1], situation), table_key, situation, rate)


def history_response(history, kind=None):
    if not history:
        return jsonify({'error': 'Not found'}), 404
    if kind:
        history['ranges'] = trend_ranges(kind, history['meta']['situation'], history['meta']['rate'], history['meta'].get('stat_type', 'individual'))
    return jsonify(history)


def history_args(kind):
    """
    Read and check the situation, rate and stat type for a history request.

    :param kind: 'player', 'goalie' or 'team'
    :return: (situation, rate, stat_type), or None if invalid. WAR has no situation split, so it is always 'all'.
    """
    situation = request.args.get('situation', '5v5')
    rate = request.args.get('rate', 'per60')
    stat_type = request.args.get('stat_type', 'individual')
    if situation not in STATS_SITUATIONS or rate not in STATS_RATES or stat_type not in TREND_TABLES[kind]:
        return None
    if stat_type == 'record':
        return 'all', 'total', stat_type   # a record is whole-game wins and losses: no situation or rate
    return ('all' if stat_type == 'war' else situation), rate, stat_type


def player_history_response(player_id, kind):
    """A skater's or goalie's season-by-season stats of the stat type asked for (individual, on-ice or WAR)."""
    args = history_args(kind)
    if not args:
        return jsonify({'error': 'Invalid situation, rate or stat type'}), 400
    situation, rate, stat_type = args
    table, table_key = TREND_TABLES[kind][stat_type]
    aggregate_teams = request.args.get('aggregate_teams', '1') != '0'
    history = query_functions.get_player_history(read_player_rows(player_id, situation, table), player_id, situation, rate, table_key,
                                             aggregate_teams=aggregate_teams)
    if history:
        history['meta']['stat_type'] = stat_type
    return history_response(history, kind)


@bp.route('/api/player/<int:player_id>')
def api_player(player_id):
    return player_history_response(player_id, 'player')


@bp.route('/api/goalie/<int:player_id>')
def api_goalie(player_id):
    return player_history_response(player_id, 'goalie')


@bp.route('/api/team/<string:team>')
def api_team(team):
    args = history_args('team')
    if not args:
        return jsonify({'error': 'Invalid situation, rate or stat type'}), 400
    return history_response(query_functions.get_team_history(read_team_rows(team, args[0]), team, *args[:2]), 'team')


@lru_cache(maxsize=1)
def standings_availability(seasons):
    """Which standings views each season has: the 2020-21 season had no conferences, and the wild card format only ran in some seasons."""
    standings = read_standings_range(min(seasons), max(seasons))
    availability = {}
    for season, part in standings.groupby('season'):
        availability[season] = {
            'conference': bool((part['conference_rank'] > 0).any()),
            'wildcard': bool((part['wildcard_rank'] > 0).any()),
        }
    return availability


@bp.route('/stats/standings')
def stats_standings():
    seasons, _ = stats_options()
    return render_template(
        'stats_and_dashboards/stats/standings.html',
        seasons=seasons,
        team_names=TEAM_NAMES,
        groupings=constants.STANDINGS_GROUPS,
        availability=standings_availability(tuple(seasons)),
    )


@payload_cache
def build_standings_payload(season, group_by):
    """Build one standings payload; cached (see payload_cache) since standings only change on a redeploy."""
    payload = query_functions.get_standings_table(read_standings(season), season, group_by, get_stats_team_meta())
    return payload


@bp.route('/api/team/<string:team>/standings')
def api_team_standings(team):
    standings = read_team_standings(team)
    if standings.empty:
        return jsonify({'error': f'No standings for {team}'}), 404
    return jsonify(query_functions.get_team_standings_history(standings, get_stats_team_meta()))


@bp.route('/api/standings')
def api_standings():
    seasons = set(get_stats_team_meta()['season'])
    season = request.args.get('season') or max(seasons)
    group_by = request.args.get('group_by', 'wildcard')

    if season not in seasons:
        return jsonify({'error': f'Unknown season: {season}'}), 400
    if group_by not in constants.STANDINGS_GROUPS:
        return jsonify({'error': 'Invalid grouping'}), 400

    try:
        zipped = build_standings_payload(season, group_by)
    except ValueError as error:
        return jsonify({'error': str(error)}), 400
    except Exception:
        current_app.logger.exception('Standings API failed for %s', request.full_path)
        return jsonify({'error': 'Something went wrong loading the standings. Try a different season.'}), 500

    return json_response(zipped)


# Each kind of player's bios, read once (they only change on a redeploy), and the birth countries they have
@lru_cache(maxsize=2)
def get_bios(kind):
    return read_bios(kind)


def bio_countries(kind):
    """The birth countries in a kind of player's bios as (name, code) pairs, sorted by name, for the Birth Country filter."""
    codes = get_bios(kind)['birth_country'].dropna().unique()
    return sorted({constants.COUNTRY_NAMES.get(c, c): c for c in codes}.items())


@lru_cache(maxsize=1)
def get_stats_team_meta():
    return read_team_meta()


@payload_cache
def build_stats_payload(kind, season, season_end, team_scope, position, situation, rate, min_gp, min_toi,
                        aggregate_seasons, aggregate_teams, stat_type, line_type='F', war_view='simple', country='all',
                        venue='all', date_from='', date_to='', last_n=0):
    """
    Build one stats table payload. Cached (see payload_cache), since the stats only change when the site is
    redeployed; kept gzipped because a multi-season table with a row per season is large.
    """
    team_meta = get_stats_team_meta()
    games_filtered = query_functions.supported(kind, stat_type) and query_functions.is_active(venue, date_from, date_to, last_n)

    def season_rows(table):
        """The season table's rows for the range, rebuilt from the games that pass the game filters when any is set."""
        rows = read_stats_range(table, season, season_end, situation)
        if not games_filtered:
            return rows
        seasons = [s for s in game_seasons() if season <= s <= season_end]
        return query_functions.apply_game_filters(rows, kind, stat_type, seasons, situation, venue, date_from, date_to, last_n, read_game_table)

    if stat_type == 'bios':
        payload = query_functions.get_bios_table(
            get_bios(kind), read_bio_players(season, season_end, kind), season, team_scope, position, 'all', country,
            season_end=season_end, team_meta=team_meta, kind=kind, min_gp=min_gp, min_toi=min_toi)
    elif kind == 'skaters':
        table = {'individual': 'skater_individual', 'on_ice': 'skater_on_ice', 'war': 'skater_war'}[stat_type]
        payload = query_functions.get_skater_table(
            season_rows(table), season, team_scope, position, situation, rate,
            team_meta, min_gp, season_end=season_end, min_toi=min_toi, aggregate_seasons=aggregate_seasons,
            aggregate_teams=aggregate_teams, stat_type=stat_type, war_view=war_view)
    elif kind == 'goalies':
        table = {'war': 'goalie_war', 'record': 'goalie_record'}.get(stat_type, 'goalie_stats')
        payload = query_functions.get_goalie_table(
            season_rows(table), season, team_scope, situation, rate,
            team_meta, min_gp, season_end=season_end, min_toi=min_toi, aggregate_seasons=aggregate_seasons,
            aggregate_teams=aggregate_teams, stat_type=stat_type, war_view=war_view)
    elif kind == 'lines':
        payload = query_functions.get_lines_table(
            read_stats_range('lines', season, season_end, situation), season, team_scope, line_type, situation, rate,
            team_meta, min_gp, season_end=season_end, min_toi=min_toi, aggregate_seasons=aggregate_seasons)
    else:
        payload = query_functions.get_team_table(
            query_functions.add_team_wins(season_rows('team_stats'), read_standings_range(season, season_end)), season, team_scope, situation, rate,
            team_meta, season_end=season_end, min_toi=min_toi, aggregate_seasons=aggregate_seasons)

    if games_filtered:
        payload['meta']['game_filter'] = {'venue': venue, 'date_from': date_from, 'date_to': date_to, 'last_n': last_n}

    return payload


def stats_api(kind):
    seasons = set(get_stats_team_meta()['season'])
    season = request.args.get('season_start') or request.args.get('season') or max(seasons)
    season_end = request.args.get('season_end') or season
    position = request.args.get('position', 'all') if kind == 'skaters' else 'all'
    situation = request.args.get('situation', 'all')
    rate = request.args.get('rate', 'total')
    stat_type = request.args.get('stat_type', 'individual')
    team_scope = request.args.get('team_scope', 'all')
    aggregate_seasons = request.args.get('aggregate_seasons', '1') != '0'
    aggregate_teams = request.args.get('aggregate_teams', '1') != '0'
    line_type = request.args.get('line_type', 'F')
    war_view = request.args.get('war_view', 'simple')
    country = request.args.get('country', 'all')

    try:
        min_gp = max(int(request.args.get('min_gp', 1)), 0)
        min_toi = max(float(request.args.get('min_toi', 1)), 1)
    except ValueError:
        return jsonify({'error': 'min_gp and min_toi must be numbers'}), 400

    # Game filters: home or away, a date range, and the last N games (blank or 0 for every game)
    venue = request.args.get('venue', 'all')
    date_from = request.args.get('date_from', '')
    date_to = request.args.get('date_to', '')
    try:
        last_n = max(int(request.args.get('last_n') or 0), 0)
    except ValueError:
        return jsonify({'error': 'last_n must be a whole number'}), 400
    if venue not in constants.VENUES:
        return jsonify({'error': f'Invalid venue: {venue!r}'}), 400
    if any(d and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', d) for d in (date_from, date_to)):
        return jsonify({'error': 'Dates must look like 2025-12-31'}), 400
    if not query_functions.supported(kind, stat_type):
        venue, date_from, date_to, last_n = 'all', '', '', 0  # no game-by-game version of this table; keeps the cache from filling with copies

    if season not in seasons or season_end not in seasons:
        return jsonify({'error': f'Unknown season: {season} to {season_end}'}), 400
    if season_end < season:
        return jsonify({'error': 'The ending season is before the starting season'}), 400
    # A line table has a row for every line of every season (about 77,000 rows over all of them), which takes too much memory to build for a long range
    if kind == 'lines' and sum(season <= s <= season_end for s in seasons) > LINES_MAX_SEASONS:
        return jsonify({'error': f'Lines can be shown for up to {LINES_MAX_SEASONS} seasons at a time. Pick a shorter range.', 'plain': True}), 400
    if kind == 'lines' and rate not in LINES_RATES:
        return jsonify({'error': 'Lines only have totals and per 60'}), 400
    if position not in STATS_POSITIONS or situation not in STATS_SITUATIONS or rate not in STATS_RATES:
        return jsonify({'error': 'Invalid position, situation, or rate'}), 400
    if stat_type not in STATS_PAGE_STAT_TYPES[kind]:
        return jsonify({'error': f'stat_type {stat_type!r} is not available here'}), 400
    if line_type not in constants.LINE_TYPES:
        return jsonify({'error': f'Invalid line type: {line_type!r}'}), 400
    if war_view not in ('simple', 'advanced', 'all'):
        return jsonify({'error': f'Invalid WAR view: {war_view!r}'}), 400
    if stat_type != 'war' or kind not in ('skaters', 'goalies'):
        war_view = 'simple'  # only the skater and goalie WAR tables have an advanced view; keeps the cache from filling with copies
    if stat_type == 'record':
        situation, rate = 'all', 'total'  # a record is wins and losses over whole games: no situation or rate
    if stat_type == 'war':
        situation = 'all'  # WAR is estimated for the whole season, so it has no situation split
    if stat_type == 'bios':
        # Bios have no situation, rate or aggregation; fixing them keeps the cache from filling with copies
        situation, rate, war_view, aggregate_seasons, aggregate_teams = 'all', 'total', 'simple', True, True
        if country != 'all' and country not in {code for _, code in bio_countries(kind)}:
            return jsonify({'error': f'Unknown birth country: {country!r}'}), 400
    else:
        country = 'all'
    if kind == 'lines':
        situation = constants.LINE_TYPE_SITUATIONS[line_type]  # each kind of line has its one situation

    try:
        zipped = build_stats_payload(kind, season, season_end, team_scope, position, situation, rate, min_gp,
                                           min_toi, aggregate_seasons, aggregate_teams, stat_type, line_type, war_view, country,
                                           venue, date_from, date_to, last_n)
    except ValueError as error:
        return jsonify({'error': str(error)}), 400
    except Exception:
        # Always answer the page with JSON it can show, never an HTML error page
        current_app.logger.exception('Stats API failed for %s', request.full_path)
        return jsonify({'error': 'Something went wrong loading these stats. Try different filters.'}), 500

    return json_response(zipped)


# Shot map: the shots of a skater, goalie, line or team
def shot_args():
    """Read and check the shot map's season range; returns (season, season_end) or an error response."""
    available = shot_seasons()
    if not available:
        return None, (jsonify({'error': 'There is no shot data on this site yet'}), 404)
    season = request.args.get('season') or available[-1]
    season_end = request.args.get('season_end') or season
    if season not in available or season_end not in available:
        return None, (jsonify({'error': f'No shot data for {season} to {season_end}'}), 400)
    if season_end < season:
        return None, (jsonify({'error': 'The ending season is before the starting season'}), 400)
    return (season, season_end), None


@payload_cache
def build_shot_payload(kind, entity, season, season_end, situation, side, line_type, team, event='shots'):
    """One event map payload, cached (see payload_cache) because the events only change when the site is redeployed."""
    events = read_events(season, season_end) if event != 'shots' else None
    if events is not None and events.empty:
        raise ValueError(f'There is no {event.replace("_", " ")} data for {season} to {season_end} yet')
    payload = query_functions.get_event_map(read_shots(season, season_end) if event == 'shots' else None, events, event, kind, entity, situation, side,
                                        line_type, team)
    names = read_player_names()
    ids = {shot[3] for shot in payload['shots']} | {shot[4] for shot in payload['shots'] if shot[4]}
    payload['names'] = {str(i): names.get(i, str(i)) for i in ids}
    return payload


@bp.route('/api/shot-map')
@bp.route('/api/event-map')
def api_shot_map():
    seasons, error = shot_args()
    if error:
        return error
    kind = request.args.get('kind', 'skaters')
    entity = request.args.get('entity', '')
    if not entity:
        return jsonify({'error': 'Pick who to map'}), 400
    try:
        zipped = build_shot_payload(kind, entity, *seasons, request.args.get('situation', 'all'), request.args.get('side', 'for'),
                                          request.args.get('line_type', 'F'), request.args.get('team'), request.args.get('event', 'shots'))
    except (ValueError, TypeError) as error:
        return jsonify({'error': str(error)}), 400
    return json_response(zipped)


@lru_cache(maxsize=64)
def build_shot_entities(kind, season, season_end, line_type, min_toi):
    """
    Who the shot map can map in a range of seasons: skaters (with the teams they shot for), goalies or teams, most shots first,
    or lines (with the line's team and shot count), most ice time first. The map starts on whoever has the most shots.
    """
    names = read_player_names()
    if kind == 'teams':
        counts = read_shots(season, season_end).groupby('team').size().sort_values(ascending=False)
        return [{'id': team, 'name': TEAM_NAMES.get(team, team), 'team': team, 'n': int(n)} for team, n in counts.items()]
    if kind in ('skaters', 'goalies'):
        shots = read_shots(season, season_end)
        column = 'shooter_id' if kind == 'skaters' else 'goalie_id'
        shots = shots.dropna(subset=[column])
        counts = shots.groupby(column).size().sort_values(ascending=False)
        teams = shots.groupby(column)['team' if kind == 'skaters' else 'opponent'].agg(lambda t: '/'.join(dict.fromkeys(t)))
        # A goalie's team is the opponent of the shooters they faced
        return [{'id': int(i), 'name': names.get(int(i), str(i)), 'team': teams.get(i, ''), 'n': int(n)} for i, n in counts.items()]
    payload = query_functions.get_lines_table(
        read_stats_range('lines', season, season_end, constants.LINE_TYPE_SITUATIONS[line_type]), season, 'all', line_type,
        constants.LINE_TYPE_SITUATIONS[line_type], 'total', get_stats_team_meta(), 1, season_end=season_end, min_toi=min_toi,
        aggregate_seasons=True)
    shots = read_shots(season, season_end)
    counts = shots[shots['situation'] == constants.LINE_TYPE_SITUATIONS[line_type]].groupby(['unit', 'team']).size().to_dict()
    return [{'id': '-'.join(str(i) for i in sorted(row['player_ids'])), 'name': row['line'], 'team': row['team'], 'n': row['toi'],
             'shots': int(counts.get((query_functions.unit_id(row['player_ids']), row['team']), 0))}
            for row in sorted(payload['rows'], key=lambda r: -(r['toi'] or 0))]


@bp.route('/api/shot-map/entities')
def api_shot_entities():
    seasons, error = shot_args()
    if error:
        return error
    kind = request.args.get('kind', 'skaters')
    line_type = request.args.get('line_type', 'F')
    if kind not in ('skaters', 'goalies', 'lines', 'teams') or line_type not in constants.LINE_TYPES:
        return jsonify({'error': 'Invalid kind or line type'}), 400
    try:
        min_toi = max(float(request.args.get('min_toi', 20)), 1)
    except ValueError:
        return jsonify({'error': 'min_toi must be a number'}), 400
    return jsonify({'entities': build_shot_entities(kind, *seasons, line_type, min_toi)})


# Season trends: a season's games, one after another
def game_args():
    """Read and check the kind, season and situation of a game-by-game request; returns (kind, season, situation) or an error response."""
    kind = request.args.get('kind', 'skaters')
    season = request.args.get('season') or (game_seasons() or [None])[-1]
    situation = request.args.get('situation', 'all')
    if kind not in constants.GAME_KINDS or situation not in constants.GAME_SITUATIONS:
        return None, (jsonify({'error': 'Invalid kind or situation'}), 400)
    if season not in game_seasons():
        return None, (jsonify({'error': f'No game-by-game data for {season}'}), 400)
    return (kind, season, situation), None


@lru_cache(maxsize=64)
def build_game_entities(kind, season):
    """
    Who can be followed through a season: the skaters or goalies who played (with their teams), or the teams. They come best first (most points
    for skaters and teams, most wins and then ice time for goalies), which is who the chart starts with.
    """
    games = read_game_table(season, kind)
    if 'situation' in games.columns:
        games = games[games['situation'] == 'all']
    if kind == 'teams':
        points = games.groupby('team')['points'].sum().sort_values(ascending=False)
        return [{'id': team, 'name': TEAM_NAMES.get(team, team), 'team': team, 'n': float(total)} for team, total in points.items()]
    names = read_player_names()
    if kind == 'goalies':
        games = games.assign(wins=games[['rw', 'otw', 'sow']].sum(axis=1))
    order = ['wins', 'toi'] if kind == 'goalies' else ['points']
    summary = games.groupby('player_id').agg(**{column: (column, 'sum') for column in order},
                                             team=('team', lambda t: '/'.join(dict.fromkeys(t))))
    return [{'id': str(int(pid)), 'name': names.get(int(pid), str(pid)), 'team': row.team, 'n': float(row[order[0]])}
            for pid, row in summary.sort_values(order, ascending=False).iterrows()]


@bp.route('/api/game-series/entities')
def api_game_entities():
    args, error = game_args()
    if error:
        return error
    kind, season, _ = args
    return jsonify({'entities': build_game_entities(kind, season), 'games': query_functions.games_axis(read_game_table(season, kind))})


@payload_cache
def build_game_series(kind, season, situation, ids):
    """A game-by-game payload, cached (see payload_cache)."""
    table = read_game_table(season, kind)
    if kind == 'teams':
        table = query_functions.add_team_standing_columns(table, get_stats_team_meta(), read_standings(season))
    payload = query_functions.get_game_series(table, kind, list(ids), situation)
    names = read_player_names()
    for entity in payload['entities']:
        entity['name'] = TEAM_NAMES.get(entity['id'], entity['id']) if kind == 'teams' else names.get(int(entity['id']), entity['id'])
    return payload


@bp.route('/api/game-series')
def api_game_series():
    args, error = game_args()
    if error:
        return error
    kind, season, situation = args
    ids = tuple(i for i in request.args.get('ids', '').split(',') if i)[:40]
    if not ids:
        return jsonify({'error': 'Pick who to follow'}), 400
    try:
        zipped = build_game_series(kind, season, situation, ids)
    except ValueError as error:
        return jsonify({'error': str(error)}), 400
    return json_response(zipped)


@bp.route('/api/skaters')
def api_skaters():
    return stats_api('skaters')


@bp.route('/api/goalies')
def api_goalies():
    return stats_api('goalies')


@bp.route('/api/teams')
def api_teams():
    return stats_api('teams')


@bp.route('/api/lines')
def api_lines():
    return stats_api('lines')
