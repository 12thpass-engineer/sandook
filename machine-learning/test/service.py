"""Starts the packed service as Sandook would and checks its answers. Run with the packed Python.

    python.exe service.py PACK MODELS PICTURES CLIP_MODEL
"""

import ctypes
import io
import json
import os
import socket
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

pack, models, pictures_folder = (Path(value).resolve() for value in sys.argv[1:4])
clip_model = sys.argv[4]
THREADS = 2
FACE_LIMIT = 0.65  # Immich's facialRecognition.maxDistance
PORT = 3911
URL = f"http://127.0.0.1:{PORT}"
CREATE_NO_WINDOW = 0x08000000
python = pack / "python" / "python.exe"
windows = os.environ["SystemRoot"]
# as on a computer without Python, and with settings of another program that must not get in
environment = {
    "SystemRoot": windows,
    "PATH": rf"{windows}\System32",
    "TEMP": os.environ["TEMP"],
    "TMP": os.environ["TMP"],
    "USERPROFILE": os.environ["USERPROFILE"],
    "PYTHONPATH": r"C:\nowhere",
    "PYTHONHOME": r"C:\nowhere",
    "MACHINE_LEARNING_CACHE_FOLDER": r"C:\nowhere",
}
failures: list[str] = []


def check(what: str, is_right: bool, detail: object = "") -> None:
    print(f"{'ok  ' if is_right else 'FAIL'} {what} {detail}", flush=True)
    if not is_right:
        failures.append(what)


class Memory(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("faults", ctypes.c_uint32)] + [
        (name, ctypes.c_size_t)
        for name in ("peak", "working", "a", "b", "c", "d", "pagefile", "peak_pagefile", "private")
    ]


kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.K32GetProcessMemoryInfo.argtypes = ctypes.c_void_p, ctypes.POINTER(Memory), ctypes.c_uint32
kernel.GetProcessTimes.argtypes = (ctypes.c_void_p, *[ctypes.c_void_p] * 4)


def memory(process: subprocess.Popen) -> str:
    info = Memory(size=ctypes.sizeof(Memory))
    kernel.K32GetProcessMemoryInfo(int(process._handle), ctypes.byref(info), info.size)
    mb = 1 << 20
    return f"{info.working // mb} MB in use, {info.peak // mb} MB at most, {info.private // mb} MB reserved for itself"


def cpu_seconds(process: subprocess.Popen) -> float:
    times = [ctypes.c_uint64() for _ in range(4)]
    kernel.GetProcessTimes(int(process._handle), *(ctypes.byref(value) for value in times))
    return (times[2].value + times[3].value) / 1e7


def start(*extra: str) -> subprocess.Popen:
    command = [python, "-X", "utf8", "-m", "sandook_ml", "serve", "--models", models, "--port", str(PORT)]
    command += ["--threads", str(THREADS), "--stop-with-stdin", *extra]
    return subprocess.Popen(command, stdin=subprocess.PIPE, env=environment, cwd=windows, creationflags=CREATE_NO_WINDOW)


def ping() -> bool:
    try:
        with urllib.request.urlopen(f"{URL}/ping", timeout=2) as answer:
            return answer.read() == b"pong"
    except OSError:
        return False


def wait_for(process: subprocess.Popen) -> float:
    began = time.perf_counter()
    while not ping():
        if process.poll() is not None or time.perf_counter() - began > 120:
            raise RuntimeError(f"the service did not start: {process.poll()}")
        time.sleep(0.05)
    return time.perf_counter() - began


def stop(process: subprocess.Popen) -> float:
    began = time.perf_counter()
    process.stdin.close()
    code = process.wait(20)
    check("it ends when stdin closes", code == 0, f"code {code}, {time.perf_counter() - began:.1f} s")
    return time.perf_counter() - began


def predict(entries: dict, image: bytes | None = None, text: str | None = None) -> dict:
    line = "sandook-test-boundary"
    parts = [f'--{line}\r\nContent-Disposition: form-data; name="entries"\r\n\r\n{json.dumps(entries)}\r\n'.encode()]
    if text is not None:
        parts.append(f'--{line}\r\nContent-Disposition: form-data; name="text"\r\n\r\n{text}\r\n'.encode())
    if image is not None:
        head = f'--{line}\r\nContent-Disposition: form-data; name="image"; filename="blob"\r\n'
        parts += [f"{head}Content-Type: application/octet-stream\r\n\r\n".encode(), image, b"\r\n"]
    parts.append(f"--{line}--\r\n".encode())
    request = urllib.request.Request(
        f"{URL}/predict", b"".join(parts), {"Content-Type": f"multipart/form-data; boundary={line}"}
    )
    with urllib.request.urlopen(request, timeout=300) as answer:
        return json.load(answer)


