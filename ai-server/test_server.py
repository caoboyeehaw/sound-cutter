"""Tests for the AI server using the built-in test backend (no GPU or downloads). Run: python -m unittest test_server.py"""
import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import server


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(server.TestBackend(), "tok", server.DEV_ORIGINS))
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def call(self, path, body=None, token="tok", origin=None):
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode() if body is not None else None)
        if body is not None:
            req.add_header("Content-Type", "application/json")
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        if origin:
            req.add_header("Origin", origin)
        try:
            with self.opener.open(req, timeout=10) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_health(self):
        code, _, body = self.call("/health")
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(body)["ok"])

    def test_token_required(self):
        self.assertEqual(self.call("/health", token="nope")[0], 401)
        self.assertEqual(self.call("/generate", {"prompt": "x"}, token=None)[0], 401)

    def test_generate_wav(self):
        code, headers, body = self.call("/generate", {"prompt": "tank cannon shot", "seconds": 0.5, "seed": 4})
        self.assertEqual(code, 200)
        self.assertEqual(headers["Content-Type"], "audio/wav")
        self.assertEqual(body[:4], b"RIFF")
        # Same seed, same sound.
        self.assertEqual(body, self.call("/generate", {"prompt": "tank cannon shot", "seconds": 0.5, "seed": 4})[2])

    def test_bad_requests(self):
        self.assertEqual(self.call("/generate", {"prompt": "  "})[0], 400)
        self.assertEqual(self.call("/generate", {"prompt": "x", "seconds": "lots"})[0], 400)
        self.assertEqual(self.call("/nope")[0], 404)

    def test_cors_only_for_known_origins(self):
        _, h, _ = self.call("/health", origin="http://localhost:1420")
        self.assertEqual(h["Access-Control-Allow-Origin"], "http://localhost:1420")
        _, h, _ = self.call("/health", origin="https://evil.example")
        self.assertIsNone(h["Access-Control-Allow-Origin"])

    def test_refuses_network_listen_without_token(self):
        self.assertEqual(server.main(["--model", "test", "--host", "0.0.0.0"]), 2)


if __name__ == "__main__":
    unittest.main()
