# The Analytics With Avery Website

### [analyticswithavery.com](https://analyticswithavery.com)

## Description
The Flask app behind my personal website and hockey analytics portfolio. It ties together my NHL stats collection and player/team/lineup card projects and my schedule genetic algorithm into one site, alongside a hockey analytics blog, methodology write-ups, and my professional background.

### Features
* **Hockey Analytics Blog:** Markdown-based blog posts, checked into the repo (in `content/posts/`) and rendered once into memory at startup, with lazy-loaded WebP images and per-post share images.
* **NHL Player, Team & Lineup Cards:** Interactive pages for generating and comparing NHL player, team, and lineup cards on the fly, built on top of my [nhl-player-cards](https://github.com/AveryJD/nhl-player-cards), [nhl-team-cards](https://github.com/AveryJD/nhl-team-cards), and [nhl-lineup-cards](https://github.com/AveryJD/nhl-lineup-cards) packages, with generated card images cached in memory to keep repeat requests instant.
* **NHL Schedule Genetic Algorithm:** A dedicated page showcasing the optimized schedules, fitness curves, and hyperparameter tuning results from my [nhl-schedule-genetic-algorithm](https://github.com/AveryJD/nhl-schedule-genetic-algorithm) project.
* **Methodologies:** A page walking through the methodologies behind the player/team cards (xG, RAPM, WAR, Elo, SRS), built from my [nhl-analytics-pipeline](https://github.com/AveryJD/nhl-analytics-pipeline) models (not currently public, but will be made available soon), plus a hockey analytics glossary.
* **Profile Pages:** About Me, Education (degree, honours thesis, courses, and awards), Experience (hockey analytics, research, and technical roles), and a CV page with a timeline and downloadable light and dark versions, plus an About Analytics With Avery page, contact information, and social links.
* **Dark Mode:** Site-wide light/dark theme toggle that persists across visits.


## Setup
```bash
pip install -r requirements.txt
flask --app app init-db
gunicorn app:app
```
On Render, use `bash build.sh` as the build command.

### Data
The site reads its data from the `data/` folder. `sync_data.py` keeps that folder in step with the data the nightly pipeline publishes (a folder or an HTTPS address holding the files and a `manifest.json`), so the data does not need to live in git:
```bash
python sync_data.py pull --source <url or folder>   # or set DATA_SOURCE and run: python sync_data.py pull
python sync_data.py manifest <published folder>     # run by the pipeline after it uploads the data
```
`build.sh` runs the pull before building the database whenever `DATA_SOURCE` is set, so a Render deploy (for example from the pipeline's deploy hook) picks up the latest data.


## Acknowledgments
* NHL data collection and modeling (the xG, RAPM, WAR, Elo, and SRS models behind the methodologies page) come from my [nhl-analytics-pipeline](https://github.com/AveryJD/nhl-analytics-pipeline) project.
* Player, team, and lineup card generation, along with their underlying data, come from my [nhl-player-cards](https://github.com/AveryJD/nhl-player-cards), [nhl-team-cards](https://github.com/AveryJD/nhl-team-cards), and [nhl-lineup-cards](https://github.com/AveryJD/nhl-lineup-cards) packages.
* Optimized schedule content comes from my [nhl-schedule-genetic-algorithm](https://github.com/AveryJD/nhl-schedule-genetic-algorithm) project.


## Disclaimer
This site displays hockey analytics content for educational and analytical purposes and is not affiliated with the NHL.
