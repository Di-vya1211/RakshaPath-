import tempfile
import unittest
from pathlib import Path
import httpx
from ml import sachet_preview as s


class SachetPreview(unittest.TestCase):
    def test_duplicate(self):
        item = f"<item><link>{s.CAP}42</link><title>Uttarakhand</title></item>"
        root = s.parse(("<rss><channel>" + item * 2 + "</channel></rss>").encode(), "rss")
        self.assertEqual(s.candidates(root), {s.CAP + "42": True})

    def test_bad_url(self):
        with self.assertRaises(ValueError):
            s.fetch(None, None, "https://example.org/FetchXMLFile?identifier=1")

    def test_xml(self):
        for raw in (b"<html/>", b"<!DOCTYPE rss><rss><channel/></rss>", b"x" * (s.LIMIT+1)):
            with self.assertRaises(ValueError):
                s.parse(raw, "rss")

    def test_etag(self):
        def respond(request):
            if "if-none-match" in request.headers:
                self.assertEqual(request.headers["if-none-match"], '"abc"')
                return httpx.Response(304)
            return httpx.Response(200, headers={"ETag": '"abc"'}, content=b'<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><info/></alert>')
        with tempfile.TemporaryDirectory() as d, httpx.Client(transport=httpx.MockTransport(respond)) as c:
            for _ in range(2):
                self.assertIsNotNone(s.fetch(c, Path(d), s.CAP+"123").find("{*}info"))

    def test_unexpected_304(self):
        with tempfile.TemporaryDirectory() as d, httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(304))) as c:
            with self.assertRaises(ValueError):
                s.fetch(c, Path(d), s.RSS)

    def test_invalid_response_is_not_cached(self):
        for body, error in [(b"<html><head><meta></head></html>", ValueError),
                            (b"<rss><channel></rss>", s.ET.ParseError)]:
            def reply(request):
                self.assertIn("application/rss+xml", request.headers["accept"])
                return httpx.Response(200, content=body)
            with tempfile.TemporaryDirectory() as d, httpx.Client(transport=httpx.MockTransport(reply)) as c:
                with self.assertRaises(error):
                    s.fetch(c, Path(d), s.RSS)
                self.assertEqual(list(Path(d).iterdir()), [])

    def test_rss_with_xml_body(self):
        def reply(request):
            return httpx.Response(200, content=b"<rss><channel/></rss>", headers={"Content-Type": "application/rss+xml"})
        with tempfile.TemporaryDirectory() as d, httpx.Client(transport=httpx.MockTransport(reply)) as c:
            self.assertEqual(s.fetch(c, Path(d), s.RSS).tag, "rss")

    def test_html_discovery(self):
        body = f"""<!DOCTYPE html><html><head><meta charset='UTF-8'></head><body>
            <a href="{s.RSS}">Listing</a>
            <a href="{s.CAP}1">Other</a>
            <a href="/cap_public_website/FetchXMLFile?identifier=1"><b>उत्तराखंड</b></a>
            <a href="{s.CAP}2">Other</a></body></html>"""
        root = s.parse(body.encode(), "rss")
        self.assertEqual(s.candidates(root), {s.CAP+"1": True, s.CAP+"2": False})

    def test_ignore_unsafe_links(self):
        for url in ["https://other.invalid/FetchXMLFile?identifier=1", s.CAP+"1&other=2",
                    s.CAP+"../a", "javascript:alert(1)", s.CAP.replace("https:", "http:")+"4"]:
            with self.assertRaises(ValueError):
                s.parse(f'<html><a href="{url}">Rudraprayag</a></html>'.encode(), "rss")

    def test_html_never_cap(self):
        with self.assertRaises((ValueError, s.ET.ParseError)):
            s.parse(f'<html><a href="{s.CAP}42">Alert</a></html>'.encode(), "cap")

    def test_html_cache_and_cap(self):
        def reply(request):
            if str(request.url) == s.RSS:
                if request.headers.get("If-None-Match") == '"list"':
                    return httpx.Response(304)
                html = "<html><head><meta></head><body>" + "".join(
                    f'<a href="{s.CAP}{n}">Example</a>' for n in range(100)) + "</body></html>"
                return httpx.Response(200, headers={"ETag": '"list"', "Content-Type": "text/html"}, text=html)
            return httpx.Response(200, content=b'<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><info/></alert>')
        with tempfile.TemporaryDirectory() as d, httpx.Client(transport=httpx.MockTransport(reply)) as c:
            for _ in range(2):
                links = s.candidates(s.fetch(c, Path(d), s.RSS))
                self.assertEqual(len(links), 100)
            self.assertIsNotNone(s.fetch(c, Path(d), next(iter(links))).find("{*}info"))