def unit(text: str) -> np.ndarray:
    vector = np.array(json.loads(text), np.float32)
    return vector / np.linalg.norm(vector)


def see(image: bytes) -> np.ndarray:
    return unit(predict({"clip": {"visual": {"modelName": clip_model}}}, image)["clip"])


def read(text: str, language: str = "en") -> np.ndarray:
    entries = {"clip": {"textual": {"modelName": clip_model, "options": {"language": language}}}}
    return unit(predict(entries, text=text)["clip"])


def find_faces(image: bytes) -> list[dict]:
    model = {"modelName": "sandook-faces"}
    entries = {"facial-recognition": {"detection": {**model, "options": {"minScore": 0.7}}, "recognition": model}}
    return predict(entries, image)["facial-recognition"]


def timed(action, *args):
    began = time.perf_counter()
    result = action(*args)
    return result, time.perf_counter() - began


def folder_size(folder: Path) -> int:
    return sum(file.stat().st_size for file in folder.rglob("*") if file.is_file()) >> 20


def files_of(folder: Path) -> set[Path]:
    return set(folder.rglob("*"))


def preview(file: Path) -> bytes:
    """What Immich sends: its preview of the photo."""
    image = Image.open(file).convert("RGB")
    image.thumbnail((1440, 1440))
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=80)
    return buffer.getvalue()


def check_doors() -> None:
    for name, headers in (("another host name", {"Host": "evil.example"}), ("a web page", {"Origin": "https://evil.example"})):
        try:
            urllib.request.urlopen(urllib.request.Request(f"{URL}/ping", headers=headers), timeout=5)
            check(f"{name} is refused", False)
        except urllib.error.HTTPError as error:
            check(f"{name} is refused", error.code == 403)
    own = socket.gethostbyname(socket.gethostname())
    with socket.socket() as other:
        other.settimeout(3)
        check("other computers can't reach it", own != "127.0.0.1" and other.connect_ex((own, PORT)) != 0)


def check_libraries(process: subprocess.Popen) -> None:
    script = f"(Get-Process -Id {process.pid}).Modules.FileName"
    loaded = subprocess.run(["pwsh", "-NoProfile", "-Command", script], capture_output=True, text=True).stdout.splitlines()
    foreign = [
        path for path in loaded
        if not path.lower().startswith(str(pack).lower())
        and (not path.lower().startswith(windows.lower()) or Path(path).name.lower().startswith(("msvcp1", "vcruntime", "vcomp", "concrt")))
    ]
    check("it only uses its own libraries and Windows'", len(loaded) > 20 and not foreign, f"{len(loaded)} loaded {foreign}")


