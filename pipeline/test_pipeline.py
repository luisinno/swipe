#!/usr/bin/env python3
"""Pruebas unitarias para el pipeline diario de Swipe (`pipeline/fetch_and_summarize.py`).

Ejecutar con:
    python -m unittest pipeline/test_pipeline.py
"""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

# Asegura que el directorio raíz del repositorio esté en sys.path
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from pipeline import fetch_and_summarize as fp  # noqa: E402


SAMPLE_RSS_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Google AI Blog</title>
    <item>
      <title>Gemini 2.5 Flash lanza mejoras de velocidad &amp; razonamiento</title>
      <link>https://blog.google/technology/ai/gemini-2-5-flash/?utm_source=rss&amp;utm_medium=feed&amp;id=42#top</link>
      <description><![CDATA[<p>Nuevo modelo <b>eficiente</b> con ventana larga para tareas diarias.</p>]]></description>
      <pubDate>Thu, 17 Dec 2026 09:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Guia practica de prompts estructurados</title>
      <link>https://blog.google/technology/ai/prompts-estructurados/</link>
      <content:encoded><![CDATA[<p>Buenas practicas para obtener JSON fiable.</p>]]></content:encoded>
      <dc:date>2026-12-16T14:30:00Z</dc:date>
    </item>
  </channel>
</rss>
"""

SAMPLE_ATOM_XML = b"""<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>ScienceDaily Health</title>
  <entry>
    <title>Caminar 20 minutos tras comer mejora la glucosa diaria</title>
    <link rel="self" href="https://example.org/self-link" />
    <link rel="alternate" href="https://www.sciencedaily.com/releases/2026/12/walk-glucose.htm?fbclid=xyz123" />
    <summary type="html">&lt;p&gt;Un estudio clinico observa mejoras sostenidas con paseos cortos.&lt;/p&gt;</summary>
    <published>2026-12-18T05:00:00Z</published>
  </entry>
