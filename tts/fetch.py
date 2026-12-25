# -*- coding: utf-8 -*-
"""Многопоточный загрузчик моделей (OmniVoice, Whisper, Qwen3-TTS) в обход медленного hf_hub.

Качает файлы репозитория параллельными HTTP Range-запросами кусками по 4 МиБ из общей
очереди. Умеет докачивать: какие куски уже скачаны, хранится рядом с .part-файлом в
<имя>.part.json (тот же формат использует приложение — lib/tts-models.mjs), поэтому
загрузку можно прервать и продолжить с места остановки. После сборки файл проверяется
по sha256 из Hugging Face, и только затем переименовывается в итоговое имя (.fetched
для репозитория пишется, только если скачаны все файлы).

Запуск:
    tts\\.venv\\Scripts\\python.exe tts\\fetch.py [--workers 24] [--chunk 4]
"""
import argparse
import hashlib
import json
import os
import queue
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parent
# позволяет запускать загрузчик интерпретатором без torch/requests (стандартная библиотека)
sys.path.insert(0, str(HERE))
DEFAULT_DEST = HERE / "models"

MB = 1 << 20
HF_BASE = os.environ.get("HF_BASE", "https://huggingface.co").rstrip("/")


def api_files(repo):
    u = f"{HF_BASE}/api/models/{repo}?blobs=true"
    d = json.loads(urllib.request.urlopen(u, timeout=30).read())
    out = []
    for s in d.get("siblings", []):
        name = s.get("rfilename")
        if not name:
            continue
        lfs = s.get("lfs") or {}
        out.append((name, int(s.get("size") or 0), lfs.get("sha256")))
    return out


def file_sha256(path, bufsize=1 << 20):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(bufsize)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def chunk_len(size, csize, idx):
    start = idx * csize
    return max(0, min(size, start + csize) - start)


def load_state(state_path, size, csize):
    try:
        s = json.loads(state_path.read_text(encoding="utf-8"))
        if not isinstance(s, dict) or s.get("version") != 1:
            return None
        if int(s.get("size", -1)) != size or int(s.get("chunkSize", -1)) != csize:
            return None
        total = (size + csize - 1) // csize
        done = set()
        for i in s.get("done") or []:
            if isinstance(i, int) and 0 <= i < total:
                done.add(i)
        return done
    except Exception:
        return None


def save_state(state_path, size, csize, sha256, done):
    payload = json.dumps(
        {
            "version": 1,
            "size": size,
            "chunkSize": csize,
            "sha256": sha256,
            "done": sorted(done),
        }
    )
    tmp = state_path.with_name(state_path.name + ".tmp")
    try:
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, state_path)
    except Exception:
        try:
            state_path.write_text(payload, encoding="utf-8")
        except Exception:
            pass
        try:
            tmp.unlink()
        except Exception:
            pass


