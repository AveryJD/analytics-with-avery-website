"""
Keeps the site's data/ folder in step with the data published by the nightly pipeline, so the data does not have to live in git.

The published data is a folder (or a Cloudflare R2 bucket served over HTTPS) holding the data files plus a manifest.json that lists
every file with its size and SHA-256 hash. Two commands, standard library only:

    python sync_data.py manifest SOURCE_DIR       writes SOURCE_DIR/manifest.json (run by the pipeline after it uploads)
    python sync_data.py pull [--source SOURCE]    downloads whatever is new or changed into the site's data/ folder

SOURCE is a base URL (https://...) or a local folder path. Without --source it is read from the DATA_SOURCE environment variable.
The pull only touches files the manifest lists (plus removing files it used to list), and it never leaves a half-written file behind.
If the source can't be reached the pull exits with an error, so a build fails instead of deploying with missing or stale data.
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

SITE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_TARGET = os.path.join(SITE_DIR, 'data')
MANIFEST_NAME = 'manifest.json'
STATE_NAME = '.synced_files.json'          # what the last pull wrote, so files dropped from the manifest can be removed
IGNORED_NAMES = {'.DS_Store', MANIFEST_NAME, STATE_NAME}
RETRIES = 3


# ====================HELPERS====================
def file_hash(path: str) -> str:
    """The SHA-256 hash of a file, read in chunks."""
    digest = hashlib.sha256()
    with open(path, 'rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def is_url(source: str) -> bool:
    """Whether the source is a web address rather than a folder."""
    return source.startswith(('http://', 'https://'))


def open_source(source: str, relative_path: str, version: str = None):
    """
    Open one file of the source for reading, retrying a few times on network errors.

    :param source: a base URL or a local folder
    :param relative_path: the file's path inside the source, using forward slashes
    :param version: the data version being pulled, added to the address so a CDN in front of the data (Cloudflare keeps files for hours)
                    can't answer with an older copy of a file that has changed; without one (the manifest) the address is made new each time
    :return: a binary file-like object
    """
    if not is_url(source):
        return open(os.path.join(source, *relative_path.split('/')), 'rb')
    url = source.rstrip('/') + '/' + urllib.parse.quote(relative_path) + '?v=' + (version or f'{time.time_ns()}')
    for attempt in range(1, RETRIES + 1):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'awa-data-sync'}), timeout=60)
        except (urllib.error.URLError, TimeoutError):
            if attempt == RETRIES:
                raise
            time.sleep(2 * attempt)


# ====================MANIFEST====================
def build_manifest(source_dir: str) -> dict:
    """
    List every data file under a folder with its size and hash, and write that list to manifest.json in the folder.

    :param source_dir: the folder holding the published data
    :return: the manifest
    """
    files = {}
    for root, _, names in os.walk(source_dir):
        for name in sorted(names):
            if name in IGNORED_NAMES:
                continue
            path = os.path.join(root, name)
            relative = os.path.relpath(path, source_dir).replace(os.sep, '/')
            files[relative] = {'size': os.path.getsize(path), 'sha256': file_hash(path)}
    manifest = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'version': hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:12],
        'files': dict(sorted(files.items())),
    }
    with open(os.path.join(source_dir, MANIFEST_NAME), 'w') as file:
        json.dump(manifest, file, indent=1)
    return manifest


# ====================PULL====================
def pull(source: str, target: str) -> int:
    """
    Bring the target folder in line with the source's manifest: download new or changed files, remove files the manifest dropped.

    :param source: a base URL or a local folder
    :param target: the folder to update (the site's data/ folder)
    :return: how many files were downloaded
    """
    with open_source(source, MANIFEST_NAME) as response:
        manifest = json.load(response)
    files = manifest['files']

    downloaded = 0
    for relative, info in files.items():
        destination = os.path.join(target, *relative.split('/'))
        if os.path.isfile(destination) and os.path.getsize(destination) == info['size'] and file_hash(destination) == info['sha256']:
            continue
        os.makedirs(os.path.dirname(destination), exist_ok=True)
        handle, temp_path = tempfile.mkstemp(dir=os.path.dirname(destination), suffix='.part')
        try:
            with os.fdopen(handle, 'wb') as out, open_source(source, relative, manifest['version']) as response:
                shutil.copyfileobj(response, out)
            if file_hash(temp_path) != info['sha256']:
                raise ValueError(f'{relative} downloaded with the wrong hash')
            os.replace(temp_path, destination)
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)
        downloaded += 1

    # Remove files an earlier pull wrote that the manifest no longer lists
    state_path = os.path.join(target, STATE_NAME)
    previous = []
    if os.path.isfile(state_path):
        with open(state_path) as file:
            previous = json.load(file).get('files', [])
    removed = 0
    for relative in previous:
        if relative not in files:
            stale = os.path.join(target, *relative.split('/'))
            if os.path.isfile(stale):
                os.remove(stale)
                removed += 1
    with open(state_path, 'w') as file:
        json.dump({'version': manifest['version'], 'generated_at': manifest['generated_at'], 'files': sorted(files)}, file)

    print(f'Data version {manifest["version"]} ({manifest["generated_at"]}): {len(files)} files, {downloaded} downloaded, {removed} removed')
    return downloaded


# ====================COMMAND LINE====================
def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[1])
    commands = parser.add_subparsers(dest='command', required=True)
    manifest_cmd = commands.add_parser('manifest', help='write manifest.json for a folder of published data')
    manifest_cmd.add_argument('source_dir')
    pull_cmd = commands.add_parser('pull', help="update the site's data folder from the published data")
    pull_cmd.add_argument('--source', default=os.environ.get('DATA_SOURCE'), help='base URL or folder (default: $DATA_SOURCE)')
    pull_cmd.add_argument('--target', default=DEFAULT_TARGET, help="folder to update (default: the site's data/ folder)")
    args = parser.parse_args()

    if args.command == 'manifest':
        manifest = build_manifest(args.source_dir)
        print(f'Wrote {MANIFEST_NAME}: version {manifest["version"]}, {len(manifest["files"])} files')
        return
    if not args.source:
        sys.exit('No data source: pass --source or set DATA_SOURCE.')
    try:
        pull(args.source, args.target)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
        sys.exit(f'Data sync failed: {error}')


if __name__ == '__main__':
    main()
