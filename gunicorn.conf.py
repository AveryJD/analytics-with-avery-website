"""
Settings gunicorn reads on its own when it starts here (`gunicorn app:app`).

They keep the site inside a small server's memory and put the memory use in the logs, since the free Render plan has no memory graph.
"""
import os

# One worker process: each extra worker would hold its own copy of the app (about 110 MB) and its own caches
workers = 1

# A big table or a card can take a few seconds to build; the default 30 seconds would kill the worker mid-request
timeout = 120

# Restart the worker after a few hundred requests, so memory that Python holds on to after a big request (it rarely gives it back
# to the system) can't build up over days. The restart is a second or two, and a few hundred requests is hours of normal traffic.
max_requests = 400
max_requests_jitter = 50

_last_logged_mb = 0


def _memory_mb():
    """The worker's memory use in MB, or None where the system doesn't say (/proc is Linux only, which is where this runs)."""
    try:
        with open('/proc/self/statm') as file:
            return int(file.read().split()[1]) * os.sysconf('SC_PAGE_SIZE') // (1024 * 1024)
    except (OSError, ValueError, IndexError):
        return None


def post_fork(server, worker):
    server.log.info('[memory] worker %s started at %s MB', worker.pid, _memory_mb())


def pre_request(worker, req):
    """Log what a request is about to do when the worker is already over 250 MB, so a request that runs out of memory (and so never reaches
    post_request) is still named in the logs: the last line before the restart is the request that was running."""
    used = _memory_mb()
    if used is not None and used >= 250:
        worker.log.info('[memory] %s MB before %s %s', used, req.method, req.uri[:160])


def post_request(worker, req, environ, resp):
    """Log the memory use after a request when it has moved by 10 MB or more since the last log line, or is over 300 MB."""
    global _last_logged_mb
    used = _memory_mb()
    if used is None:
        return
    if abs(used - _last_logged_mb) >= 10 or used >= 300:
        worker.log.info('[memory] %s MB after %s %s', used, req.method, req.uri[:160])
        _last_logged_mb = used
