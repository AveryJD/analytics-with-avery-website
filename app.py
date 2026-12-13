from flask import Flask, render_template, request, send_file, send_from_directory, Response, url_for, abort, jsonify, redirect
import csv
import hashlib
import io
import logging
import os
import subprocess
import threading
from collections import OrderedDict
from datetime import date
from functools import lru_cache


# The card projects read their card data, fonts, and team logos from this site's data folder
os.environ.setdefault('NHL_CARD_DATA_DIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data'))

# Local development only: when LOCAL_DATA_SOURCE is set (to the published data's address or a folder), bring data/ up to date
# each time the app starts. It can be set in the environment or in a .env.local file next to this one (a line like
# LOCAL_DATA_SOURCE=https://...; the file is git-ignored and never deployed). Render has neither (it pulls its data in build.sh
# from DATA_SOURCE), so the live site is unaffected. The card packages read their fonts from data/ as they are imported, so
# this has to come before the imports below.
_local_settings = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.env.local')
if os.path.isfile(_local_settings):
    with open(_local_settings) as _file:
        for _line in _file:
            _name, _, _value = _line.strip().partition('=')
            if _name == 'LOCAL_DATA_SOURCE' and _value:
                os.environ.setdefault(_name, _value.strip())

DATA_PULLED_FILES = 0
_update_lock = None
if os.environ.get('LOCAL_DATA_SOURCE'):
    import fcntl
    from sync_data import pull as pull_data
    # Held until the databases are rebuilt below, so two local servers starting at once (for example an editor's debugger and flask run)
    # don't both rebuild the same database; the second one waits, finds the data already current, and starts
    os.makedirs(os.environ['NHL_CARD_DATA_DIR'], exist_ok=True)
    _update_lock = open(os.path.join(os.environ['NHL_CARD_DATA_DIR'], '.update.lock'), 'w')
    fcntl.flock(_update_lock, fcntl.LOCK_EX)
    try:
        DATA_PULLED_FILES = pull_data(os.environ['LOCAL_DATA_SOURCE'], os.environ['NHL_CARD_DATA_DIR'])
    except Exception as error:
        print(f'Could not update the local data ({error}); using the data already in data/.')

from blog import POSTS, POSTS_BY_URL, POST_IMAGES_FOLDER
from database.player_card_database import get_player_card_db, delete_player_card_tables, create_player_card_tables, import_player_card_data
from database.team_card_database import get_team_card_db, delete_team_card_tables, create_team_card_tables, import_team_card_data
from stats_dashboard_project import database as stats_database
from stats_dashboard_project.database import delete_stats_dashboard_tables, import_stats_dashboard_data
from stats_and_dashboards import bp as stats_blueprint
from stats_dashboard_project.queries.constants import TEAM_NAMES

from player_card_project.card_generation import make_player_card
from team_card_project.card_generation import make_team_card
from lineup_card_project.card_generation import make_lineup_card


logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')


POSITION_NAMES = {
    'F': 'Forward',
    'D': 'Defense',
    'G': 'Goalie'
}

SCHEDULE_GA_TEAMS = [
    'ANA', 'BOS', 'BUF', 'CGY', 'CAR', 'CHI', 'COL', 'CBJ', 'DAL', 'DET',
    'EDM', 'FLA', 'LAK', 'MIN', 'MTL', 'NSH', 'NJD', 'NYI', 'NYR', 'OTT',
    'PHI', 'PIT', 'SJS', 'SEA', 'STL', 'TBL', 'TOR', 'VAN', 'UTA', 'VGK',
    'WSH', 'WPG',
]


app = Flask(__name__, template_folder='templates', static_folder='static')

# The stats pages, dashboards and data API are this site's (stats_and_dashboards.py and templates/stats_and_dashboards); the queries and database
# come from the stats and dashboards project (stats_dashboard_project), which this site gives its own data folder and database
stats_database.configure(database_path=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'database', 'stats_dashboard_data.db'),
                         csv_folder=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'stats_dashboard_data'))


app.register_blueprint(stats_blueprint)

