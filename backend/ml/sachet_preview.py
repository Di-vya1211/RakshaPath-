"""Read one NDMA RSS snapshot and at most one linked CAP document for schema review."""
import json
import os
import re
import tempfile
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin
from xml.etree import ElementTree as ET

import httpx

BASE = "https://sachet.ndma.gov.in/cap_public_website/"
RSS = BASE + "rss/rss_india.xml"
CAP = BASE + "FetchXMLFile?identifier="
LIMIT = 4_000_000


def cap_link(href):
    try:
        url = urljoin(RSS, (href or "").strip())
    except ValueError:
        return None
    return url if re.fullmatch(re.escape(CAP) + r"[A-Za-z0-9._-]{1,160}", url) else None


class Listing(HTMLParser):
    """Use HTML only for discovery. Never interpret descriptions as verified alerts."""

    def __init__(self):
        super().__init__()
        self.root = ET.Element("rss", source="HTML")
        self.channel = ET.SubElement(self.root, "channel")
        self.current = None

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        self.current = None
        url = cap_link(dict(attrs).get("href"))
        if url:
            item = ET.SubElement(self.channel, "item")
            ET.SubElement(item, "link").text = url
            self.current = ET.SubElement(item, "title")

    def handle_data(self, data):
        if self.current is not None:
            self.current.text = ((self.current.text or "") + data)[:4096]

    def handle_endtag(self, tag):
        if tag == "a":
            self.current = None


def parse(raw, kind):
    if len(raw) > LIMIT or b"\0" in raw or b"<!ENTITY" in raw.upper():
        raise ValueError("unsupported document")
    if kind == "rss" and re.match(rb"\s*(?:<!doctype\s+html[^>]*>\s*)?<html[\s>]", raw.removeprefix(b"\xef\xbb\xbf"), re.I):
        listing = Listing()
        listing.feed(raw.decode("utf-8-sig"))
        listing.close()
        if not len(listing.channel):
            raise ValueError("No supported NDMA CAP links in HTML")
        return listing.root
    if b"<!DOCTYPE" in raw.upper():
        raise ValueError("unsupported XML")
    root = ET.fromstring(raw.decode("utf-8-sig"))
    if kind == "rss":
        if root.tag != "rss" or root.find("channel") is None:
            raise ValueError("expected RSS channel")
    elif root.tag != "{urn:oasis:names:tc:emergency:cap:1.2}alert":
        raise ValueError("expected CAP 1.2")
    return root


def fetch(client, directory, url):
    kind = "rss" if url == RSS else "cap"
    if kind == "cap" and not re.fullmatch(re.escape(CAP) + r"[A-Za-z0-9._-]{1,160}", url):
        raise ValueError("unexpected CAP URL")
    path = directory / (sha256(url.encode()).hexdigest() + ".json")
    cached = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    headers = {"If-None-Match": cached["etag"]} if cached.get("etag") else {}
    headers["Accept"] = ("application/rss+xml, application/xml, text/xml" if kind == "rss"
                         else "application/cap+xml, application/xml, text/xml")
    with client.stream("GET", url, headers=headers, follow_redirects=False) as response:
        print(kind, "HTTP", response.status_code)
        if response.status_code == 304 and "If-None-Match" in headers and cached.get("xml"):
            return parse(cached["xml"].encode(), kind)
        if response.status_code != 200:
            raise ValueError("no usable response")
        raw = bytearray()
        for block in response.iter_bytes(chunk_size=32768):
            raw.extend(block)
            if len(raw) > LIMIT:
                raise ValueError("size limit")
        mime = response.headers.get("content-type", "missing").split(";")[0].strip().lower()
        print(kind, "content-type", ascii(mime[:70]), "bytes", len(raw))
        try:
            root = parse(bytes(raw), kind)
        except (ValueError, ET.ParseError) as exc:
            # Never print response text, links, attributes, credentials or identifiers.
            prefix = bytes(raw[:16384])
            tags = re.findall(rb"<(/?[a-zA-Z][a-zA-Z0-9_.:-]{0,48})(?=[\s/>])", prefix)
            names = [t.decode("ascii").lower() for t in tags[:24]]
            print("First tags", " ".join(names) or "(none)")
            if any(t in names for t in ("html", "head", "body")) and "rss" not in names and "alert" not in names:
                raise ValueError("HTML-like page received. No usable feed.") from exc
            if isinstance(exc, ET.ParseError):
                print("XML error line and column", *exc.position)
            raise
        data = dict(etag=response.headers.get("etag"), xml=raw.decode("utf-8"))
        with tempfile.NamedTemporaryFile("w", dir=directory, delete=False, encoding="utf-8") as tmp:
            json.dump(data, tmp)
        os.replace(tmp.name, path)
        print(kind, "ETag present", bool(data["etag"]))
        return root


def candidates(root):
    found = {}
    for item in root.findall("./channel/item"):
        url = cap_link(item.findtext("link"))
        if url:
            hint = bool(re.search(r"uttarakhand|rudraprayag|उत्तराखंड|रुद्रप्रयाग", " ".join(item.itertext()), re.I))
            found[url] = hint or found.get(url, False)
    return found


def main():
    directory = Path.home() / "RakshaPath-Pilot" / "sachet-preview"
    directory.mkdir(parents=True, exist_ok=True)
    print("Schema review only | NH107 applicability UNKNOWN | no dispatch")
    with httpx.Client(timeout=20) as client:
        rss = fetch(client, directory, RSS)
        links = candidates(rss)
        print(rss.get("source", "RSS"), "items", len(rss.findall("./channel/item")), "unique CAP links", len(links))
        print("Uttarakhand text hints", sum(links.values()))
        if not links:
            print("No supported links. CAP schema unchecked.")
            return
        url = max(links, key=links.get)
        print("Sample", "keyword match" if links[url] else "national schema example")
        root = fetch(client, directory, url)
        print("CAP 1.2 XML parsed | sample only | road status UNKNOWN")
        print("CAP fields", sorted({x.tag.split("}")[-1] for x in root}))
        infos = root.findall("{*}info")
        print("Info blocks", len(infos))
        print("Info fields", sorted({x.tag.split("}")[-1] for info in infos for x in info}))
        print("Area fields", sorted({x.tag.split("}")[-1] for area in root.findall("{*}info/{*}area") for x in area}))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, ET.ParseError, httpx.HTTPError, OSError) as exc:
        raise SystemExit("Review unavailable: " + type(exc).__name__ + " " + str(exc)[:140])