def main() -> None:
    entries = json.loads((Path(__file__).parent / "pictures.json").read_text("utf-8"))
    photos = {entry["file"]: preview(pictures_folder / entry["file"]) for entry in entries}
    scenes = [entry for entry in entries if "english" in entry]
    print(f"processors: {os.cpu_count()}, {os.environ.get('PROCESSOR_IDENTIFIER')}")
    print(f"the program is {folder_size(pack)} MB, the models {folder_size(models)} MB")
    before = files_of(pack)

    process = start("--unload-after", "45")
    try:
        print(f"     first start: {wait_for(process):.1f} s; {memory(process)}")
        check_doors()
        second = start()
        check("a second copy says the port is taken", second.wait(60) == 3)

        first = photos[entries[0]["file"]]
        print(f"     first photo for search, with preparing the model: {timed(see, first)[1]:.1f} s")
        print(f"     first photo for faces, with loading the models: {timed(find_faces, photos[entries[-1]['file']])[1]:.1f} s")
        print(f"     first search, with preparing the model: {timed(read, 'hello')[1]:.1f} s")
        print(f"     all models loaded: {memory(process)}; models on disk now {folder_size(models)} MB")

        cpu, wall = cpu_seconds(process), time.perf_counter()
        seen = {file: timed(see, photo) for file, photo in photos.items()}
        found = {file: timed(find_faces, photo) for file, photo in photos.items()}
        cores = (cpu_seconds(process) - cpu) / (time.perf_counter() - wall)
        check("it keeps to its threads", cores < THREADS * 1.25, f"{cores:.2f} processors for {THREADS} threads")
        print(f"     search: {np.mean([time for _, time in seen.values()]):.3f} s for each photo")
        print(f"     faces: {np.mean([time for _, time in found.values()]):.3f} s for each photo, "
              f"{sum(len(faces) for faces, _ in found.values())} faces in {len(found)} photos")

        for language in ("english", "hindi"):
            for scene in scenes:
                words, seconds = timed(read, scene[language], "en" if language == "english" else "hi")
                order = sorted(seen, key=lambda file: -float(words @ seen[file][0]))
                scores = [float(words @ seen[file][0]) for file in order[:2]]
                detail = f"{scores[0]:.3f}, next {scores[1]:.3f}, {seconds * 1000:.0f} ms"
                check(f"\"{scene[language]}\" finds its picture first of {len(order)}", order[0] == scene["file"], detail)

        people: dict[str, list[tuple[str, np.ndarray]]] = {}
        for entry in entries:
            faces = found[entry["file"]][0]
            print(f"     {entry['file']} {entry.get('person', '-')}: {len(faces)} faces {[round(face['score'], 2) for face in faces]}")
            if "person" in entry:
                if "hard" in entry:
                    print(f"     {entry['file']} is hard ({entry['hard']}), so its face may be missed")
                else:
                    check(f"{entry['file']} has a face", len(faces) >= 1)
                if faces:  # the largest is the person the picture is of
                    largest = max(faces, key=lambda face: face["boundingBox"]["x2"] - face["boundingBox"]["x1"])
                    people.setdefault(entry["person"], []).append((entry["file"], unit(largest["embedding"])))
        # The limit was chosen from the people without isNew, so the others show whether it holds for people it has not seen.
        new_people = {entry["person"] for entry in entries if entry.get("isNew")}
        same, different = [], []
        everyone = [(name, file, face) for name, faces in people.items() for file, face in faces]
        for index, (name, file, face) in enumerate(everyone):
            for other_name, other_file, other in everyone[index + 1:]:
                is_new = name in new_people or other_name in new_people
                (same if name == other_name else different).append((1 - float(face @ other), f"{file}/{other_file}", is_new))
        print(f"     same person, distances: {sorted((round(value, 3), pair) for value, pair, _ in same)}")
        print(f"     different people, nearest: {sorted((round(value, 3), pair) for value, pair, _ in different)[:8]}")
        for what, is_new in (("people the limit was chosen from", False), ("people it was not chosen from", True)):
            near = [value for value, _, new in same if new == is_new]
            far = [value for value, _, new in different if new == is_new]
            print(f"     {what}: {sum(value <= FACE_LIMIT for value in near)} of {len(near)} pairs of one person within {FACE_LIMIT}, "
                  f"up to {max(near):.3f}; {sum(value <= FACE_LIMIT for value in far)} of {len(far)} pairs of two people, from {min(far):.3f}")
            check(f"{what}: nobody is taken for someone else", min(far) > FACE_LIMIT)
            # Immich joins a face to a person through any one near photo, so not every pair has to be near.
            check(f"{what}: most pairs of one person match", sum(value <= FACE_LIMIT for value in near) >= 0.75 * len(near))

        with ThreadPoolExecutor(6) as pool:
            again = list(pool.map(see, list(photos.values())[:6]))
        check("requests at the same time get their own answers",
              all(float(a @ b[0]) > 0.999 for a, b in zip(again, list(seen.values())[:6])))
        check_libraries(process)
        print(f"     after all photos: {memory(process)}")
        time.sleep(50)
        print(f"     after forgetting unused models: {memory(process)}")
        check("it still answers", ping())
        print(f"     a photo after that: {timed(see, first)[1]:.1f} s")
        stop(process)
        check("nothing of it keeps running", not ping())

        process = start()
        print(f"     second start: {wait_for(process):.1f} s")
        print(f"     first photo for search now: {timed(see, first)[1]:.1f} s")
        print(f"     first search now: {timed(read, 'a dog')[1]:.1f} s")
        stop(process)
        check("nothing was written to the program's folder", files_of(pack) == before)
    finally:
        process.kill()


try:
    main()
except Exception:
    traceback.print_exc()
    failures.append("the test itself")
print(f"\n{len(failures)} FAILED: {failures}" if failures else "\neverything works", flush=True)
sys.exit(1 if failures else 0)