# Static files are cached by browsers for 30 days (not at all while debugging). Every url_for('static', ...) link gets a ?v=
# version from the file's modified time, so a changed file is fetched again straight away.
STATIC_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
app.get_send_file_max_age = lambda filename: 0 if app.debug else STATIC_MAX_AGE_SECONDS


@lru_cache(maxsize=None)
def _static_version_cached(filename):
    try:
        return str(int(os.path.getmtime(os.path.join(app.static_folder, filename))))
    except OSError:
        return None


@app.url_defaults
def add_static_version(endpoint, values):
    if endpoint == 'static' and 'v' not in values:
        filename = values.get('filename', '')
        version = _static_version_cached.__wrapped__(filename) if app.debug else _static_version_cached(filename)
        if version:
            values['v'] = version


# Methodology tables: the xG project writes the numbers behind each table to a CSV (analysis_outputs/tables/ in that project); copy them into
# static/assets/methodologies/ (next to the plots) and the methodologies page formats them into tables, so no number is typed into the page by hand
METHODOLOGY_TABLE_DIR = os.path.join(app.static_folder, 'assets', 'methodologies')
TOTAL_ROW_SEASONS = ('Total', 'All seasons')


def format_table_value(value, fmt):
    """
    Format one table number from a CSV cell: 'decimal3' (0.799), 'decimal2' (1.00), 'integer' (1,234), 'percent1' (8.1%) or 'percent0' (30%), with a dash for a blank cell.

    :param value: The CSV cell text
    :param fmt: One of the format names above
    :return: The text shown in the table
    """
    if value is None or value.strip() == '':
        return '\u2013'
    if fmt == 'text':
        return value.strip()
    number = float(value)
    if fmt.startswith('decimal'):
        return f'{number:.{int(fmt[len("decimal"):])}f}'
    if fmt.startswith('percent'):
        return f'{100 * number:.{int(fmt[len("percent"):])}f}%'
    return f'{int(round(number)):,}'


def methodology_table(name, fmt, overrides=None):
    """
    Read one methodology table's CSV (first column 'season', optional 'in_sample' column, then one column per number) into rows ready to display.

    :param name: The CSV's file name without '.csv'
    :param fmt: The format name for every number column (see format_table_value)
    :param overrides: An optional {csv column: format name} dict for columns that differ
    :return: A list of {'cells': [str, ...], 'in_sample': bool, 'total': bool} rows, or None if the CSV isn't there
    """
    path = os.path.join(METHODOLOGY_TABLE_DIR, f'{name}.csv')
    if not os.path.exists(path):
        return None
    overrides = overrides or {}
    rows = []
    with open(path, newline='') as f:
        for record in csv.DictReader(f):
            in_sample = str(record.get('in_sample', '')).strip().lower() == 'true'
            numbers = [(column, value) for column, value in record.items() if column not in ('season', 'in_sample')]
            rows.append({
                'cells': [record['season']] + [format_table_value(value, overrides.get(column, fmt)) for column, value in numbers],
                'in_sample': in_sample,
                'total': record['season'] in TOTAL_ROW_SEASONS,
            })
    return rows


app.jinja_env.globals['methodology_table'] = methodology_table


def label_table(name, formats):
    """
    Read one methodology table's CSV (first column 'label', then one column per number) into rows ready to display, for tables whose rows aren't seasons.

    :param name: The CSV's file name without '.csv'
    :param formats: A list of format names (see format_table_value), one per number column in order
    :return: A list of {'cells': [str, ...], 'total': bool} rows, or None if the CSV isn't there
    """
    path = os.path.join(METHODOLOGY_TABLE_DIR, f'{name}.csv')
    if not os.path.exists(path):
        return None
    rows = []
    with open(path, newline='') as f:
        for record in csv.DictReader(f):
            values = [value for column, value in record.items() if column != 'label']
            rows.append({
                'cells': [record['label']] + [format_table_value(value, fmt) for value, fmt in zip(values, formats)],
                'total': record['label'] in TOTAL_ROW_SEASONS,
            })
    return rows


app.jinja_env.globals['label_table'] = label_table


@app.errorhandler(404)
def page_not_found(e):
    return render_template('404.html'), 404


BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# Static pages included in the sitemap: endpoint name -> template file.
SITEMAP_PAGES = {
    'home': 'templates/index.html',
    'profile_about': 'templates/profile/about_me.html',
    'contact': 'templates/profile/contact.html',
    'education': 'templates/profile/education.html',
    'experience': 'templates/profile/experience.html',
    'cv': 'templates/profile/cv.html',
    'content_about': 'templates/profile/about_content.html',
    'socials': 'templates/profile/socials.html',
    'projects': 'templates/projects.html',
    'methodologies': 'templates/methodologies/methodologies.html',
    'blog': 'templates/blog/blog.html',
    'player_cards': 'templates/cards/player_cards.html',
    'team_cards': 'templates/cards/team_cards.html',
    'stats.stats_skaters': 'templates/stats_and_dashboards/stats/table.html',
    'stats.stats_goalies': 'templates/stats_and_dashboards/stats/table.html',
    'stats.stats_teams': 'templates/stats_and_dashboards/stats/table.html',
    'stats.stats_standings': 'templates/stats_and_dashboards/stats/standings.html',
    'stats.stats_lines': 'templates/stats_and_dashboards/stats/table.html',
    'schedule_ga': 'templates/other_projects/schedule_ga.html',
    'interview_analysis': 'templates/other_projects/interview_analysis.html',
}

@lru_cache(maxsize=None)
def get_last_modified(template_path):
    """Return the ISO date of the last git commit that touched a file,
    falling back to today's date if git history isn't available."""
    try:
        result = subprocess.run(
            ['git', 'log', '-1', '--follow', '--format=%ad', '--date=short', '--', template_path],
            capture_output=True, text=True, cwd=BASE_DIR, timeout=5
        )
        date_str = result.stdout.strip()
        if date_str:
            return date_str
    except Exception:
        pass
    return date.today().isoformat()


# In-memory cache for generated card PNGs, keyed by the exact inputs that determine
# a card's output. Cards are deterministic for a given key, so once generated, repeat
# requests (which happen constantly, since the "Generate Card" button re-requests the
# same defaults on page load) are served instantly instead of re-rendering from scratch.
# Bounded with simple LRU eviction so this can't grow without limit.
CARD_IMAGE_CACHE_MAX = int(os.environ.get('CARD_IMAGE_CACHE_MAX', 100))
_card_image_cache = OrderedDict()
_card_image_cache_lock = threading.Lock()


def get_cached_card_image(key):
    with _card_image_cache_lock:
        png_bytes = _card_image_cache.get(key)
        if png_bytes is not None:
            _card_image_cache.move_to_end(key)
        return png_bytes


def set_cached_card_image(key, png_bytes):
    with _card_image_cache_lock:
        _card_image_cache[key] = png_bytes
        _card_image_cache.move_to_end(key)
        while len(_card_image_cache) > CARD_IMAGE_CACHE_MAX:
            _card_image_cache.popitem(last=False)


@app.route('/')
def home():
    return render_template('index.html', posts=POSTS[:2])


@app.route('/robots.txt')
def robots():
    return send_from_directory(BASE_DIR, 'robots.txt', mimetype='text/plain', max_age=24 * 60 * 60)


@app.route('/favicon.ico')
def favicon():
    return send_from_directory(os.path.join(BASE_DIR, 'static', 'assets', 'brand'), 'favicon.ico',
                               mimetype='image/x-icon', max_age=24 * 60 * 60)


@app.route('/post_images/<path:filename>')
def post_image(filename):
    """Blog post images, which are kept with the posts in content/post_images/ (cached like the static files)."""
    return send_from_directory(POST_IMAGES_FOLDER, filename)


@app.route('/static/post_images/<path:filename>')
def old_post_image(filename):
    """Post images used to be served from /static/post_images/; keep links to them (and shared post previews) working."""
    return redirect(url_for('post_image', filename=filename), code=301)


