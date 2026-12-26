"""Is the time ingest/atlantic.py gives a page ever earlier than the time it was saved?

Atlantic names the crawl file a page is in, and ingest uses the time the next file was started. This looks up the
exact times in Common Crawl's own files: all of them for the files that `asof ingest --from cc-news` has read, and
for one file of every month the last few that were written, which are the ones a next file could overtake.

    python eval/capture_times.py data/ccnews
"""

import argparse
import json
import math
import random
import re
import zlib
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

import httpx
import pyarrow.parquet as pq
from asof.ingest import atlantic, months_in

FILES = "https://data.commoncrawl.org/crawl-data/CC-NEWS/{:%Y/%m}/{}"
TAIL = 3 << 20
SAVED = re.compile(rb"^WARC-Date: (\S+)", re.M)


def next_start(name: str, starts: list[int]) -> int | None:
    i = bisect_right(starts, atlantic.unix(atlantic.FILE_TIME.search(name)[1]))
    return starts[i] if i < len(starts) else None


def starts_of(month: str) -> list[int]:
    return atlantic.file_times(month) + atlantic.file_times(atlantic.next_month(month))[:1]


def last_saved(name: str) -> list[int]:
    """Save times of the last records of a file. Each record is compressed by itself."""
    began = datetime.strptime(atlantic.FILE_TIME.search(name)[1], "%Y%m%d%H%M%S")
    r = httpx.get(FILES.format(began, name), headers={"Range": f"bytes=-{TAIL}"}, timeout=120)
    r.raise_for_status()
    found = []
    for at in re.finditer(rb"\x1f\x8b\x08", r.content):
        try:
            head = zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(r.content[at.start() :], 4096)
        except zlib.error:  # these bytes also occur inside a record
            continue
        head = head.split(b"\r\n\r\n")[0]
        if b"WARC-Type: response" in head and (date := SAVED.search(head)):
            found.append(math.ceil(datetime.fromisoformat(date[1].decode()).timestamp()))
    return found


def summary(margins: list[int]) -> dict:
    margins.sort()
    return {
        "pages": len(margins),
        "assigned_too_early": sum(m < 0 for m in margins),
        "least_margin_seconds": margins[0],
        "median_margin_seconds": margins[len(margins) // 2],
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("folder", type=Path, help="what `asof ingest --from cc-news` has read")
    a = p.parse_args()

    every = []
    for month in sorted(d.name for d in a.folder.iterdir()):
        starts = starts_of(month)
        for f in (a.folder / month).glob("*.parquet"):
            if (end := next_start(f.name, starts)) is not None:
                every += [end - s for s in pq.read_table(f, columns=["saved"])["saved"].to_pylist()]

    def look(month: str) -> tuple[str, list[int]]:
        name = random.Random(month).choice(atlantic.file_names(month))
        end = next_start(name, starts_of(month))
        return month, [end - s for s in last_saved(name)] if end is not None else []

    with ThreadPoolExecutor(8) as pool:  # one file of every month
        ends = [x for x in pool.map(look, months_in("2016-08:2026-09")) if x[1]]
    out = {
        "all_pages_of_files_read": summary(every),
        "last_pages_of_sampled_files": summary([m for _, ms in ends for m in ms])
        | {"files": len(ends), "files_overtaken": sorted(month for month, ms in ends if min(ms) < 0)},
    }
    (Path(__file__).parent / "results/capture_times.json").write_text(json.dumps(out, indent=1) + "\n")
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
