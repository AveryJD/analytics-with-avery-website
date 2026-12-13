#!/usr/bin/env bash
# Render build command: bash build.sh
# Installs the dependencies, pulls the latest published data when DATA_SOURCE is set, then builds the stats database.
set -euo pipefail

pip install -r requirements.txt

if [ -n "${DATA_SOURCE:-}" ]; then
    python sync_data.py pull
else
    echo "DATA_SOURCE is not set: using the data already in the data/ folder."
fi

flask --app app init-db
