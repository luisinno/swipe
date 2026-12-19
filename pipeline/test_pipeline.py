#!/usr/bin/env python3
"""Pruebas unitarias para el pipeline diario de Swipe (`pipeline/fetch_and_summarize.py`).

Ejecutar con:
    python -m unittest pipeline/test_pipeline.py
"""

from __future__ import annotations

import io
import json
import logging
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
      <title>Gemini 3.8 Flash lanza mejoras de velocidad &amp; razonamiento</title>
      <link>https://blog.google/technology/ai/gemini-3-8-flash/?utm_source=rss&amp;utm_medium=feed&amp;id=42#top</link>
      <description><![CDATA[<p>Nuevo modelo <b>eficiente</b> con ventana larga para tareas diarias.</p>]]></description>
      <pubDate>Fri, 18 Dec 2026 09:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Guia practica de prompts estructurados</title>
      <link>https://blog.google/technology/ai/prompts-estructurados/</link>
      <content:encoded><![CDATA[<p>Buenas practicas para obtener JSON fiable.</p>]]></content:encoded>
      <dc:date>2026-12-17T14:30:00Z</dc:date>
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
    <published>2026-12-19T05:00:00Z</published>
  </entry>
</feed>
"""


def _make_valid_item(
    *,
    item_id: str = "item-previo-1",
    url: str = "https://blog.google/technology/ai/noticia-ayer",
    headline: str = "Noticia previa verificada de ayer",
    category: str = "ia",
    published_at: str = "2026-12-18",
    image: dict | None = None,
    image_query: str = "data center servers",
    interaction_type: str = "parallax",
    hotspots: list | None = None,
    compare: dict | None = None,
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
        "source_url": fp.normalize_url(url),
        "published_at": published_at,
        "tags": ["ia", "gemini", "swipe"],
        "image_query": image_query,
        "image_alt": f"Imagen sobre {headline}",
        "interaction_type": interaction_type,
        "hotspots": hotspots or [],
        "compare": compare,
        "image": image,
        "created_at": f"{published_at}T06:23:00Z",
    }


def _make_wikimedia_page(
    *,
    index: int = 1,
    title: str = "File:Modern_data_center_aisle.jpg",
    mime: str = "image/jpeg",
    width: int = 1600,
    height: int = 1067,
    license_short: str = "CC BY-SA 4.0",
    artist: str = "<span>Jane Photographer</span>",
    non_free: str = "",
    thumburl: str = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Modern_data_center_aisle.jpg/960px-Modern_data_center_aisle.jpg",
    url: str = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Modern_data_center_aisle.jpg",
    descriptionurl: str = "https://commons.wikimedia.org/wiki/File:Modern_data_center_aisle.jpg",
) -> dict:
    extmetadata: dict = {
        "LicenseShortName": {"value": license_short},
        "Artist": {"value": artist},
    }
    if non_free:
        extmetadata["NonFree"] = {"value": non_free}
    return {
        "index": index,
        "title": title,
        "imageinfo": [
            {
                "url": url,
                "thumburl": thumburl,
                "descriptionurl": descriptionurl,
                "width": width,
                "height": height,
                "mime": mime,
                "extmetadata": extmetadata,
            }
        ],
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
                "Gemini 3.8 Flash mejora la velocidad en tareas de razonamiento",
                "Gemini 3.8 Flash mejora la velocidad en tareas de razonamiento diario",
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
        self.assertEqual(first["raw_title"], "Gemini 3.8 Flash lanza mejoras de velocidad & razonamiento")
        self.assertEqual(
            first["canonical_url"],
            "https://blog.google/technology/ai/gemini-3-8-flash?id=42",
        )
        self.assertEqual(first["published_at"], "2026-12-18")
        self.assertEqual(first["category"], "ia")
        self.assertEqual(first["category_label"], "IA")
        self.assertNotIn("<p>", first["excerpt"])
        self.assertIn("eficiente", first["excerpt"])

        second = entries[1]
        self.assertEqual(second["published_at"], "2026-12-17")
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
        self.assertEqual(entry["published_at"], "2026-12-19")
        self.assertEqual(entry["category_label"], "Salud")
        self.assertNotIn("<p>", entry["excerpt"])

    def test_parse_malformed_xml_returns_empty_list_without_crashing(self) -> None:
        source = {"id": "broken", "name": "Broken Feed", "category": "tecnologia"}
        self.assertEqual(fp.parse_feed_xml(b"<rss><channel><unclosed>", source), [])


class TestBlockArchivePaginationAndDeduplication(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmpdir.name) / "data"
        self.index_path = self.data_dir / "index.json"
        self.blocks_dir = self.data_dir / "blocks"
        self.feed_path = self.data_dir / "feed.json"

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_permanent_blocks_keep_all_items_over_65_without_trimming(self) -> None:
        # 72 piezas históricas -> NO se recorta a 60; se divide en 8 bloques (7x10 + 1x2)
        items = [
            _make_valid_item(
                item_id=f"hist-{i:03d}",
                url=f"https://example.org/news/article-{i:03d}",
                headline=f"Noticia historica numero {i:03d} sobre ciencia",
                published_at=f"2026-{(i // 25) + 10:02d}-{(i % 25) + 1:02d}",
            )
            for i in range(72)
        ]

        index_payload = fp.save_archive_blocks(
            items,
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            page_size=10,
            feed_mirror_limit=30,
        )

        self.assertEqual(index_payload["version"], 2)
        self.assertEqual(index_payload["total_items"], 72)
        self.assertEqual(index_payload["page_size"], 10)
        self.assertEqual(len(index_payload["blocks"]), 8)
        self.assertEqual(index_payload["blocks"][0]["id"], "block-0001")
        self.assertEqual(index_payload["blocks"][0]["path"], "data/blocks/block-0001.json")
        self.assertEqual(index_payload["blocks"][0]["count"], 10)
        self.assertEqual(index_payload["blocks"][-1]["id"], "block-0008")
        self.assertEqual(index_payload["blocks"][-1]["count"], 2)
        self.assertEqual(index_payload["latest_date"], index_payload["blocks"][0]["newest_date"])

        # Verificar que cada bloque existe en disco y suma 72 piezas exactas
        reloaded = fp.load_all_existing_items(
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            seed_path=None,
        )
        self.assertEqual(len(reloaded), 72)

        # Verificar que data/feed.json es el espejo retrocompatible de las últimas 30 piezas
        feed_mirror = json.loads(self.feed_path.read_text(encoding="utf-8"))
        self.assertEqual(feed_mirror["item_count"], 30)
        self.assertEqual(len(feed_mirror["items"]), 30)
        self.assertEqual(feed_mirror["items"][0]["published_at"], index_payload["latest_date"])

    def test_deduplication_catches_items_stored_in_older_blocks(self) -> None:
        # Creamos 68 piezas en 7 bloques; la más antigua cae en block-0007
        items = [
            _make_valid_item(
                item_id=f"arc-{i:03d}",
                url=f"https://example.org/archive/post-{i:03d}",
                headline=f"Avance verificado numero {i:03d} en aprendizaje",
                published_at=f"2026-{(i // 24) + 10:02d}-{(i % 24) + 1:02d}",
            )
            for i in range(68)
        ]
        fp.save_archive_blocks(
            items,
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            page_size=10,
        )

        # Cargamos todo el historial desde bloques
        loaded = fp.load_all_existing_items(
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            seed_path=None,
        )
        dedup = fp.DeduplicationIndex(loaded)

        # La pieza 0 está en el último bloque (fuera del espejo de 30 de feed.json) y DEBE detectarse
        self.assertTrue(
            dedup.is_duplicate(
                "https://example.org/archive/post-000?utm_source=digest",
                "Otro titular distinto",
            )
        )
        self.assertTrue(
            dedup.is_duplicate(
                "https://otra-fuente.com/repub",
                "Avance verificado numero 000 en aprendizaje!",
            )
        )
        self.assertFalse(
            dedup.is_duplicate(
                "https://example.org/archive/brand-new-999",
                "Estudio completamente nuevo sobre memoria espacial en estudiantes",
            )
        )


class TestWikimediaLicenseFilterAndResolver(unittest.TestCase):
    def test_strict_license_filter_accepts_only_open_licenses(self) -> None:
        accepted_cases = [
            ("CC0", "CC0"),
            ("CC0 1.0", "CC0"),
            ("Public domain", "Public domain"),
            ("PD-USGov", "Public domain"),
            ("CC BY 4.0", "CC BY 4.0"),
            ("CC-BY-SA-4.0", "CC BY-SA 4.0"),
            ("CC BY 3.0", "CC BY 3.0"),
            ("CC BY-SA 3.0", "CC BY-SA 3.0"),
            ("CC BY 2.0", "CC BY 2.0"),
            ("CC BY-SA 2.0", "CC BY-SA 2.0"),
        ]
        for raw, expected in accepted_cases:
            ext = {"LicenseShortName": {"value": raw}}
            self.assertEqual(fp.normalize_open_license(ext), expected, msg=f"Falló licencia válida: {raw}")

        rejected_cases = [
            "CC BY-NC 4.0",
            "CC BY-NC-SA 4.0",
            "CC BY-ND 3.0",
            "Fair use",
            "Copyrighted",
            "All rights reserved",
            "GFDL",
            "GPL",
            "Unknown",
            "",
        ]
        for raw in rejected_cases:
            ext = {"LicenseShortName": {"value": raw}}
            self.assertIsNone(fp.normalize_open_license(ext), msg=f"Debió rechazar licencia: {raw}")

        # NonFree=true siempre se rechaza aunque el texto parezca abierto
        self.assertIsNone(
            fp.normalize_open_license({"LicenseShortName": {"value": "CC BY 4.0"}, "NonFree": {"value": "true"}})
        )

    def test_fetch_wikimedia_image_skips_invalid_files_and_returns_legal_photo(self) -> None:
        pages = [
            # Rechazada: licencia NC
            _make_wikimedia_page(index=1, title="File:Photo_nc.jpg", license_short="CC BY-NC 4.0"),
            # Rechazada: SVG / no raster
            _make_wikimedia_page(index=2, title="File:Vector_graph.svg", mime="image/svg+xml"),
            # Rechazada: ancho < 600px
            _make_wikimedia_page(index=3, title="File:Tiny_thumb.jpg", width=400, height=300),
            # Rechazada: logo en nombre de archivo
            _make_wikimedia_page(index=4, title="File:Company_logo_2026.png", mime="image/png"),
            # Aceptada: JPEG >= 600px, CC BY-SA 4.0
            _make_wikimedia_page(index=5, title="File:Solar_battery_storage_grid.jpg", license_short="CC BY-SA 4.0"),
        ]

        captured_headers: dict = {}

        def fake_urlopen(req, timeout=15):
            captured_headers.update(dict(req.header_items()))
            return _FakeHTTPResponse(json.dumps({"query": {"pages": pages}}).encode("utf-8"))

        img = fp.fetch_wikimedia_image(
            "solar battery power grid",
            "tecnologia",
            alt="Parque de baterías de red eléctrica",
            interaction_type="hotspots",
            hotspots=[
                {"x": 30, "y": 40, "label": "Módulos", "detail": "Contenedores LFP de alta densidad."},
                {"x": 70, "y": 60, "label": "Inversor", "detail": "Estabiliza la frecuencia de red."},
            ],
            urlopen_fn=fake_urlopen,
        )

        self.assertIsNotNone(img)
        assert img is not None
        self.assertIn("SwipeNewsBot", captured_headers.get("User-agent", ""))
        self.assertTrue(img["url"].endswith("960px-Modern_data_center_aisle.jpg"))
        self.assertTrue(img["thumb_url"].endswith("330px-Modern_data_center_aisle.jpg"))
        self.assertEqual(img["license"], "CC BY-SA 4.0")
        self.assertIn("Jane Photographer", img["credit"])
        self.assertIn("Wikimedia Commons", img["credit"])
        self.assertEqual(img["source_page"], "https://commons.wikimedia.org/wiki/File:Modern_data_center_aisle.jpg")
        self.assertEqual(img["interaction_type"], "hotspots")
        self.assertEqual(len(img["hotspots"]), 2)
        self.assertIsNone(img["compare"])

    def test_fetch_wikimedia_image_retries_category_fallback_and_handles_total_failure(self) -> None:
        calls: list[str] = []

        def fallback_urlopen(req, timeout=15):
            calls.append(req.full_url)
            if len(calls) == 1:
                # Primera consulta devuelve solo licencias no válidas
                bad = [_make_wikimedia_page(index=1, license_short="Fair use")]
                return _FakeHTTPResponse(json.dumps({"query": {"pages": bad}}).encode("utf-8"))
            # Segunda consulta (categoría) devuelve imagen CC0 válida
            good = [_make_wikimedia_page(index=1, title="File:University_study_desk.jpg", license_short="CC0")]
            return _FakeHTTPResponse(json.dumps({"query": {"pages": good}}).encode("utf-8"))

        img = fp.fetch_wikimedia_image("obscure query xyz", "estudios", urlopen_fn=fallback_urlopen)
        self.assertEqual(len(calls), 2)
        self.assertIsNotNone(img)
        assert img is not None
        self.assertEqual(img["license"], "CC0")

        # Si falla la red en ambas consultas devuelve None sin lanzar excepción
        def broken_urlopen(req, timeout=15):
            raise urllib.error.URLError("offline")

        self.assertIsNone(fp.fetch_wikimedia_image("any query", "salud", urlopen_fn=broken_urlopen))


class TestGeminiModelFallbackAndVisualSchema(unittest.TestCase):
    def test_gemini_fallback_chain_recovers_from_404_and_429_without_leaking_key(self) -> None:
        entry = fp.parse_feed_xml(
            SAMPLE_ATOM_XML,
            {"id": "sd", "name": "ScienceDaily", "category": "salud", "language": "en"},
        )[0]

        attempted_urls: list[str] = []
        secret_key = "SUPER-SECRET-GEMINI-KEY-DO-NOT-LOG"

        def fake_urlopen(req, timeout=15):
            attempted_urls.append(req.full_url)
            self.assertNotIn(secret_key, req.full_url)
            self.assertEqual(req.get_header("X-goog-api-key"), secret_key)

            if "gemini-3.8-flash" in req.full_url:
                raise urllib.error.HTTPError(
                    req.full_url,
                    404,
                    "Not Found",
                    hdrs=None,
                    fp=io.BytesIO(b'{"error":{"message":"Model gemini-3.8-flash not found"}}'),
                )
            if "gemini-3.6-flash" in req.full_url:
                raise urllib.error.HTTPError(
                    req.full_url,
                    429,
                    "Too Many Requests",
                    hdrs=None,
                    fp=io.BytesIO(b'{"error":{"message":"Quota exceeded for model"}}'),
                )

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
                                            "image_query": "walking park sunlight path",
                                            "image_alt": "Persona caminando por un parque soleado",
                                            "interaction_type": "compare",
                                            "hotspots": [],
                                            "compare": {
                                                "before_label": "Sentado",
                                                "after_label": "Paseo 20 min",
                                                "before_note": "Pico rápido de glucosa tras comer.",
                                                "after_note": "Curva más estable y menor fatiga.",
                                            },
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            }
            return _FakeHTTPResponse(json.dumps(gemini_json).encode("utf-8"))

        with self.assertLogs("swipe.pipeline", level=logging.INFO) as captured_logs:
            item = fp.summarize_with_gemini(
                entry,
                api_key=secret_key,
                model="gemini-3.8-flash",
                urlopen_fn=fake_urlopen,
                retry_delay=0.0,
            )

        self.assertIsNotNone(item)
        assert item is not None
        self.assertEqual(len(attempted_urls), 3)
        self.assertIn("gemini-3.8-flash", attempted_urls[0])
        self.assertIn("gemini-3.6-flash", attempted_urls[1])
        self.assertIn("gemini-3.5-flash-lite", attempted_urls[2])

        # Ningún log debe filtrar jamás la clave API
        all_logs = "\n".join(captured_logs.output)
        self.assertNotIn(secret_key, all_logs)
        self.assertIn("404", all_logs)
        self.assertIn("429", all_logs)

        self.assertEqual(item["image_query"], "walking park sunlight path")
        self.assertEqual(item["interaction_type"], "compare")
        self.assertIsNotNone(item["compare"])
        self.assertTrue(item["takeaway"].startswith("Quédate con esto:"))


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

        bad_img = _make_valid_item(image={"url": "http://insecure.example/x.jpg", "license": "", "credit": ""})
        ok, _ = fp.validate_news_item(bad_img)
        self.assertFalse(ok)


class TestPipelineResilienceAndEnrichImages(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.data_dir = self.root / "data"
        self.sources_path = self.root / "sources.json"
        self.feed_path = self.data_dir / "feed.json"
        self.seed_path = self.data_dir / "seed-items.json"
        self.index_path = self.data_dir / "index.json"
        self.blocks_dir = self.data_dir / "blocks"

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

    def test_preserves_previous_archive_when_all_sources_fail(self) -> None:
        previous_item = _make_valid_item(item_id="ayer-1", headline="Pieza guardada de ayer")
        fp.save_archive_blocks(
            [previous_item],
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
        )
        original_index = self.index_path.read_text(encoding="utf-8")
        original_feed = self.feed_path.read_text(encoding="utf-8")

        def always_fail(url: str, timeout: int) -> bytes:
            raise urllib.error.URLError("Sin conexión de red")

        result = fp.run_pipeline(
            sources_path=self.sources_path,
            feed_path=self.feed_path,
            seed_path=None,
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            fetch_fn=always_fail,
            summarize_fn=fp.mock_summarize_for_dry_run,
            image_resolver_fn=lambda *a, **kw: None,
            request_delay=0.0,
        )

        self.assertEqual(result["failed_sources"], 3)
        self.assertEqual(result["new_items_count"], 0)
        self.assertEqual(result["total_items_count"], 1)
        self.assertFalse(result["wrote_feed"])
        self.assertEqual(self.index_path.read_text(encoding="utf-8"), original_index)
        self.assertEqual(self.feed_path.read_text(encoding="utf-8"), original_feed)

    def test_preserves_previous_archive_when_gemini_fails(self) -> None:
        previous_item = _make_valid_item(item_id="ayer-2", headline="Pieza previa intacta")
        fp.save_archive_blocks(
            [previous_item],
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
        )

        result = fp.run_pipeline(
            sources_path=self.sources_path,
            feed_path=self.feed_path,
            seed_path=None,
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            fetch_fn=lambda url, timeout: SAMPLE_ATOM_XML,
            summarize_fn=lambda entry: None,
            image_resolver_fn=lambda *a, **kw: None,
            request_delay=0.0,
        )

        self.assertEqual(result["new_items_count"], 0)
        self.assertFalse(result["wrote_feed"])
        saved_index = json.loads(self.index_path.read_text(encoding="utf-8"))
        self.assertEqual(saved_index["total_items"], 1)

    def test_one_broken_source_does_not_block_healthy_sources_and_writes_blocks(self) -> None:
        existing_from_yesterday = _make_valid_item(
            item_id="gemini-ayer",
            url="https://blog.google/technology/ai/gemini-3-8-flash?id=42",
            headline="Gemini 3.8 Flash lanza mejoras de velocidad & razonamiento",
            published_at="2026-12-18",
        )
        fp.save_archive_blocks(
            [existing_from_yesterday],
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
        )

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
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            fetch_fn=mixed_fetch,
            summarize_fn=fp.mock_summarize_for_dry_run,
            image_resolver_fn=lambda *a, **kw: None,
            request_delay=0.0,
        )

        self.assertEqual(result["failed_sources"], 1)
        self.assertEqual(result["new_items_count"], 2)
        self.assertEqual(result["total_items_count"], 3)
        self.assertEqual(result["blocks_count"], 1)
        self.assertTrue(result["wrote_feed"])

        block1 = json.loads((self.blocks_dir / "block-0001.json").read_text(encoding="utf-8"))
        self.assertEqual(block1["count"], 3)
        self.assertEqual(block1["items"][0]["published_at"], "2026-12-19")
        for item in block1["items"]:
            ok, errors = fp.validate_news_item(item)
            self.assertTrue(ok, msg=f"Item inválido en bloque: {errors}")

    def test_enrich_existing_images_updates_missing_and_regenerates_blocks_without_gemini(self) -> None:
        existing_img = {
            "url": "https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Keep.jpg/960px-Keep.jpg",
            "thumb_url": "https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Keep.jpg/360px-Keep.jpg",
            "alt": "Imagen ya existente",
            "credit": "Autor · CC0 (Wikimedia Commons)",
            "license": "CC0",
            "source_page": "https://commons.wikimedia.org/wiki/File:Keep.jpg",
            "interaction_type": "parallax",
            "hotspots": [],
            "compare": None,
        }
        seed_items = [
            _make_valid_item(
                item_id=f"seed-{i:02d}",
                url=f"https://example.org/seed/{i:02d}",
                headline=f"Noticia inicial verificada {i:02d}",
                published_at=f"2026-12-{(i % 18) + 1:02d}",
                image=existing_img if i == 0 else None,
            )
            for i in range(12)
        ]
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.seed_path.write_text(json.dumps(seed_items, ensure_ascii=False), encoding="utf-8")

        def mock_resolver(query, category, **kwargs):
            idx = len(kwargs.get("used_urls") or set()) + 1
            url = f"https://upload.wikimedia.org/wikipedia/commons/thumb/a/a{idx}/Photo_{idx}.jpg/960px-Photo_{idx}.jpg"
            kwargs["used_urls"].add(url)
            return {
                "url": url,
                "thumb_url": url.replace("/960px-", "/360px-"),
                "alt": kwargs.get("alt") or "Foto",
                "credit": "Autor Demo · CC BY 4.0 (Wikimedia Commons)",
                "license": "CC BY 4.0",
                "source_page": f"https://commons.wikimedia.org/wiki/File:Photo_{idx}.jpg",
                "interaction_type": kwargs.get("interaction_type", "parallax"),
                "hotspots": kwargs.get("hotspots") or [],
                "compare": kwargs.get("compare"),
            }

        summary = fp.enrich_existing_images(
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            seed_path=self.seed_path,
            page_size=10,
            wikimedia_delay=0.0,
            image_resolver_fn=mock_resolver,
        )

        self.assertTrue(summary["wrote_archive"])
        self.assertEqual(summary["total_items"], 12)
        self.assertEqual(summary["already_had_image"], 1)
        self.assertEqual(summary["enriched_count"], 11)
        self.assertEqual(summary["blocks_count"], 2)

        idx_json = json.loads(self.index_path.read_text(encoding="utf-8"))
        self.assertEqual(idx_json["total_items"], 12)
        self.assertEqual(len(idx_json["blocks"]), 2)
        self.assertEqual(idx_json["blocks"][0]["count"], 10)
        self.assertEqual(idx_json["blocks"][1]["count"], 2)

    def test_supabase_upsert_includes_image_and_on_conflict_canonical_url(self) -> None:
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
        self.assertIn("image", captured["body"][0])
        self.assertEqual(captured["body"][0]["canonical_url"], item["canonical_url"])

    def test_dry_run_mode_runs_offline_without_keys_or_writes(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            result = fp.run_pipeline(
                sources_path=self.sources_path,
                feed_path=self.feed_path,
                seed_path=None,
                index_path=self.index_path,
                blocks_dir=self.blocks_dir,
                dry_run=True,
            )
        self.assertTrue(result["dry_run"])
        self.assertGreaterEqual(result["new_items_count"], 1)
        self.assertFalse(result["wrote_feed"])
        self.assertFalse(self.feed_path.exists())
        self.assertFalse(self.index_path.exists())


if __name__ == "__main__":
    unittest.main()
