"""Fetch against fake archives: nothing saved after the cutoff may come back, by any route."""

import io
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from asof.archives import ArchiveError, Body, Capture, urlkey, usable, wikipedia
from asof.archives.commoncrawl import CommonCrawl
from asof.archives.pywb import Wayback
from asof.cache import Cache
from asof.fetch import Fetcher
from asof.net import BlockedURL, check_public
from asof.times import CutoffError, parse_cutoff
from warcio.statusandheaders import StatusAndHeaders
from warcio.warcwriter import WARCWriter

T = datetime(2026, 10, 1, 12, tzinfo=UTC)


def ago(**kw):
    return T - timedelta(**kw)


def html(text):
    return f"<html><head><title>t</title></head><body><article><p>{text}. {'More words here. ' * 30}</p></article></body></html>"


class FakeArchive:
    def __init__(self, name, copies, broken=False, unreadable=False):
        """copies: {url: [(time, body or redirect target)]}"""
        self.name, self.broken, self.unreadable = name, broken, unreadable
        self.copies = {urlkey(u): (u, c) for u, c in copies.items()}

    async def latest(self, url, cutoff, ok_only=False):
        if self.broken:
            raise ArchiveError(f"{self.name} is down")
        original, copies = self.copies.get(urlkey(url), (url, []))
        found = [
            Capture(
                self.name,
                original,
                t,
                301 if x.startswith("http") else 200,
                x if x.startswith("http") else None,
            )
            for t, x in copies
            if t <= cutoff and usable(301 if x.startswith("http") else 200, ok_only)
        ]
        return max(found, key=lambda c: c.time, default=None)

    async def read(self, capture):
        if self.unreadable:
            raise ArchiveError(f"{self.name} cannot replay it")
        _, copies = self.copies[urlkey(capture.url)]
        return Body(html(dict(copies)[capture.time]).encode())


@pytest.fixture
def fetch(tmp_path):
    async def run(url, *archives, fast=False):
        return await Fetcher(None, archives, Cache(tmp_path / "cache.db")).fetch(url, T, fast)

    return run


async def test_a_copy_saved_after_the_cutoff_is_never_used(fetch):
    copies = {"https://x.com/a": [(ago(days=3), "before the vote"), (ago(minutes=-1), "after the vote")]}
    r = await fetch("https://x.com/a", FakeArchive("wayback", copies))
    assert r.status == "ok" and "before the vote" in r.content and r.capture_time < "2026-10-01T12"
    only_later = {"https://x.com/b": [(ago(minutes=-1), "after")]}
    assert (await fetch("https://x.com/b", FakeArchive("wayback", only_later))).status == "no_content"


async def test_a_redirect_target_is_resolved_against_the_cutoff_too(fetch):
    copies = {
        "https://x.com/old": [(ago(minutes=5), "https://x.com/news")],
        "https://x.com/news": [(ago(hours=2), "earlier front page"), (ago(minutes=-1), "later front page")],
    }
    r = await fetch("https://x.com/old", FakeArchive("wayback", copies))
    assert "earlier front page" in r.content and r.redirects == ["https://x.com/news"]


async def test_a_redirect_to_itself_falls_back_to_the_last_page_with_content(fetch):
    copies = {"https://x.com/p": [(ago(days=9), "the page"), (ago(days=1), "https://www.x.com/p")]}
    assert "the page" in (await fetch("http://x.com/p", FakeArchive("commoncrawl", copies))).content


async def test_links_are_listed_apart_from_the_text(tmp_path):
    body = """See <a href="/b#part">the <b>second</b> page</a>, <a href="/b">again</a>, <a href="#top">the top</a>,
        <a href="mailto:me@x.com">me</a> and <a href="https://y.com/c?d=1">another site</a>"""
    archive = FakeArchive("wayback", {"https://x.com/a": [(ago(days=3), body), (ago(minutes=-1), "later")]})
    corpus = SimpleNamespace(get=lambda url, t: SimpleNamespace(**text) if url in kept else None)
    text = {"source": "cc-news", "url": "https://x.com/a", "title": "t", "text": "only text"}
    text |= {"saved": int(ago(days=1).timestamp()), "published": None}
    kept = {"https://x.com/a", "https://x.com/b"}
    fetcher = Fetcher(None, [archive], Cache(tmp_path / "cache.db"), corpus)

    page = await fetcher.fetch("https://x.com/a", T, links=True)  # the corpus has a newer copy, but no links
    assert page.archive == "wayback" and "See the **second** page, again" in page.content
    assert page.links == [
        {"text": "the second page", "url": "https://x.com/b"},
        {"text": "another site", "url": "https://y.com/c?d=1"},
    ]
    page = await fetcher.fetch("https://x.com/a", T)
    assert page.content == "only text" and page.links is None
    page = await fetcher.fetch("https://x.com/b", T, links=True)  # no archive has it
    assert page.status == "ok" and page.content == "only text" and page.links is None