def fetch_file(repo, name, size, sha256, dest, workers=24, chunk=4):
    url = f"{HF_BASE}/{repo}/resolve/main/{name}"
    out = dest / name
    out.parent.mkdir(parents=True, exist_ok=True)

    if out.exists() and out.stat().st_size == size:
        ok = True
        if size > 0 and sha256:
            ok = file_sha256(out) == sha256
        if ok:
            print(f"  = {name} (уже есть, {size / MB:.1f} MB)", flush=True)
            return out
        print(f"  ! {name}: существующий файл повреждён — перекачиваю", flush=True)
        try:
            out.unlink()
        except Exception:
            pass

    if size == 0:
        data = urllib.request.urlopen(url, timeout=60).read()
        tmp = out.with_name(out.name + ".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, out)
        print(f"  = {name} ({len(data)} B)", flush=True)
        return out

    csize = chunk * MB
    part = out.with_name(out.name + ".part")
    state_path = out.with_name(out.name + ".part.json")

    done = load_state(state_path, size, csize)
    if done is None or not part.exists():
        for p in (part, state_path):
            try:
                p.unlink()
            except Exception:
                pass
        with open(part, "wb") as f:
            f.truncate(size)
        done = set()
        save_state(state_path, size, csize, sha256, done)
    else:
        if part.stat().st_size != size:
            with open(part, "r+b") as f:
                f.truncate(size)

    total_chunks = (size + csize - 1) // csize
    missing = [i for i in range(total_chunks) if i not in done]

    lock = threading.Lock()
    stop_event = threading.Event()
    errors = []
    q = queue.Queue()
    for i in missing:
        start = i * csize
        q.put((i, start, min(size, start + csize) - 1))

    initial_done = sum(chunk_len(size, csize, i) for i in done)
    t0 = time.time()

    def save_snapshot():
        with lock:
            snap = set(done)
        save_state(state_path, size, csize, sha256, snap)

    def worker():
        f = open(part, "r+b")
        try:
            while not stop_event.is_set():
                try:
                    idx, start, end = q.get_nowait()
                except queue.Empty:
                    return
                headers = {"Range": f"bytes={start}-{end}"}
                last_err = None
                ok = False
                for attempt in range(1, 9):
                    if stop_event.is_set():
                        return
                    try:
                        req = urllib.request.Request(url, headers=headers)
                        with urllib.request.urlopen(req, timeout=90) as r:
                            status = getattr(r, "status", 200)
                            if status not in (200, 206):
                                raise IOError(f"HTTP {status}")
                            data = r.read()
                        if len(data) != end - start + 1:
                            raise IOError(f"short read {len(data)} != {end - start + 1}")
                        with lock:
                            f.seek(start)
                            f.write(data)
                            f.flush()
                            done.add(idx)
                        ok = True
                        break
                    except urllib.error.HTTPError as e:
                        last_err = e
                        if e.code in (400, 401, 403, 404, 416):
                            break
                    except Exception as e:
                        last_err = e
                    time.sleep(min(1.0 + attempt, 5.0))
                if not ok:
                    with lock:
                        errors.append(f"{start}-{end}: {last_err}")
                    stop_event.set()
                    return
        finally:
            try:
                f.close()
            except Exception:
                pass

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(min(workers, max(1, len(missing))))]
    for t in threads:
        t.start()

    last_save = 0.0
    try:
        while any(t.is_alive() for t in threads):
            time.sleep(0.5)
            with lock:
                dset = set(done)
            got = sum(chunk_len(size, csize, i) for i in dset)
            now = time.time()
            if now - last_save >= 0.5:
                last_save = now
                save_state(state_path, size, csize, sha256, dset)
            dt = max(0.1, now - t0)
            speed = max(0.0, (got - initial_done) / dt)
            eta = (size - got) / speed if speed > 0 else 0.0
            pct = got * 100.0 / size
            print(
                f"\r  {name}: {pct:5.1f}%  {got / MB:6.0f}/{size / MB:.0f} MB  "
                f"{speed / MB:5.2f} MB/s  ост. {eta / 60:4.1f} мин",
                end="",
                flush=True,
            )
        for t in threads:
            t.join(timeout=2)
    except KeyboardInterrupt:
        stop_event.set()
        with lock:
            dset = set(done)
        save_state(state_path, size, csize, sha256, dset)
        print("\n  загрузка прервана — прогресс сохранён, можно продолжить позже", flush=True)
        raise
    print(flush=True)

    with lock:
        dset = set(done)
        errs = list(errors)
    save_state(state_path, size, csize, sha256, dset)
    if errs:
        raise RuntimeError(f"{name}: {len(errs)} кусков не скачано, первый: {errs[0]}")

    if sha256:
        actual = file_sha256(part)
        if actual != sha256:
            for p in (part, state_path):
                try:
                    p.unlink()
                except Exception:
                    pass
            raise RuntimeError(f"{name}: контрольная сумма не совпала — файл повреждён")

    if out.exists():
        try:
            out.unlink()
        except Exception:
            pass
    os.replace(part, out)
    try:
        state_path.unlink()
    except Exception:
        pass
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

    any_failed = False
    for repo in repos:
        dest = Path(a.dest) / repo.replace("/", "__")
        print(f"== {repo} -> {dest}", flush=True)
        failed = []
        listed = False
        for name, size, sha256 in api_files(repo):
            if name.endswith(".gitattributes"):
                continue
            if any(s in name for s in skip):
                continue
            if only and not any(s in name for s in only):
                continue
            listed = True
            try:
                fetch_file(repo, name, size, sha256, dest, workers=a.workers, chunk=a.chunk)
            except KeyboardInterrupt:
                any_failed = True
                raise
            except Exception as e:
                print(f"\n  ! {name}: {e}", flush=True)
                failed.append(name)
        if failed:
            any_failed = True
            print(f"  ! {repo}: не скачано файлов: {len(failed)} — .fetched не записан", flush=True)
            try:
                (dest / ".fetched").unlink()
            except Exception:
                pass
        elif listed and not a.no_mark:
            (dest / ".fetched").write_text(repo, encoding="utf-8")
    if any_failed:
        print("завершено с ошибками — уже скачанное сохранено, повтори запуск для докачки", flush=True)
        raise SystemExit(1)
    print("готово", flush=True)


if __name__ == "__main__":
    main()