</feed>
"""


def _make_valid_item(
    *,
    item_id: str = "item-previo-1",
    url: str = "https://blog.google/technology/ai/noticia-ayer",
    headline: str = "Noticia previa verificada de ayer",
    category: str = "ia",
    published_at: str = "2026-12-17",
) -> dict:
    return {
        "id": item_id,
        "canonical_url": fp.normalize_url(url),
        "title_hash": fp.compute_title_hash(headline),
        "category": category,
        "category_label": fp.CATEGORY_LABELS[category],
        "headline": headline,
        "summary_beats": [
            "Primera frase clara y verificada de ejemplo.",
            "Segunda frase explicando cómo funciona el avance.",
            "Tercera frase detallando por qué resulta útil cada día.",
        ],
        "takeaway": "Quédate con esto: mantén siempre un histórico fiable como respaldo.",
        "source_name": "Google AI Blog",
        "source_url": url,
        "published_at": published_at,
        "tags": ["ia", "gemini", "swipe"],
        "created_at": "2026-12-17T06:30:00Z",
    }


class _FakeHTTPResponse:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._stream = io.BytesIO(body)
        self.status = status

    def read(self) -> bytes:
        return self._stream.read()

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, *args: object) -> None:
        return None


class TestUrlAndTitleNormalization(unittest.TestCase):
    def test_normalize_url_strips_utm_tracking_fragment_and_trailing_slash(self) -> None:
        raw = (
            "HTTPS://Blog.Google:443/technology/ai/gemini-flash//"
            "?utm_source=newsletter&b=2&utm_campaign=daily&fbclid=abc&a=1#comments"
        )
        expected = "https://blog.google/technology/ai/gemini-flash?a=1&b=2"
        self.assertEqual(fp.normalize_url(raw), expected)

    def test_normalize_url_rejects_non_http_schemes(self) -> None:
        self.assertEqual(fp.normalize_url("javascript:alert(1)"), "")
        self.assertEqual(fp.normalize_url("mailto:hola@example.com"), "")
        self.assertEqual(fp.normalize_url(""), "")

    def test_title_hash_is_accent_and_case_insensitive(self) -> None:
        h1 = fp.compute_title_hash("¡Guía Rápida de Hábitos con IA!")
        h2 = fp.compute_title_hash("guia rapida de habitos con ia")
        self.assertEqual(h1, h2)
        self.assertEqual(len(h1), 32)

    def test_title_similarity_detects_near_duplicates_and_distinguishes_topics(self) -> None:
        self.assertTrue(
            fp.are_titles_similar(
                "Gemini 2.5 Flash mejora la velocidad en tareas de razonamiento",
                "Gemini 2.5 Flash mejora la velocidad en tareas de razonamiento diario",
            )
        )
        self.assertFalse(
            fp.are_titles_similar(
                "Cómo dormir mejor regulando la luz matinal",
                "Nuevo modelo de inteligencia artificial para programar en Python",
            )
        )


class TestFeedParsing(unittest.TestCase):
    def test_parse_rss_feed(self) -> None:
        source = {"id": "google-ai", "name": "Google AI Blog", "category": "ia", "language": "en"}
        entries = fp.parse_feed_xml(SAMPLE_RSS_XML, source)
        self.assertEqual(len(entries), 2)

        first = entries[0]
        self.assertEqual(first["raw_title"], "Gemini 2.5 Flash lanza mejoras de velocidad & razonamiento")
        self.assertEqual(
            first["canonical_url"],
            "https://blog.google/technology/ai/gemini-2-5-flash?id=42",
        )
        self.assertEqual(first["published_at"], "2026-12-17")
        self.assertEqual(first["category"], "ia")
        self.assertEqual(first["category_label"], "IA")
        self.assertNotIn("<p>", first["excerpt"])
        self.assertIn("eficiente", first["excerpt"])

        second = entries[1]
        self.assertEqual(second["published_at"], "2026-12-16")
        self.assertIn("JSON fiable", second["excerpt"])

    def test_parse_atom_feed(self) -> None:
        source = {"id": "sd-health", "name": "ScienceDaily", "category": "salud", "language": "en"}
        entries = fp.parse_feed_xml(SAMPLE_ATOM_XML, source)
        self.assertEqual(len(entries), 1)
        entry = entries[0]
        self.assertEqual(
            entry["canonical_url"],
            "https://www.sciencedaily.com/releases/2026/12/walk-glucose.htm",
        )
        self.assertEqual(entry["published_at"], "2026-12-18")
        self.assertEqual(entry["category_label"], "Salud")
        self.assertNotIn("<p>", entry["excerpt"])

    def test_parse_malformed_xml_returns_empty_list_without_crashing(self) -> None:
        source = {"id": "broken", "name": "Broken Feed", "category": "tecnologia"}
        self.assertEqual(fp.parse_feed_xml(b"<rss><channel><unclosed>", source), [])


class TestDeduplicationAcrossDays(unittest.TestCase):
    def test_dedup_index_catches_url_with_utm_and_similar_title(self) -> None:
        yesterday_item = _make_valid_item(
            url="https://blog.google/technology/ai/gemini-2-5-flash?id=42",
            headline="Gemini 2.5 Flash lanza mejoras de velocidad y razonamiento",
        )
        index = fp.DeduplicationIndex([yesterday_item])

        # Misma URL con parámetros UTM nuevos -> duplicado
        self.assertTrue(
            index.is_duplicate(
                "https://blog.google/technology/ai/gemini-2-5-flash/?id=42&utm_source=twitter",
                "Titular completamente distinto pero misma URL",
            )
        )
        # URL diferente pero titular casi idéntico -> duplicado
        self.assertTrue(
            index.is_duplicate(
                "https://otro-medio.com/articulo-repub",
                "Gemini 2.5 Flash lanza mejoras de velocidad y razonamiento!",
            )
        )
        # Noticia realmente nueva -> permitida
        self.assertFalse(
            index.is_duplicate(
                "https://www.harvard.edu/health/sueno-profundo-2026",
                "Dormir siete horas constantes fortalece la memoria consolidada",
            )
        )


class TestOutputValidation(unittest.TestCase):
    def test_valid_item_passes_validation(self) -> None:
        item = _make_valid_item()
        ok, errors = fp.validate_news_item(item)
        self.assertTrue(ok, msg=f"Errores inesperados: {errors}")

    def test_invalid_items_are_rejected(self) -> None:
        bad_beats = _make_valid_item()
        bad_beats["summary_beats"] = ["Solo una frase."]
        ok, errors = fp.validate_news_item(bad_beats)
        self.assertFalse(ok)
        self.assertTrue(any("summary_beats" in e for e in errors))

        bad_category = _make_valid_item()
        bad_category["category"] = "farandula"
        ok, _ = fp.validate_news_item(bad_category)
        self.assertFalse(ok)

        bad_url = _make_valid_item()
        bad_url["canonical_url"] = "ftp://invalido.org/test"
        ok, _ = fp.validate_news_item(bad_url)
        self.assertFalse(ok)


class TestPipelineResilienceAndEndToEnd(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmpdir.name)
        self.sources_path = self.tmp_path / "sources.json"
        self.feed_path = self.tmp_path / "feed.json"

        self.sources_path.write_text(
            json.dumps(
                {
                    "sources": [
                        {
                            "id": "broken-source",
                            "name": "Fuente Caída",
                            "category": "ia",
                            "rss_url": "https://broken.example.com/rss.xml",
                            "priority": 100,
                        },
                        {
                            "id": "google-ai",
                            "name": "Google AI Blog",
                            "category": "ia",
                            "rss_url": "https://blog.google/rss.xml",
                            "priority": 90,
                        },
                        {
                            "id": "sd-health",
                            "name": "ScienceDaily",
                            "category": "salud",
                            "rss_url": "https://sciencedaily.com/atom.xml",
                            "priority": 60,
                        },
                    ]
                }
            ),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_preserves_previous_feed_when_all_sources_fail(self) -> None:
        previous_item = _make_valid_item(item_id="ayer-1", headline="Pieza guardada de ayer")
        fp.save_feed_atomic(self.feed_path, [previous_item])
        original_content = self.feed_path.read_text(encoding="utf-8")

        def always_fail(url: str, timeout: int) -> bytes:
            raise urllib.error.URLError("Sin conexión de red")

        result = fp.run_pipeline(
            sources_path=self.sources_path,
            feed_path=self.feed_path,
            seed_path=None,
            fetch_fn=always_fail,
            summarize_fn=fp.mock_summarize_for_dry_run,
            request_delay=0.0,
        )

        self.assertEqual(result["failed_sources"], 3)
        self.assertEqual(result["new_items_count"], 0)
        self.assertEqual(result["total_items_count"], 1)
        self.assertFalse(result["wrote_feed"])
        # El archivo anterior permanece intacto byte a byte
        self.assertEqual(self.feed_path.read_text(encoding="utf-8"), original_content)

    def test_preserves_previous_feed_when_gemini_fails(self) -> None:
        previous_item = _make_valid_item(item_id="ayer-2", headline="Pieza previa intacta")
        fp.save_feed_atomic(self.feed_path, [previous_item])

        def fake_fetch(url: str, timeout: int) -> bytes:
            return SAMPLE_ATOM_XML

        def failing_gemini(entry: dict) -> None:
            return None

        result = fp.run_pipeline(
            sources_path=self.sources_path,
            feed_path=self.feed_path,
            seed_path=None,
            fetch_fn=fake_fetch,
            summarize_fn=failing_gemini,
            request_delay=0.0,
        )

        self.assertEqual(result["new_items_count"], 0)
        self.assertFalse(result["wrote_feed"])
        saved = json.loads(self.feed_path.read_text(encoding="utf-8"))
        self.assertEqual(len(saved["items"]), 1)
        self.assertEqual(saved["items"][0]["id"], "ayer-2")

    def test_one_broken_source_does_not_block_healthy_sources_and_deduplicates_previous_day(self) -> None:
        # Dejamos una noticia ya existente de ayer (la primera del RSS)
        existing_from_yesterday = _make_valid_item(
            item_id="gemini-ayer",
            url="https://blog.google/technology/ai/gemini-2-5-flash?id=42",
            headline="Gemini 2.5 Flash lanza mejoras de velocidad & razonamiento",
            published_at="2026-12-17",
        )
        fp.save_feed_atomic(self.feed_path, [existing_from_yesterday])

        def mixed_fetch(url: str, timeout: int) -> bytes:
            if "broken.example.com" in url:
                raise TimeoutError("Read timed out")
            if "blog.google" in url:
                return SAMPLE_RSS_XML
            return SAMPLE_ATOM_XML

        result = fp.run_pipeline(
            sources_path=self.sources_path,
            feed_path=self.feed_path,
            seed_path=None,
            fetch_fn=mixed_fetch,
            summarize_fn=fp.mock_summarize_for_dry_run,
            request_delay=0.0,
        )

        self.assertEqual(result["failed_sources"], 1)
        # Deben entrar 2 nuevas (1 de RSS no repetida + 1 de Atom); la repetida del RSS se omite
        self.assertEqual(result["new_items_count"], 2)
        self.assertEqual(result["total_items_count"], 3)
        self.assertTrue(result["wrote_feed"])

        saved = json.loads(self.feed_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["item_count"], 3)
        # Ordenado por published_at descendente (2026-12-18 primero)
        self.assertEqual(saved["items"][0]["published_at"], "2026-12-18")
        for item in saved["items"]:
            ok, errors = fp.validate_news_item(item)
            self.assertTrue(ok, msg=f"Item inválido en feed.json: {errors}")

    def test_gemini_rest_api_parsing_and_header_security(self) -> None:
        entry = fp.parse_feed_xml(
            SAMPLE_ATOM_XML,
            {"id": "sd", "name": "ScienceDaily", "category": "salud", "language": "en"},
        )[0]

        captured_request: dict = {}

        def fake_urlopen(req, timeout=15):
            captured_request["url"] = req.full_url
            captured_request["headers"] = dict(req.header_items())
            gemini_json = {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "headline": "Caminar 20 minutos tras comer estabiliza la glucosa",
                                            "summary_beats": [
                                                "Un estudio clínico analizó paseos cortos después de cada comida.",
                                                "Caminar suavemente 20 minutos reduce picos de glucosa en sangre.",
                                                "El efecto se mantiene sin necesidad de entrenamiento intenso.",
                                                "Es un hábito sencillo y gratuito aplicable a cualquier rutina.",
                                            ],
                                            "takeaway": "Un paseo breve tras comer mejora tu energía y salud metabólica.",
                                            "tags": ["Salud", "#Habitos", "glucosa"],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            }
            return _FakeHTTPResponse(json.dumps(gemini_json).encode("utf-8"))

        item = fp.summarize_with_gemini(
            entry,
            api_key="test-secret-key",
            model="gemini-2.5-flash",
            urlopen_fn=fake_urlopen,
        )
        self.assertIsNotNone(item)
        assert item is not None
        # La clave va por cabecera y NUNCA en la URL
        self.assertNotIn("test-secret-key", captured_request["url"])
        self.assertEqual(captured_request["headers"].get("X-goog-api-key"), "test-secret-key")
        self.assertTrue(item["takeaway"].startswith("Quédate con esto:"))
        self.assertEqual(item["tags"], ["salud", "habitos", "glucosa"])

    def test_supabase_upsert_uses_on_conflict_canonical_url(self) -> None:
        item = _make_valid_item()
        captured: dict = {}

        def fake_urlopen(req, timeout=15):
            captured["url"] = req.full_url
            captured["headers"] = dict(req.header_items())
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _FakeHTTPResponse(b"", status=201)

        ok = fp.upsert_to_supabase(
            [item],
            supabase_url="https://demo-project.supabase.co",
            service_role_key="srv-role-test",
            urlopen_fn=fake_urlopen,
        )
        self.assertTrue(ok)
        self.assertEqual(
            captured["url"],
            "https://demo-project.supabase.co/rest/v1/news_items?on_conflict=canonical_url",
        )
        self.assertEqual(captured["headers"].get("Authorization"), "Bearer srv-role-test")
        self.assertEqual(captured["body"][0]["canonical_url"], item["canonical_url"])
        self.assertEqual(captured["body"][0]["title_hash"], item["title_hash"])

    def test_dry_run_mode_runs_offline_without_keys_or_writes(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            result = fp.run_pipeline(
                sources_path=self.sources_path,
                feed_path=self.feed_path,
                seed_path=None,
                dry_run=True,
            )
        self.assertTrue(result["dry_run"])
        self.assertGreaterEqual(result["new_items_count"], 1)
        self.assertFalse(result["wrote_feed"])
        self.assertFalse(self.feed_path.exists())

    def test_merge_and_trim_caps_at_max_items_sorted_newest_first(self) -> None:
        existing = [
            _make_valid_item(
                item_id=f"old-{i}",
                url=f"https://example.org/post-{i}",
                headline=f"Noticia historica numero {i}",
                published_at=f"2026-10-{(i % 28) + 1:02d}",
            )
            for i in range(65)
        ]
        newest = [
            _make_valid_item(
                item_id="today-top",
                url="https://example.org/today-top",
                headline="Novedad destacada de hoy",
                published_at="2026-12-18",
            )
        ]
        merged = fp.merge_and_trim_feed(newest, existing, max_items=60)
        self.assertEqual(len(merged), 60)
        self.assertEqual(merged[0]["id"], "today-top")
        self.assertEqual(merged[0]["published_at"], "2026-12-18")


if __name__ == "__main__":
    unittest.main()
