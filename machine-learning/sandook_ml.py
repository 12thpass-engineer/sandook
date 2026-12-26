"""Fetches the models and runs Immich's machine learning on Windows, for this computer only.

    python\\python.exe -X utf8 -m sandook_ml fetch --models FOLDER [--model NAME ...]
    python\\python.exe -X utf8 -m sandook_ml serve --models FOLDER --port PORT --threads N --stop-with-stdin

README.md says how a program should start, check and stop it.
"""

import argparse
import ctypes
import hashlib
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

CATALOG = Path(__file__).with_name("sandook_models.json")
DEFAULT_MODELS = ["ViT-B-32-SigLIP2-256__webli", "sandook-faces"]
ADDRESS = "127.0.0.1"
MISSING_MODELS, PORT_IN_USE = 2, 3  # exit codes
CHUNK = 1 << 20


def load_catalog() -> dict:
    return json.loads(CATALOG.read_text("utf-8"))


def report(**values: object) -> None:
    print(json.dumps(values), flush=True)


def digest(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def download(url: str, part: Path, size: int, on_progress) -> None:
    """Goes on where an earlier try stopped."""
    done = part.stat().st_size if part.exists() else 0
    if done >= size:
        return
    request = urllib.request.Request(url, headers={"User-Agent": "Sandook", "Range": f"bytes={done}-"})
    with urllib.request.urlopen(request, timeout=60) as answer:
        is_rest = answer.status == 206
        done = done if is_rest else 0
        with part.open("ab" if is_rest else "wb") as file:
            while chunk := answer.read(CHUNK):
                done += len(chunk)
                if done > size:
                    raise OSError(f"{url} is larger than expected")
                file.write(chunk)
                on_progress(done)


def fetch_file(root: Path, entry: dict) -> None:
    path = root / entry["path"]
    size = entry["size"]
    if path.is_file() and path.stat().st_size == size and digest(path) == entry["sha256"]:
        report(file=entry["path"], done=size, total=size)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f"{path.name}.part")
    last = 0.0

    def on_progress(done: int) -> None:
        nonlocal last
        if done == size or time.monotonic() - last > 1:
            last = time.monotonic()
            report(file=entry["path"], done=done, total=size)

    for attempt in range(5):
        try:
            download(entry["url"], part, size, on_progress)
            if part.stat().st_size == size:
                if digest(part) == entry["sha256"]:
                    part.replace(path)
                    return
                part.unlink()  # damaged, so nothing of it can be used
                raise OSError(f"{entry['path']} is not the expected file")
            raise OSError(f"{entry['path']} stopped early")
        except OSError as error:
            if attempt == 4:
                raise
            print(f"{error}; trying again", file=sys.stderr, flush=True)
            time.sleep(2**attempt)


def fetch(args: argparse.Namespace) -> int:
    catalog = load_catalog()
    for name in args.model or DEFAULT_MODELS:
        if name not in catalog:
            print(f"Unknown model {name}. Known: {', '.join(catalog)}", file=sys.stderr)
            return MISSING_MODELS
        for entry in catalog[name]["files"]:
            fetch_file(args.models, entry)
    return 0


def find_ready(root: Path) -> list[str]:
    def is_there(entry: dict) -> bool:
        path = root / entry["path"]
        return path.is_file() and path.stat().st_size == entry["size"]

    return [name for name, model in load_catalog().items() if all(map(is_there, model["files"]))]


def lower_priority() -> None:
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    kernel.SetPriorityClass.argtypes = ctypes.c_void_p, ctypes.c_uint32
    kernel.SetPriorityClass(kernel.GetCurrentProcess(), 0x4000)  # below normal


def is_stdin_closed() -> bool:
    """Looks without reading, as a waiting read of stdin can block the loading of other libraries."""
    import msvcrt

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.PeekNamedPipe.argtypes = (ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, *[ctypes.c_void_p] * 3)
    return not kernel.PeekNamedPipe(msvcrt.get_osfhandle(0), None, 0, None, None, None)