def test_links_of_an_old_wikipedia_revision():
    text = """{{Infobox|maker=[[OpenAI]]}} [[Large language model#Use|A ''model'']] by [[OpenAI|them]].<ref>{{cite web
        |url=https://a.com/x |title=X}}</ref> [https://b.com The site] [[File:A.png|thumb|[[What?]]]] [[Category:AI]]"""
    assert wikipedia.links(text, "https://en.wikipedia.org/wiki/") == [
        {"text": "OpenAI", "url": "https://en.wikipedia.org/wiki/OpenAI"},
        {"text": "A model", "url": "https://en.wikipedia.org/wiki/Large_language_model"},
        {"text": "", "url": "https://a.com/x"},
        {"text": "The site", "url": "https://b.com"},
        {"text": "What?", "url": "https://en.wikipedia.org/wiki/What%3F"},
    ]


async def test_the_newest_copy_across_archives_wins(fetch):
    a = FakeArchive("commoncrawl", {"https://x.com": [(ago(days=30), "older copy")]})
    b = FakeArchive("wayback", {"https://x.com": [(ago(days=2), "newer copy")]})
    assert (await fetch("https://x.com", a, b)).archive == "wayback"
    assert (await fetch("https://x.com", a, b, fast=True)).archive == "commoncrawl"


async def test_an_archive_that_is_down_is_an_error_not_an_absence(fetch):
    down, empty = FakeArchive("wayback", {}, broken=True), FakeArchive("commoncrawl", {})
    assert (await fetch("https://x.com", down, empty)).status == "error"
    assert (await fetch("https://x.com", empty)).status == "no_content"
    unreadable = FakeArchive("wayback", {"https://x.com": [(ago(days=2), "a copy")]}, unreadable=True)
    assert (await fetch("https://x.com", unreadable, empty)).status == "error"


class FakeHttp:
    def __init__(self, content=b"", **headers):
        self.reply = SimpleNamespace(content=content, headers=headers, is_redirect="location" in headers)

    async def get(self, url, **_):
        return self.reply


async def test_common_crawl_must_return_the_copy_that_was_asked_for():
    def archive(url, saved):
        f = io.BytesIO()
        w = WARCWriter(f, gzip=True)
        http = StatusAndHeaders("200 OK", [("Content-Type", "text/html")], protocol="HTTP/1.1")
        headers = {"WARC-Date": saved}
        body = io.BytesIO(b"the page")
        w.write_record(
            w.create_warc_record(url, "response", body, http_headers=http, warc_headers_dict=headers)
        )
        return CommonCrawl(FakeHttp(f.getvalue()))

    capture = Capture(
        "commoncrawl", "https://x.com/a", datetime(2024, 1, 1, 9, tzinfo=UTC), 200, at=("f", 0, 1)
    )
    assert (await archive("https://x.com/a", "2024-01-01T09:00:00Z").read(capture)).data == b"the page"
    for url, saved in (
        ("https://x.com/a", "2024-01-03T09:00:00Z"),
        ("https://x.com/b", "2024-01-01T09:00:00Z"),
    ):
        with pytest.raises(ArchiveError):
            await archive(url, saved).read(capture)


async def test_a_redirect_from_a_later_copy_is_refused():
    capture = Capture(
        "wayback", "https://x.com", datetime(2024, 1, 1, tzinfo=UTC), 301, at=("20240101000000",)
    )

    async def target(**headers):
        return (await Wayback(FakeHttp(**headers))._with_target(capture)).redirect

    then, later = "Mon, 01 Jan 2024 00:00:00 GMT", "Wed, 03 Jan 2024 00:00:00 GMT"
    assert await target(**{"location": "https://x.com/old", "memento-datetime": then}) == "https://x.com/old"
    replayed = "https://web.archive.org/web/20240101000000id_/https://x.com/old"
    assert await target(location=replayed) == "https://x.com/old"
    for headers in (
        {"location": "https://x.com/winner", "memento-datetime": later},
        {"location": "https://x.com/winner"},
        {"location": replayed.replace("20240101", "20240103")},
    ):
        with pytest.raises(ArchiveError):
            await target(**headers)


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/",
        "http://[::1]/",
        "http://[::ffff:127.0.0.1]/",
        "http://localhost:8080/",
        "http://user:pw@example.com/",
        "file:///etc/passwd",
    ],
)
async def test_live_fetch_refuses_private_addresses(url):
    with pytest.raises(BlockedURL):
        await check_public(url)


def test_cutoffs():
    assert parse_cutoff("2026-10-01T02:00:00+02:00") == datetime(2026, 10, 1, tzinfo=UTC)
    for bad in ("2026-10-01T00:00:00", "yesterday", (datetime.now(UTC) + timedelta(days=1)).isoformat()):
        with pytest.raises(CutoffError):
            parse_cutoff(bad)