@app.route('/sitemap.xml')
def sitemap():
    urls = []

    # Static pages
    for endpoint, template_path in SITEMAP_PAGES.items():
        urls.append({
            'loc': url_for(endpoint, _external=True),
            'lastmod': get_last_modified(template_path)
        })

    # Methodology pages
    for name, template in METHODOLOGY_PAGES.items():
        urls.append({
            'loc': url_for('methodology', name=name, _external=True),
            'lastmod': get_last_modified('templates/methodologies/' + template)
        })

    # Blog posts
    for post in POSTS:
        urls.append({
            'loc': url_for('blog_post', post_url=post['url'], _external=True),
            'lastmod': post['modified_iso_date']
        })

    xml = ['<?xml version="1.0" encoding="UTF-8"?>']
    xml.append('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')

    for url in urls:
        xml.append(f'''
        <url>
          <loc>{url['loc']}</loc>
          <lastmod>{url['lastmod']}</lastmod>
        </url>
        ''')

    xml.append('</urlset>')
    return Response(''.join(xml), mimetype='application/xml')


@app.route('/profile_about')
def profile_about():
    return render_template('profile/about_me.html')

@app.route('/education')
def education():
    return render_template('profile/education.html')

@app.route('/experience')
def experience():
    return render_template('profile/experience.html')

@app.route('/cv')
def cv():
    return render_template('profile/cv.html')

@app.route('/contact')
def contact():
    return render_template('profile/contact.html')

@app.route('/socials')
def socials():
    return render_template('profile/socials.html')

@app.route('/content_about')
def content_about():
    return render_template('profile/about_content.html')

@app.route('/projects')
def projects():
    return render_template('projects.html')

@app.route('/methodologies')
def methodologies():
    return render_template('methodologies/methodologies.html')


# Each methodology has its own page: URL name -> template
METHODOLOGY_PAGES = {
    'xg': 'xg.html',
    'rapm': 'rapm.html',
    'war': 'war.html',
    'srs': 'srs.html',
    'elo': 'elo.html',
    'glossary': 'glossary.html',
}


@app.route('/methodologies/<name>')
def methodology(name):
    if name not in METHODOLOGY_PAGES:
        abort(404)
    return render_template('methodologies/' + METHODOLOGY_PAGES[name])


@app.route('/schedule_ga')
def schedule_ga():
    teams = sorted(SCHEDULE_GA_TEAMS, key=lambda t: TEAM_NAMES[t])
    return render_template('other_projects/schedule_ga.html', teams=teams, team_names=TEAM_NAMES)

@app.route('/interview_analysis')
def interview_analysis():
    return render_template('other_projects/interview_analysis.html')


# The two newest posts, which the Blog menu in the nav links to (POSTS is sorted newest first)
app.jinja_env.globals['latest_posts'] = POSTS[:2]

@app.route('/blog')
def blog():
    return render_template('blog/blog.html', posts=POSTS)

@app.route('/blog/<string:post_url>')
def blog_post(post_url):
    post = POSTS_BY_URL.get(post_url)
    if not post:
        abort(404)

    logging.info(f"========== Blog post opened: {post['title']} ==========")

    return render_template('blog/blog_post.html', post=post)


@app.route('/player_cards', methods=['GET', 'POST'])
def player_cards():
    with get_player_card_db() as conn:
        seasons = [row['season'] for row in conn.execute(
            'SELECT DISTINCT season FROM player_card_data ORDER BY season DESC'
        )]
        positions = [row['position'] for row in conn.execute(
            'SELECT DISTINCT position FROM player_card_data'
        )]

    selected_card = None
    if request.method == 'POST':
        selected_card = {
            'name': request.form['player'],
            'season': request.form['season'],
            'position': request.form['position'],
            'team': request.form['team'],
            'mode': request.form.get('mode', 'light')
        }

    return render_template(
        'cards/player_cards.html',
        seasons=seasons,
        positions=positions,
        position_names=POSITION_NAMES,
        selected_card=selected_card,
    )


def cacheable_json(data):
    """A JSON response that browsers and CDNs keep but recheck every time (a quick 304 when nothing changed), so a
    redeploy with new data shows up right away."""
    response = jsonify(data)
    response.headers['Cache-Control'] = 'no-cache'
    response.add_etag()
    return response.make_conditional(request)


@app.route('/api/card_players')
def api_card_players():
    """The teams and players of one season, which the player card pickers fetch instead of the page carrying every player."""
    season = request.args.get('season', '')
    with get_player_card_db() as conn:
        rows = conn.execute(
            'SELECT player, team, position FROM player_card_data WHERE season = ? ORDER BY player', (season,)
        ).fetchall()
    if not rows:
        abort(404)

    teams = sorted({row['team'] for row in rows})
    return cacheable_json({
        'teams': {team: TEAM_NAMES.get(team, team) for team in teams},
        'players': [[row['player'], row['team'], row['position']] for row in rows],
    })