class OnlyThisComputer:
    """Refuses what a web page could make a browser send here. There is no password, so nothing else may get in."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http":
            headers = dict(scope["headers"])
            host = headers.get(b"host", b"").rsplit(b":", 1)[0]
            if host not in (b"127.0.0.1", b"localhost") or b"origin" in headers:
                await send({"type": "http.response.start", "status": 403, "headers": [(b"content-length", b"0")]})
                await send({"type": "http.response.body", "body": b""})
                return
        await self.app(scope, receive, send)


def prepare_environment(args: argparse.Namespace) -> None:
    for name in list(os.environ):  # settings of another copy of Immich on this computer
        if name.upper().startswith(("MACHINE_LEARNING_", "IMMICH_", "HF_")):
            del os.environ[name]
    os.environ.update(
        {
            "MACHINE_LEARNING_CACHE_FOLDER": str(args.models),
            "MACHINE_LEARNING_MODEL_TTL": str(args.unload_after),
            "MACHINE_LEARNING_MODEL_TTL_POLL_S": "0",  # forget unused models, but keep running
            "MACHINE_LEARNING_MODEL_ARENA": "false",
            "MACHINE_LEARNING_MODEL_INTRA_OP_THREADS": str(args.threads),
            "MACHINE_LEARNING_MODEL_INTER_OP_THREADS": "1",
            "MACHINE_LEARNING_REQUEST_THREADS": str(args.parallel),
            "IMMICH_HOST": ADDRESS,
            "IMMICH_PORT": str(args.port),
            "IMMICH_LOG_LEVEL": args.log_level,
            "NO_COLOR": "true",
            "HF_HUB_OFFLINE": "1",
            "HF_HUB_DISABLE_TELEMETRY": "1",
            "OPENBLAS_NUM_THREADS": "1",
            "OMP_NUM_THREADS": "1",
        }
    )


def serve(args: argparse.Namespace) -> int:
    ready = find_ready(args.models)
    if not ready:
        print(f"No models in {args.models}. Run fetch first.", file=sys.stderr, flush=True)
        return MISSING_MODELS
    listener = socket.socket()
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        listener.bind((ADDRESS, args.port))
    except OSError as error:
        print(f"Port {args.port} can't be used: {error}", file=sys.stderr, flush=True)
        return PORT_IN_USE

    prepare_environment(args)
    lower_priority()

    import asyncio

    import cv2
    import onnxruntime
    import uvicorn
    from immich_ml.config import log
    from immich_ml.main import app

    onnxruntime.disable_telemetry_events()
    cv2.setNumThreads(args.threads)
    log.info(f"Models: {', '.join(ready)}")
    server = uvicorn.Server(
        uvicorn.Config(OnlyThisComputer(app), log_config=None, access_log=False, lifespan="on", timeout_graceful_shutdown=10)
    )

    async def run() -> None:
        async def watch() -> None:
            while not is_stdin_closed():
                await asyncio.sleep(0.5)
            server.should_exit = True

        watcher = asyncio.create_task(watch()) if args.stop_with_stdin else None
        await server.serve(sockets=[listener])
        if watcher:
            watcher.cancel()

    asyncio.run(run())
    return 0 if server.started else 1


def main() -> int:
    parser = argparse.ArgumentParser(prog="sandook_ml")
    commands = parser.add_subparsers(required=True)
    fetching = commands.add_parser("fetch", help="download and check models")
    fetching.add_argument("--models", type=Path, required=True)
    fetching.add_argument("--model", action="append")
    fetching.set_defaults(run=fetch)
    serving = commands.add_parser("serve", help="answer Immich")
    serving.add_argument("--models", type=Path, required=True)
    serving.add_argument("--port", type=int, required=True)
    serving.add_argument("--threads", type=int, default=2, help="for one picture")
    serving.add_argument("--parallel", type=int, default=1, help="pictures or searches at the same time")
    serving.add_argument("--unload-after", type=int, default=300, help="seconds without use")
    serving.add_argument("--stop-with-stdin", action="store_true", help="end when the starting program closes stdin or ends")
    serving.add_argument("--log-level", default="info")
    serving.set_defaults(run=serve)
    args = parser.parse_args()
    args.models = args.models.resolve()
    return args.run(args)


if __name__ == "__main__":
    sys.exit(main())
