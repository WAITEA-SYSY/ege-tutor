# -*- coding: utf-8 -*-
"""Многопоточный загрузчик модели Qwen3-TTS (в обход медленного hf_hub).

Качает файлы репозитория параллельными HTTP Range-запросами мелкими кусками
из общей очереди, с докачкой. Сеть здесь даёт ~0.3 МБ/с на поток, поэтому
много потоков дают кратный выигрыш.

Запуск:
    tts\\.venv\\Scripts\\python.exe tts\\fetch.py [--workers 24] [--chunk 4]
"""
import argparse
import json
import os
import queue
import sys
import threading
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parent
# позволяет запускать загрузчик интерпретатором без torch/requests (стандартная библиотека)
sys.path.insert(0, str(HERE))
DEFAULT_DEST = HERE / "models"

MB = 1 << 20


def api_files(repo):
    u = f"https://huggingface.co/api/models/{repo}?blobs=true"
    d = json.loads(urllib.request.urlopen(u, timeout=30).read())
    return [(s["rfilename"], s.get("size") or 0) for s in d.get("siblings", [])]


def fetch_file(repo, name, size, dest, workers=24, chunk=4):
    url = f"https://huggingface.co/{repo}/resolve/main/{name}"
    out = dest / name
    out.parent.mkdir(parents=True, exist_ok=True)

    if size == 0:
        # мелочь без размера — просто скачать целиком
        data = urllib.request.urlopen(url, timeout=60).read()
        out.write_bytes(data)
        print(f"  = {name} ({len(data)} B)", flush=True)
        return out

    if out.exists() and out.stat().st_size == size:
        print(f"  = {name} (уже есть, {size/MB:.1f} MB)", flush=True)
        return out

    # файл нужного размера, чтобы писать куски по смещениям
    with open(out, "wb") as f:
        f.truncate(size)

    csize = chunk * MB
    q = queue.Queue()
    for s in range(0, size, csize):
        q.put((s, min(s + csize - 1, size - 1)))

    lock = threading.Lock()
    done = [0]
    errors = []
    total_chunks = q.qsize()

    def worker():
        while True:
            try:
                start, end = q.get_nowait()
            except queue.Empty:
                return
            headers = {"Range": f"bytes={start}-{end}"}
            for attempt in range(8):
                try:
                    req = urllib.request.Request(url, headers=headers)
                    with urllib.request.urlopen(req, timeout=90) as r:
                        data = r.read()
                    if len(data) != end - start + 1:
                        raise IOError(f"short read {len(data)} != {end-start+1}")
                    with open(out, "r+b") as f:
                        f.seek(start)
                        f.write(data)
                    with lock:
                        done[0] += 1
                    break
                except Exception as e:
                    if attempt == 7:
                        with lock:
                            errors.append(f"{start}-{end}: {e}")
                        break
                    time.sleep(1.0 + attempt)

    t0 = time.time()
    threads = [threading.Thread(target=worker, daemon=True) for _ in range(workers)]
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        time.sleep(1.5)
        with lock:
            d = done[0]
        pct = d * 100 / total_chunks
        got = d * csize
        dt = max(0.1, time.time() - t0)
        eta = (total_chunks - d) * (dt / max(1, d))
        print(f"\r  {name}: {pct:5.1f}%  {got/MB:6.0f}/{size/MB:.0f} MB  "
              f"{got/MB/dt:5.2f} MB/s  ост. {eta/60:4.1f} мин", end="", flush=True)
    print(flush=True)

    if errors:
        raise RuntimeError(f"{name}: {len(errors)} кусков не скачано, первый: {errors[0]}")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("repos", nargs="*", default=[])
    ap.add_argument("--dest", default=str(DEFAULT_DEST))
    ap.add_argument("--workers", type=int, default=24)
    ap.add_argument("--chunk", type=int, default=4, help="размер куска в МБ")
    ap.add_argument("--skip", default="", help="подстроки файлов, которые не качать")
    ap.add_argument("--only", default="", help="качать только файлы, содержащие эти подстроки")
    ap.add_argument("--no-mark", action="store_true", help="не писать .fetched")
    a = ap.parse_args()

    repos = a.repos or [
        "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
        "siriusfreak/qwen3-tts-12hz-1.7b-ru-stress-cf",
    ]
    skip = [s.strip() for s in a.skip.split(",") if s.strip()]
    only = [s.strip() for s in a.only.split(",") if s.strip()]

    for repo in repos:
        dest = Path(a.dest) / repo.replace("/", "__")
        print(f"== {repo} -> {dest}", flush=True)
        for name, size in api_files(repo):
            if name.endswith(".gitattributes"):
                continue
            if any(s in name for s in skip):
                continue
            if only and not any(s in name for s in only):
                continue
            try:
                fetch_file(repo, name, size, dest, workers=a.workers, chunk=a.chunk)
            except Exception as e:
                print(f"  ! {name}: {e}", flush=True)
        if not a.no_mark:
            (dest / ".fetched").write_text(repo, encoding="utf-8")
    print("готово", flush=True)


if __name__ == "__main__":
    main()