# Generated cards are sent as the full-size PNG, so saving one from the page gives the original image. Browsers keep
# them but recheck each time (the ETag makes that a quick 304), so a redeploy with new data replaces old cards at once.
CARD_IMAGE_MAX_AGE_SECONDS = 0


def card_image_response(cache_key, make_card, file_name):
    image_bytes = get_cached_card_image(cache_key)

    if image_bytes is None:
        buf = io.BytesIO()
        make_card().save(buf, format='PNG')
        image_bytes = buf.getvalue()
        set_cached_card_image(cache_key, image_bytes)

    return send_file(
        io.BytesIO(image_bytes),
        mimetype='image/png',
        download_name=f'{file_name}.png'.replace(' ', '_'),
        max_age=CARD_IMAGE_MAX_AGE_SECONDS,
        etag=hashlib.md5(image_bytes).hexdigest(),
        conditional=True,
    )


@app.route('/player_card_image')
def player_card_image():
    player_name = request.args.get('player')
    season = request.args.get('season')
    position = request.args.get('position')
    mode = request.args.get('mode', 'light')

    return card_image_response(
        ('player', player_name, season, position, mode),
        lambda: make_player_card(player_name, season, position, mode=mode, save=False),
        f'{season}_{player_name}_{mode}',
    )


@app.route('/team_cards', methods=['GET', 'POST'])
def team_cards():
    with get_team_card_db() as conn:
        seasons = [row['season'] for row in conn.execute(
            'SELECT DISTINCT season FROM team_card_data ORDER BY season DESC'
        )]

    selected_card = None
    if request.method == 'POST':
        selected_card = {
            'team': request.form['team'],
            'season': request.form['season'],
            'mode': request.form.get('mode', 'light')
        }

    return render_template(
        'cards/team_cards.html',
        seasons=seasons,
        selected_card=selected_card
    )


@app.route('/api/card_teams')
def api_card_teams():
    """The teams of one season, which the team card pickers fetch instead of the page carrying every team-season."""
    season = request.args.get('season', '')
    with get_team_card_db() as conn:
        rows = conn.execute('SELECT team FROM team_card_data WHERE season = ? ORDER BY team', (season,)).fetchall()
    if not rows:
        abort(404)

    return cacheable_json({'teams': [row['team'] for row in rows]})


@app.route('/team_card_image')
def team_card_image():
    team = request.args.get('team')
    season = request.args.get('season')
    mode = request.args.get('mode', 'light')

    return card_image_response(
        ('team', team, season, mode),
        lambda: make_team_card(team, season, mode=mode, save=False),
        f'{season}_{team}_{mode}',
    )


@app.route('/lineup_card_image')
def lineup_card_image():
    season = request.args.get('season')
    mode = request.args.get('mode', 'light')
    team = request.args.get('team')

    return card_image_response(
        ('lineup', team, season, mode),
        lambda: make_lineup_card(team, season, mode=mode, save=False),
        f'{season}_{team}_lineup_{mode}',
    )


def build_databases():
    """Build the player and team card databases and the stats dashboard database from the CSV data."""
    delete_player_card_tables()
    create_player_card_tables()
    import_player_card_data()

    delete_team_card_tables()
    create_team_card_tables()
    import_team_card_data()

    delete_stats_dashboard_tables()
    import_stats_dashboard_data()

    print('Card and stats dashboard databases built.')


@app.cli.command('init-db')
def init_db():
    """Build the player and team card databases and the stats dashboard database from the CSV data."""
    build_databases()


# The databases are built from the data, so new data means rebuilding them (local development only, see the top of this file)
if DATA_PULLED_FILES:
    build_databases()
if _update_lock:
    _update_lock.close()


if __name__ == '__main__':
    debug_mode = os.environ.get('FLASK_DEBUG', '0') == '1'
    app.run(host='0.0.0.0', port=8000, debug=debug_mode)
