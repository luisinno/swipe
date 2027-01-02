#!/usr/bin/env python3
"""Pruebas unitarias para Swipe v3 (`pipeline/fetch_and_summarize.py`, `d1/schema.sql`, `wrangler.jsonc`).

Ejecutar con:
    python -m unittest pipeline/test_pipeline.py
"""

from __future__ import annotations

import io
import json
import logging
import os
import re
import sqlite3
import sys
import tempfile
import unittest
import urllib.error
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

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
      <pubDate>Sat, 19 Dec 2026 09:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Guia practica de prompts estructurados</title>
      <link>https://blog.google/technology/ai/prompts-estructurados/</link>
      <content:encoded><![CDATA[<p>Buenas practicas para obtener JSON fiable.</p>]]></content:encoded>
      <dc:date>2026-12-18T14:30:00Z</dc:date>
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
    <published>2026-12-20T05:00:00Z</published>
  </entry>
</feed>
"""


def _make_valid_item(
    *,
    item_id: str = "item-previo-1",
    url: str = "https://blog.google/technology/ai/noticia-ayer",
    headline: str = "Noticia previa verificada de ayer",
    category: str = "ia",
    kind: str = "news",
    published_at: str = "2026-12-19",
) -> dict:
    cat = fp.normalize_category(category)
    beats = [
        "Primera frase clara y verificada de ejemplo.",
        "Segunda frase explicando cómo funciona el avance.",
        "Tercera frase detallando por qué resulta útil cada día.",
    ]
    takeaway = "Quédate con esto: mantén siempre un histórico fiable como respaldo."
    image_url = f"/api/image/{item_id}"
    return {
        "id": item_id,
        "canonical_url": fp.normalize_url(url),
        "title_hash": fp.compute_title_hash(headline),
        "kind": kind,
        "category": cat,
        "category_label": fp.CATEGORY_LABELS[cat],
        "headline": headline,
        "summary_beats": beats,
        "takeaway": takeaway,
        "voice_script": fp.build_voice_script(headline, beats, takeaway),
        "source_name": "Google AI Blog",
        "source_url": fp.normalize_url(url),
        "published_at": published_at,
        "tags": [cat, "swipe"],
        "image_url": image_url,
        "image_prompt": fp.build_default_image_prompt(headline, cat),
        "image_alt": f"Ilustración sobre {headline}",
        "image_status": "pending",
        "interaction_type": "parallax",
        "hotspots": [],
        "compare": None,
        "reveal": {
            "type": "fact",
            "prompt": "¿Cuál es la clave práctica?",
            "options": [],
            "correct_index": 0,
            "answer": "La consistencia diaria supera los esfuerzos puntuales.",
        },
        "image": {
            "url": image_url,
            "thumb_url": image_url,
            "alt": f"Ilustración sobre {headline}",
            "credit": fp.AI_IMAGE_CREDIT,
            "status": "pending",
            "interaction_type": "parallax",
            "hotspots": [],
            "compare": None,
        },
        "created_at": f"{published_at}T06:25:00Z",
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


class TestCategoriesNormalizationAndAiImageModel(unittest.TestCase):
    def test_supports_all_17_categories_and_3_legacy_aliases(self) -> None:
        self.assertEqual(len(fp.CATEGORY_LABELS), 17)
        expected_17 = {
            "ia", "ciencia", "historia", "geografia", "economia", "psicologia",
            "salud", "deporte", "cine", "musica", "idiomas", "matematicas",
            "filosofia", "productividad", "estudios", "curiosidades", "politica",
        }
        self.assertEqual(set(fp.CATEGORY_LABELS.keys()), expected_17)
        self.assertEqual(fp.CATEGORY_LABELS["politica"], "Política")
        self.assertEqual(
            fp.POLITICS_TYPE_LABELS,
            {
                "espana": "España",
                "internacional": "Internacional",
                "economia_politica": "Economía política",
                "elecciones": "Elecciones",
                "instituciones": "Instituciones",
                "fact_check": "Fact-check",
            },
        )
        self.assertEqual(fp.normalize_category("politica"), "politica")
        self.assertEqual(fp.normalize_category("tecnologia"), "ia")
        self.assertEqual(fp.normalize_category("habitos"), "salud")
        self.assertEqual(fp.normalize_category("desarrollo"), "psicologia")
        self.assertEqual(fp.normalize_category("desconocida"), "ia")

    def test_politics_sources_cover_all_6_types_and_balanced_spectra_with_ground_news(self) -> None:
        cfg = json.loads((REPO_ROOT / "config" / "sources.json").read_text(encoding="utf-8"))
        self.assertEqual(len(cfg["categories"]), 17)
        self.assertIn({"id": "politica", "label": "Política"}, cfg["categories"])

        pol_sources = [s for s in cfg["sources"] if s.get("category") == "politica"]
        self.assertGreaterEqual(len(pol_sources), 12)
        covered_types = {s.get("politics_type") for s in pol_sources}
        self.assertEqual(covered_types, set(fp.POLITICS_TYPE_LABELS.keys()))
        covered_biases = {s.get("bias") for s in pol_sources}
        self.assertEqual(covered_biases, {"izquierda", "centro", "derecha", "fact_check", "agregador"})
        ground_news = [s for s in pol_sources if s.get("id") == "ground-news"]
        self.assertEqual(len(ground_news), 1)
        self.assertEqual(ground_news[0].get("site_url"), "https://ground.news/")

    def test_politics_metadata_contract_and_neutral_prompt(self) -> None:
        entry = {
            "raw_title": "El Congreso debate la reforma fiscal",
            "title_hash": fp.compute_title_hash("El Congreso debate la reforma fiscal"),
            "source_url": "https://www.eldiario.es/politica/reforma-fiscal",
            "canonical_url": "https://www.eldiario.es/politica/reforma-fiscal",
            "excerpt": "Grupos parlamentarios presentan enmiendas contrapuestas.",
            "published_at": "2026-12-28",
            "source_name": "elDiario.es — Política",
            "category": "politica",
            "category_label": "Política",
            "language": "es",
            "bias": "izquierda",
            "politics_type": "economia_politica",
        }
        prompt = fp.build_gemini_prompt(entry)
        self.assertIn("https://ground.news/", prompt)
        self.assertIn("centro-izquierda", prompt)
        self.assertIn("centro-derecha", prompt)
        self.assertIn("fact_check", prompt)

        item = fp.mock_summarize_for_dry_run(entry)
        self.assertIsNotNone(item)
        assert item is not None
        self.assertEqual(item["category"], "politica")
        self.assertEqual(item["politics_type"], "economia_politica")
        self.assertIsInstance(item["politics"], dict)
        pol = item["politics"]
        self.assertEqual(pol["type"], "economia_politica")
        self.assertEqual(pol["type_label"], "Economía política")
        self.assertEqual(pol["ground_news_url"], "https://ground.news/")
        self.assertEqual(sum(pol["bias_distribution"].values()), 100)
        sides = {p["side"] for p in pol["perspectives"]}
        self.assertTrue({"izquierda", "derecha"}.issubset(sides))
        self.assertIn(pol["fact_check"]["status"], fp.VALID_FACT_CHECK_STATUSES)
        self.assertTrue(any(s["bias"] == "agregador" for s in pol["sources"]))
        ok, errs = fp.validate_news_item(item)
        self.assertTrue(ok, msg=f"Errores inesperados en pieza Política: {errs}")

    def test_normalize_url_strips_utm_tracking_fragment_and_trailing_slash(self) -> None:
        raw = (
            "HTTPS://Blog.Google:443/technology/ai/gemini-flash//"
            "?utm_source=newsletter&b=2&utm_campaign=daily&fbclid=abc&a=1#comments"
        )
        expected = "https://blog.google/technology/ai/gemini-flash?a=1&b=2"
        self.assertEqual(fp.normalize_url(raw), expected)
        self.assertEqual(fp.normalize_url("javascript:alert(1)"), "")

    def test_title_hash_and_similarity(self) -> None:
        self.assertEqual(
            fp.compute_title_hash("¡Guía Rápida de Hábitos con IA!"),
            fp.compute_title_hash("guia rapida de habitos con ia"),
        )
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

    def test_ai_image_descriptor_uses_api_or_pregenerated_file(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            gen_dir = Path(td)
            url, status, img = fp.resolve_ai_image_descriptor(
                "pieza-ia-1",
                image_prompt="dark studio neural crystal",
                image_alt="Cristal neuronal",
                interaction_type="parallax",
                hotspots=[],
                compare=None,
                generated_dir=gen_dir,
            )
            self.assertEqual(url, "/api/image/pieza-ia-1")
            self.assertEqual(status, "pending")
            self.assertEqual(img["credit"], "Ilustración generada por IA · Swipe")

            # Si existe pre-generada en disco -> ready y ruta /assets/generated/<id>.jpg
            (gen_dir / "pieza-ia-1.jpg").write_bytes(b"\xff\xd8\xff\xe0demo")
            url2, status2, img2 = fp.resolve_ai_image_descriptor(
                "pieza-ia-1",
                image_prompt="dark studio neural crystal",
                image_alt="Cristal neuronal",
                interaction_type="parallax",
                hotspots=[],
                compare=None,
                generated_dir=gen_dir,
            )
            self.assertEqual(url2, "/assets/generated/pieza-ia-1.jpg")
            self.assertEqual(status2, "ready")
            self.assertEqual(img2["status"], "ready")


class TestFeedParsing(unittest.TestCase):
    def test_parse_rss_and_atom_and_malformed_xml(self) -> None:
        rss_entries = fp.parse_feed_xml(
            SAMPLE_RSS_XML,
            {"id": "google-ai", "name": "Google AI Blog", "category": "tecnologia", "language": "en"},
        )
        self.assertEqual(len(rss_entries), 2)
        self.assertEqual(rss_entries[0]["category"], "ia")  # alias tecnologia -> ia
        self.assertEqual(rss_entries[0]["canonical_url"], "https://blog.google/technology/ai/gemini-3-8-flash?id=42")

        atom_entries = fp.parse_feed_xml(
            SAMPLE_ATOM_XML,
            {"id": "sd-health", "name": "ScienceDaily", "category": "salud", "language": "en"},
        )
        self.assertEqual(len(atom_entries), 1)
        self.assertEqual(atom_entries[0]["published_at"], "2026-12-20")
        self.assertEqual(atom_entries[0]["category_label"], "Salud y hábitos")

        self.assertEqual(fp.parse_feed_xml(b"<rss><broken>", {"name": "Broken", "category": "ia"}), [])

    def test_politics_rss_403_and_invalid_xml_sources_are_skipped_without_crashing(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            sources_path = root / "sources.json"
            sources_path.write_text(
                json.dumps(
                    {
                        "sources": [
                            {
                                "id": "ground-news",
                                "name": "Ground News",
                                "category": "politica",
                                "bias": "agregador",
                                "politics_type": "internacional",
                                "rss_url": "https://ground.news/rss",
                                "priority": 90,
                            },
                            {
                                "id": "broken-xml-pol",
                                "name": "Broken Pol XML",
                                "category": "politica",
                                "bias": "derecha",
                                "politics_type": "espana",
                                "rss_url": "https://example.org/broken.xml",
                                "priority": 85,
                            },
                            {
                                "id": "bbc-news-politics",
                                "name": "BBC News — Politics",
                                "category": "politica",
                                "bias": "centro",
                                "politics_type": "internacional",
                                "rss_url": "https://feeds.bbci.co.uk/news/politics/rss.xml",
                                "priority": 80,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )

            valid_pol_rss = b"""<?xml version="1.0" encoding="UTF-8"?>
            <rss version="2.0"><channel><title>BBC Politics</title>
              <item>
                <title>Parlamento europeo aprueba nuevas reglas de transparencia institucional</title>
                <link>https://www.bbc.com/news/politics/eu-transparency-2026</link>
                <description>Acuerdo entre grupos parlamentarios sobre controles y registro.</description>
                <pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate>
              </item>
            </channel></rss>"""

            def fake_fetch(url: str, timeout: int) -> bytes:
                if "ground.news" in url:
                    raise urllib.error.HTTPError(url, 403, "Forbidden", hdrs=None, fp=io.BytesIO(b"blocked"))
                if "broken.xml" in url:
                    return b"<html><body>404 Not Found</body></html>"
                return valid_pol_rss

            res = fp.run_pipeline(
                sources_path=sources_path,
                feed_path=root / "data" / "feed.json",
                seed_paths=(),
                index_path=root / "data" / "index.json",
                blocks_dir=root / "data" / "blocks",
                status_path=root / "data" / "status.json",
                reference_now=datetime(2026, 12, 29, 8, 0, tzinfo=timezone.utc),
                fetch_fn=fake_fetch,
                summarize_fn=fp.mock_summarize_for_dry_run,
                request_delay=0.0,
            )
            self.assertEqual(res["failed_sources"], 1)
            self.assertEqual(res["new_items_count"], 1)
            self.assertEqual(res["new_items"][0]["category"], "politica")
            self.assertEqual(res["new_items"][0]["politics_type"], "internacional")


class TestPermanentBlockArchiveAndDedup(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmpdir.name) / "data"
        self.index_path = self.data_dir / "index.json"
        self.blocks_dir = self.data_dir / "blocks"
        self.feed_path = self.data_dir / "feed.json"

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_permanent_blocks_keep_72_items_without_60_cap_and_deduplicate_old_blocks(self) -> None:
        items = [
            _make_valid_item(
                item_id=f"hist-{i:03d}",
                url=f"https://example.org/news/article-{i:03d}",
                headline=f"Noticia historica numero {i:03d} sobre ciencia",
                category="ciencia" if i % 2 == 0 else "historia",
                kind="evergreen" if i % 3 == 0 else "news",
                published_at=f"2026-{(i // 25) + 10:02d}-{(i % 25) + 1:02d}",
            )
            for i in range(72)
        ]

        idx = fp.save_archive_blocks(
            items,
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            page_size=10,
            feed_mirror_limit=30,
        )
        self.assertEqual(idx["total_items"], 72)
        self.assertEqual(len(idx["blocks"]), 8)
        self.assertEqual(idx["blocks"][-1]["count"], 2)

        reloaded = fp.load_all_existing_items(
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            feed_path=self.feed_path,
            seed_paths=(),
        )
        self.assertEqual(len(reloaded), 72)
        dedup = fp.DeduplicationIndex(reloaded)
        self.assertTrue(dedup.is_duplicate("https://example.org/news/article-000?utm_source=x", "Otro titular"))


class TestGeminiFallbackFastFailAndDiagnostics(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.data_dir = self.root / "data"
        self.sources_path = self.root / "sources.json"
        self.feed_path = self.data_dir / "feed.json"
        self.index_path = self.data_dir / "index.json"
        self.blocks_dir = self.data_dir / "blocks"
        self.status_path = self.data_dir / "status.json"
        self.summary_path = self.root / "step_summary.md"

        self.sources_path.write_text(
            json.dumps(
                {
                    "sources": [
                        {
                            "id": "google-ai",
                            "name": "Google AI Blog",
                            "category": "ia",
                            "rss_url": "https://blog.google/rss.xml",
                            "priority": 100,
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_gemini_fallback_recovers_from_404_and_429_and_parses_v3_fields(self) -> None:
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
                    req.full_url, 404, "Not Found", hdrs=None,
                    fp=io.BytesIO(b'{"error":{"message":"Model not found"}}'),
                )
            if "gemini-3.6-flash" in req.full_url:
                raise urllib.error.HTTPError(
                    req.full_url, 429, "Too Many Requests", hdrs=None,
                    fp=io.BytesIO(b'{"error":{"message":"Quota exceeded"}}'),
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
                                            ],
                                            "takeaway": "Un paseo breve tras comer mejora tu energía diaria.",
                                            "voice_script": "Caminar 20 minutos tras comer estabiliza la glucosa y mejora tu energía.",
                                            "tags": ["Salud", "Glucosa", "Habitos"],
                                            "image_prompt": "Editorial visual of sunlit forest walking path, dark atmospheric studio lighting, no text",
                                            "image_alt": "Sendero iluminado al atardecer representando un paseo saludable",
                                            "interaction_type": "compare",
                                            "hotspots": [],
                                            "compare": {
                                                "before_label": "Sentado",
                                                "after_label": "Paseo 20 min",
                                                "before_note": "Pico rápido de glucosa.",
                                                "after_note": "Curva más estable.",
                                            },
                                            "reveal": {
                                                "type": "quiz",
                                                "prompt": "¿Cuántos minutos bastan tras comer?",
                                                "options": ["20 minutos", "90 minutos"],
                                                "correct_index": 0,
                                                "answer": "Un paseo suave de 15 a 20 minutos ya suaviza el pico glucémico.",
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

        with self.assertLogs("swipe.pipeline", level=logging.INFO) as logs:
            item = fp.summarize_with_gemini(
                entry, api_key=secret_key, model="gemini-3.8-flash", urlopen_fn=fake_urlopen, retry_delay=0.0
            )

        self.assertIsNotNone(item)
        assert item is not None
        self.assertEqual(len(attempted_urls), 3)
        self.assertNotIn(secret_key, "\n".join(logs.output))
        self.assertTrue(item["image_url"].startswith("/api/image/"))
        self.assertEqual(item["image"]["credit"], fp.AI_IMAGE_CREDIT)
        self.assertEqual(item["reveal"]["type"], "quiz")
        self.assertTrue(fp.validate_news_item(item)[0])

    def test_fast_fail_stops_after_2_consecutive_fatal_gemini_errors_and_writes_status_and_summary(self) -> None:
        # 5 noticias con titulares claramente distintos; Gemini falla -> debe cortar tras 2 intentos
        distinct_titles = [
            "Nuevo telescopio espacial detecta atmosferas templadas en exoplanetas",
            "Estudio clinico vincula el sueno regular con menor fatiga cognitiva",
            "La reforma electrica europea impulsa baterias de almacenamiento urbano",
            "Descubren pergaminos intactos en bibliotecas antiguas del Mediterraneo",
            "Entrenamiento por intervalos cortos mejora resistencia cardiovascular",
        ]
        rss_5 = b"<rss version='2.0'><channel>" + b"".join(
            f"<item><title>{title}</title>"
            f"<link>https://blog.google/post-{i}</link>"
            f"<description>Detalle verificado {i} con informe oficial de 2026</description>"
            f"<pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate></item>".encode()
            for i, title in enumerate(distinct_titles)
        ) + b"</channel></rss>"

        prev = _make_valid_item(item_id="prev-1", headline="Pieza anterior intacta")
        fp.save_archive_blocks(
            [prev], index_path=self.index_path, blocks_dir=self.blocks_dir, feed_path=self.feed_path
        )

        calls = {"count": 0}

        def failing_quota(_entry):
            calls["count"] += 1
            raise fp.GeminiFatalError("HTTP 429 quota agotada")

        with mock.patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(self.summary_path)}):
            result = fp.run_pipeline(
                sources_path=self.sources_path,
                feed_path=self.feed_path,
                seed_paths=(),
                index_path=self.index_path,
                blocks_dir=self.blocks_dir,
                status_path=self.status_path,
                max_per_source=5,
                reference_now=datetime(2026, 12, 29, 8, 0, tzinfo=timezone.utc),
                fetch_fn=lambda url, timeout: rss_5,
                summarize_fn=failing_quota,
                request_delay=0.0,
            )

        self.assertEqual(calls["count"], 2)  # Corte rápido exacto tras 2 fallos fatales
        self.assertTrue(result["fast_aborted"])
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["total_items_count"], 1)  # Archivo previo intacto
        self.assertTrue(self.status_path.exists())
        status_json = json.loads(self.status_path.read_text(encoding="utf-8"))
        self.assertEqual(status_json["status"], "error")
        self.assertIn("429", status_json["error_summary"])
        self.assertIn("Swipe — Resumen del Pipeline Diario", self.summary_path.read_text(encoding="utf-8"))

    def test_dry_run_mode_runs_offline_without_keys_or_writes(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            result = fp.run_pipeline(
                sources_path=self.sources_path,
                feed_path=self.feed_path,
                seed_paths=(),
                index_path=self.index_path,
                blocks_dir=self.blocks_dir,
                status_path=self.status_path,
                dry_run=True,
            )
        self.assertTrue(result["dry_run"])
        self.assertGreaterEqual(result["new_items_count"], 1)
        self.assertFalse(self.feed_path.exists())
        self.assertFalse(self.status_path.exists())

    def test_preserves_archive_on_total_source_failure_and_logs_status(self) -> None:
        prev = _make_valid_item(item_id="safe-1", headline="Pieza previa segura")
        fp.save_archive_blocks(
            [prev], index_path=self.index_path, blocks_dir=self.blocks_dir, feed_path=self.feed_path
        )
        orig_index = self.index_path.read_text(encoding="utf-8")

        def broken_fetch(url: str, timeout: int) -> bytes:
            raise urllib.error.URLError("Sin red")

        result = fp.run_pipeline(
            sources_path=self.sources_path,
            feed_path=self.feed_path,
            seed_paths=(),
            index_path=self.index_path,
            blocks_dir=self.blocks_dir,
            status_path=self.status_path,
            fetch_fn=broken_fetch,
            summarize_fn=fp.mock_summarize_for_dry_run,
            request_delay=0.0,
        )
        self.assertEqual(result["failed_sources"], 1)
        self.assertEqual(result["status"], "error")
        self.assertFalse(result["wrote_feed"])
        self.assertEqual(self.index_path.read_text(encoding="utf-8"), orig_index)
        self.assertTrue(self.status_path.exists())

    def test_supabase_upsert_includes_v3_columns_and_no_wikimedia_remains(self) -> None:
        item = _make_valid_item()
        captured: dict = {}

        def fake_urlopen(req, timeout=15):
            captured["url"] = req.full_url
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _FakeHTTPResponse(b"", status=201)

        ok = fp.upsert_to_supabase(
            [item],
            supabase_url="https://demo.supabase.co",
            service_role_key="srv-test",
            urlopen_fn=fake_urlopen,
        )
        self.assertTrue(ok)
        self.assertIn("on_conflict=canonical_url", captured["url"])
        row = captured["body"][0]
        for col in ("kind", "voice_script", "image_prompt", "reveal", "image"):
            self.assertIn(col, row)

        pipeline_src = (REPO_ROOT / "pipeline" / "fetch_and_summarize.py").read_text(encoding="utf-8").lower()
        self.assertNotIn("wikimedia", pipeline_src)


class TestCloudflareInfrastructureFiles(unittest.TestCase):
    def test_d1_schema_executes_cleanly_in_sqlite(self) -> None:
        sql = (REPO_ROOT / "d1" / "schema.sql").read_text(encoding="utf-8")
        conn = sqlite3.connect(":memory:")
        try:
            conn.executescript(sql)
            tables = {
                row[0]
                for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            for expected in (
                "articles",
                "article_images",
                "story_audio",
                "pipeline_runs",
                "user_profiles",
                "user_preferences",
                "user_interactions",
            ):
                self.assertIn(expected, tables)
            cols = {
                row[1]
                for row in conn.execute("PRAGMA table_info(articles)").fetchall()
            }
            self.assertIn("story_data", cols)
            self.assertIn("explainer_data", cols)
            self.assertIn("study_data", cols)
            audio_cols = {
                row[1]
                for row in conn.execute("PRAGMA table_info(story_audio)").fetchall()
            }
            for col in ("cache_key", "article_id", "shot_id", "speaker", "content_type", "data", "created_at"):
                self.assertIn(col, audio_cols)
        finally:
            conn.close()

    def test_wrangler_jsonc_is_valid_and_has_no_fake_database_id(self) -> None:
        raw = (REPO_ROOT / "wrangler.jsonc").read_text(encoding="utf-8")
        # Eliminar comentarios // de línea preservando strings
        stripped = "\n".join(
            re.sub(r'^\s*//.*$', "", line) for line in raw.splitlines()
        )
        cfg = json.loads(stripped)
        self.assertEqual(cfg["name"], "swipe")
        self.assertEqual(cfg["main"], "./worker/index.js")
        self.assertEqual(cfg["assets"]["binding"], "ASSETS")
        self.assertEqual(cfg["ai"]["binding"], "AI")
        self.assertEqual(cfg["triggers"]["crons"], ["25 5 * * *", "25 6 * * *", "25 17 * * *"])
        if "d1_databases" in cfg:
            self.assertGreaterEqual(len(cfg["d1_databases"]), 1)
            db = cfg["d1_databases"][0]
            self.assertEqual(db["binding"], "DB")
            self.assertRegex(
                db["database_id"],
                r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
            )
            self.assertNotEqual(db["database_id"], "00000000-0000-0000-0000-000000000000")

    def test_worker_index_js_contains_required_routes_models_and_zero_npm_deps(self) -> None:
        src = (REPO_ROOT / "worker" / "index.js").read_text(encoding="utf-8")
        for needle in (
            "/api/feed",
            "/api/image/",
            "/api/audio/",
            "/api/status",
            "/api/cron/run",
            "/api/stories/backfill",
            "/api/explainer/backfill",
            "/api/audio/sync-backfill",
            "/api/analytics/visit",
            "handleExplainerBackfill",
            "generateDualModeForArticle",
            "voice_provider",
            "GEMINI_TTS_MODEL",
            "gemini-2.5-flash-preview-tts",
            "video_diagrams_ready",
            "text_flashcards_ready",
            "handleStoriesBackfill",
            "@cf/black-forest-labs/flux-1-schnell",
            "@cf/meta/llama-3.1-8b-instruct-fast",
            "@cf/deepgram/aura-2-es",
            "gemini-3.8-flash-lite-tts",
            "celeste",
            "nestor",
            "generateActedStoryForArticle",
            "validateActedStoryV2Worker",
            "synthesizeShotAudio",
            "precacheInitialStoryAudio",
            "LEGACY_STORY_BACKFILL_PER_RUN = 10",
            "stories_ready",
            "stories_pending",
            "story_audio",
            "steps: 4",
            "Europe/Madrid",
            "export default",
            "async fetch(",
            "async scheduled(",
            "ALTER TABLE articles ADD COLUMN story_data TEXT",
            "ALTER TABLE articles ADD COLUMN politics_data TEXT",
            "ALTER TABLE articles ADD COLUMN is_breakthrough INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE articles ADD COLUMN importance_score INTEGER NOT NULL DEFAULT 50",
            "ALTER TABLE articles ADD COLUMN importance_tier TEXT NOT NULL DEFAULT 'normal'",
            "ALTER TABLE articles ADD COLUMN importance_reason TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE articles ADD COLUMN content_type TEXT NOT NULL DEFAULT 'noticia'",
            "ALTER TABLE articles ADD COLUMN politics_type_fast TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE articles ADD COLUMN has_explainer INTEGER NOT NULL DEFAULT 1",
            "schema:v14.5",
            "idx_articles_feed_fast ON articles (has_explainer, kind, published_at DESC, importance_score DESC)",
            "WHERE has_explainer = 1",
            "computeEditorialImportance",
            "hidden_major_stories",
            "hidden_major_count",
            "include_major_catchup",
            "curiosities_only",
            "include_curiosities",
            "isDisallowedInCuriosities",
            "ALLOWED_REAL_PHOTO_CONTENT_TYPES",
            "image/webp",
            "article_level_variants",
            "audio_level_queue",
            "X-Swipe-Audio-Level",
            "handleGetArticleLevel",
            "story_data",
            "politics_data",
            "POLITICS_TYPE_LABELS",
            "CURATED_POLITICS_ARTICLES",
            "politics_types",
            "politica-espana-presupuestos-prorrogados",
            "politica-internacional-defensa-ue-otan",
            "politica-economia-aranceles-comercio-global",
            "politica-elecciones-ley-dhondt-circunscripciones",
            "politica-instituciones-independencia-judicial-ue",
            "politica-factcheck-desinformacion-ia-electoral",
            "https://ground.news/",
        ):
            self.assertIn(needle, src)

        # Cero dependencias npm (solo módulos locales ./) y sin num_steps obsoleto
        self.assertNotRegex(
            src,
            r'^\s*import\s+.*from\s+["\'](?!\./|\.\./)',
            msg="worker/index.js no debe tener imports npm",
        )
        self.assertNotIn("num_steps:", src)
        # Wikimedia Commons está permitido exclusivamente para fotos científicas reales vía handleRealPhotoProxy
        self.assertIn("handleRealPhotoProxy", src)

        # Verifica sintaxis con node de todos los módulos del Worker si está disponible
        import shutil
        import subprocess
        node_bin = shutil.which("node")
        if node_bin:
            for worker_mod in ("index.js", "chat.js", "comments.js", "community.js", "social.js"):
                mod_path = REPO_ROOT / "worker" / worker_mod
                if not mod_path.exists():
                    continue
                proc = subprocess.run(
                    [node_bin, "--check", str(mod_path)],
                    capture_output=True,
                    text=True,
                    timeout=15,
                )
                self.assertEqual(proc.returncode, 0, msg=f"Error de sintaxis JS en worker/{worker_mod}: {proc.stderr}")


class TestSwipe3DStorySchemaPhase1(unittest.TestCase):
    def _sample_valid_story_v2(self) -> dict:
        bar = {
            "kind": "bar",
            "id": "a",
            "label": "Serie A",
            "value": 75,
            "unit": "M$",
            "display_value": "75 M$",
            "detail": "Dato verificado de prueba.",
            "color": "#EF5A6F",
            "max_value": 100,
        }
        roles = ("hook", "banter", "demo", "demo", "banter", "demo", "closing")
        return {
            "version": 2,
            "format": "acted-3d",
            "scene": "oficina-tech",
            "total_duration": 38.5,
            "speakers": {
                "cora": {"name": "Cora", "voice": "diana", "color": "#EF5A6F"},
                "naro": {"name": "Naro", "voice": "alvaro", "color": "#F58529"},
            },
            "shots": [
                {
                    "id": f"s{i}",
                    "role": role,
                    "duration": 5.5,
                    "scene": "oficina-tech",
                    "speaker": "cora" if i % 2 == 0 else "naro",
                    "dialogue": "Frase natural y directa en español con datos reales verificados de prueba.",
                    "camera_shot": "medio" if i % 2 == 0 else "primer_plano",
                    "characters": {
                        "cora": {"pos": [-0.9, 0, 0.2], "facing": "prop", "expression": "alegria", "gesture": "senalar"},
                        "naro": {"pos": [0.9, 0, 0.2], "facing": "cora", "expression": "sorpresa", "gesture": "saludar"},
                    },
                    "prop": {"type": "grafica", "focus_id": "a", "data": [bar]},
                    "comic_fx": {"text": "¡BOOM!", "target": "naro", "color": "#EF5A6F"} if i == 1 else None,
                }
                for i, role in enumerate(roles, start=1)
            ],
        }

    def test_validate_story_v2_accepts_valid_and_rejects_bad_duration_shots_blue_or_empty_prop(self) -> None:
        valid = self._sample_valid_story_v2()
        ok, errs = fp.validate_story(valid)
        self.assertTrue(ok, msg=f"Errores inesperados: {errs}")

        # Duración fuera de 18..65 s
        bad_dur = json.loads(json.dumps(valid))
        bad_dur["total_duration"] = 12
        self.assertFalse(fp.validate_story(bad_dur)[0])

        # Menos de 5 planos
        too_few = json.loads(json.dumps(valid))
        too_few["shots"] = too_few["shots"][:3]
        self.assertFalse(fp.validate_story(too_few)[0])

        # Color azul/cian prohibido
        blue_fx = json.loads(json.dumps(valid))
        blue_fx["shots"][0]["comic_fx"]["color"] = "#00B4D8"
        ok_blue, errs_blue = fp.validate_story(blue_fx)
        self.assertFalse(ok_blue)
        self.assertTrue(any("azul" in e.lower() or "cálido" in e.lower() for e in errs_blue))

        # Prop sin datos reales
        empty_prop = json.loads(json.dumps(valid))
        empty_prop["shots"][1]["prop"]["data"] = []
        ok_prop, errs_prop = fp.validate_story(empty_prop)
        self.assertFalse(ok_prop)
        self.assertTrue(any("prop.data" in e for e in errs_prop))

    def test_phase1_three_acted_v2_stories_live_in_archive_and_preserve_all_articles(self) -> None:
        index_json = json.loads((REPO_ROOT / "data" / "index.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(index_json["total_items"], 66)

        expected = {
            "ciencia-erupciones-volcanicas-enfriamiento-holoceno": ("laboratorio", "globo"),
            "ia-gemini-helium-antigravity": ("oficina-tech", "red"),
            "dunesday-avengers-doomsday-dune-3-taquilla": ("ciudad", "grafica"),
        }
        found: dict[str, dict] = {}
        for blk_path in sorted((REPO_ROOT / "data" / "blocks").glob("block-*.json")):
            blk = json.loads(blk_path.read_text(encoding="utf-8"))
            for item in blk.get("items", []):
                if item.get("id") in expected:
                    found[item["id"]] = item

        self.assertEqual(set(found.keys()), set(expected.keys()))
        for item_id, (expected_scene, expected_prop) in expected.items():
            story = found[item_id].get("story")
            self.assertIsInstance(story, dict, msg=f"Falta story v2 en {item_id}")
            ok, errs = fp.validate_story(story)
            self.assertTrue(ok, msg=f"Story v2 inválida en {item_id}: {errs}")
            self.assertEqual(story["version"], 2)
            self.assertGreaterEqual(story.get("revision", 1), 3)
            self.assertEqual(story["format"], "acted-3d")
            self.assertEqual(story["scene"], expected_scene)
            self.assertEqual(story["speakers"]["cora"]["voice"], "celeste")
            self.assertEqual(story["speakers"]["naro"]["voice"], "nestor")
            self.assertEqual(len(story["shots"]), 10)
            for shot in story["shots"]:
                self.assertEqual(shot["prop"]["type"], expected_prop)
                self.assertLessEqual(shot["duration"], 4.0)
                self.assertTrue(shot.get("trigger_word"))
                self.assertTrue(shot.get("voice_style"))


class TestUtilityFilterAndDailyCap(unittest.TestCase):
    def test_daily_cap_is_20_no_curiosity_filler_and_breakthrough_slots_match_workflow(self) -> None:
        self.assertEqual(fp.DEFAULT_MAX_NEW_ITEMS, 20)
        self.assertEqual(fp.DEFAULT_MAX_CURIOSITIES_PER_CAT, 1)
        self.assertEqual(fp.DEFAULT_MAX_CURIOSITIES_DAILY, 17)
        self.assertGreaterEqual(fp.DEFAULT_BREAKTHROUGH_RESERVED_SLOTS, 4)
        self.assertEqual(
            fp.GEMINI_FALLBACK_MODELS,
            ("gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"),
        )
        self.assertNotIn("gemini-2.5-flash", fp.GEMINI_FALLBACK_MODELS)
        wf = (REPO_ROOT / ".github" / "workflows" / "daily-digest.yml").read_text(encoding="utf-8")
        self.assertIn("default: '20'", wf)
        self.assertIn("inputs.max_new || '20'", wf)

    def test_utility_filter_rejects_ads_clickbait_rumors_and_empty_titles(self) -> None:
        base = {
            "canonical_url": "https://example.org/news/1",
            "excerpt": "Informe oficial con datos de 2026 que analiza el impacto del 12% en el consumo.",
            "category": "ia",
        }
        self.assertEqual(fp.evaluate_entry_utility({**base, "raw_title": "Hola mundo"}), (False, "titular_sin_contenido"))
        self.assertEqual(
            fp.evaluate_entry_utility({**base, "raw_title": "Oferta flash patrocinada con descuento del 50%"}),
            (False, "publicidad_o_promo"),
        )
        self.assertEqual(
            fp.evaluate_entry_utility({**base, "raw_title": "No vas a creer este secreto revelado"}),
            (False, "clickbait"),
        )
        self.assertEqual(
            fp.evaluate_entry_utility({**base, "raw_title": "EXCLUSIVA ABSOLUTA SOBRE EL NUEVO MODELO DE IA"}),
            (False, "titular_gritado_clickbait"),
        )
        self.assertEqual(
            fp.evaluate_entry_utility({**base, "raw_title": "Rumor sin confirmar sobre un posible lanzamiento"}),
            (False, "rumor_sin_fuente"),
        )
        # Fact-check can legitimately address a rumor
        self.assertEqual(
            fp.evaluate_entry_utility({
                **base,
                "category": "politica",
                "politics_type": "fact_check",
                "raw_title": "Verificación del rumor viral sobre el decreto de 2026",
            }),
            (True, ""),
        )
        # Good substantive piece passes
        self.assertEqual(
            fp.evaluate_entry_utility({**base, "raw_title": "Estudio oficial analiza el ahorro energético del 12% en 2026"}),
            (True, ""),
        )

    def test_select_balanced_candidates_spreads_across_categories_and_politics_subtypes(self) -> None:
        cands = [
            {"raw_title": "IA news 1 con estudio 2026", "excerpt": "d" * 160, "category": "ia", "published_at": "2026-12-29"},
            {"raw_title": "IA news 2 con paper 2026", "excerpt": "d" * 160, "category": "ia", "published_at": "2026-12-29"},
            {"raw_title": "Política España presupuestos 2026", "excerpt": "d" * 160, "category": "politica", "politics_type": "espana", "published_at": "2026-12-29"},
            {"raw_title": "Política Fact-check verificación 2026", "excerpt": "d" * 160, "category": "politica", "politics_type": "fact_check", "published_at": "2026-12-29"},
            {"raw_title": "Ciencia estudio clima 2026", "excerpt": "d" * 160, "category": "ciencia", "published_at": "2026-12-29"},
        ]
        picked = fp.select_balanced_candidates(cands, 4)
        self.assertEqual(len(picked), 4)
        keys = [f"politica:{e.get('politics_type')}" if e["category"] == "politica" else e["category"] for e in picked]
        self.assertEqual(len(set(keys)), 4)


class TestDualCriteriaSpainDatesRepublicationsAndWorkerModes(unittest.TestCase):
    def test_spain_dates_winter_summer_and_midnight_boundary(self) -> None:
        # 2026-12-29 08:00 UTC -> 09:00 CET en España
        self.assertEqual(
            fp.get_spain_dates(datetime(2026, 12, 29, 8, 0, tzinfo=timezone.utc)),
            ("2026-12-29", "2026-12-28"),
        )
        # 2026-12-29 23:30 UTC -> 2026-12-30 00:30 CET en España -> ayer es 2026-12-29
        self.assertEqual(
            fp.get_spain_dates(datetime(2026, 12, 29, 23, 30, tzinfo=timezone.utc)),
            ("2026-12-30", "2026-12-29"),
        )
        # Verano CEST (+2): 2026-07-15 22:30 UTC -> 2026-07-16 00:30 CEST -> ayer es 2026-07-15
        self.assertEqual(
            fp.get_spain_dates(datetime(2026, 7, 15, 22, 30, tzinfo=timezone.utc)),
            ("2026-07-16", "2026-07-15"),
        )

    def test_detect_old_republication_catches_old_urls_phrases_and_years(self) -> None:
        ref = "2026-12-28"
        # URL con año anterior (2024)
        self.assertEqual(
            fp.detect_old_republication(
                {
                    "canonical_url": "https://example.org/2024/05/old-post",
                    "raw_title": "Novedades científicas verificadas",
                    "excerpt": "Informe detallado sobre física aplicada.",
                },
                reference_date=ref,
            ),
            (True, "republicacion_vieja"),
        )
        # Frases explícitas de republicación
        for phrase in (
            "Originally published in our winter edition.",
            "This article was republished with minor edits.",
            "Publicado originalmente en nuestra revista impresa.",
            "Artículo actualizado de 2024 para lectores nuevos.",
            "From the archive: revisiting early computing.",
            "Weekend re-run of our classic guide.",
        ):
            self.assertEqual(
                fp.detect_old_republication(
                    {
                        "canonical_url": "https://example.org/post-clean",
                        "raw_title": "Análisis técnico actualizado",
                        "excerpt": phrase,
                    },
                    reference_date=ref,
                ),
                (True, "republicacion_vieja"),
                msg=f"Debió detectar republicación en: {phrase}",
            )
        # Año viejo en titular (2023)
        self.assertEqual(
            fp.detect_old_republication(
                {
                    "canonical_url": "https://example.org/guia-ia",
                    "raw_title": "Guía definitiva de modelos 2023",
                    "excerpt": "Resumen técnico con datos comparativos.",
                },
                reference_date=ref,
            ),
            (True, "republicacion_vieja"),
        )
        # Noticia fresca de 2026 pasa sin falsos positivos (incluso citando Reglamento UE 2024/1689)
        self.assertEqual(
            fp.detect_old_republication(
                {
                    "canonical_url": "https://example.org/2026/12/ai-act-compliance",
                    "raw_title": "Europa actualiza las guías técnicas de IA en 2026",
                    "excerpt": "El Reglamento UE 2024/1689 entra en nueva fase de aplicación práctica.",
                },
                reference_date=ref,
            ),
            (False, ""),
        )

    def test_no_filler_curiosities_and_protected_breakthrough_slots_with_real_dates(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            sources_path = root / "sources.json"
            data_dir = root / "data"
            summary_path = root / "summary.md"

            sources_path.write_text(
                json.dumps(
                    {
                        "sources": [
                            {
                                "id": "ia-news-src",
                                "name": "IA News Daily",
                                "category": "ia",
                                "content_kind": "news",
                                "rss_url": "https://example.org/ia-news.xml",
                                "priority": 100,
                            },
                            {
                                "id": "pol-news-src",
                                "name": "Política Contrastada",
                                "category": "politica",
                                "bias": "centro",
                                "politics_type": "instituciones",
                                "content_kind": "news",
                                "rss_url": "https://example.org/pol-news.xml",
                                "priority": 95,
                            },
                            {
                                "id": "nature-journal",
                                "name": "Nature",
                                "category": "ciencia",
                                "breakthrough_source": True,
                                "content_kind": "news",
                                "rss_url": "https://www.nature.com/nature.rss",
                                "priority": 92,
                            },
                            {
                                "id": "hist-evergreen-src",
                                "name": "Smithsonian Magazine — History",
                                "category": "historia",
                                "source_tier": 1,
                                "content_kind": "evergreen",
                                "rss_url": "https://www.smithsonianmag.com/hist-cur.xml",
                                "priority": 90,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )

            feeds = {
                "https://example.org/ia-news.xml": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>IA News</title>
                  <item>
                    <title>Lanzamiento oficial del nuevo motor de inferencia abierta 2026</title>
                    <link>https://example.org/2026/12/motor-inferencia</link>
                    <description>Benchmark oficial muestra 40% menos latencia con datos verificados.</description>
                    <pubDate>Tue, 29 Dec 2026 10:00:00 GMT</pubDate>
                  </item>
                  <item>
                    <title>Noticia general vieja de hace cuatro dias que no debe entrar</title>
                    <link>https://example.org/2026/12/noticia-vieja</link>
                    <description>Informe tecnico publicado el 25 de diciembre con datos oficiales.</description>
                    <pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate>
                  </item>
                  <item>
                    <title>Guia actualizada con fecha nueva pero URL vieja</title>
                    <link>https://example.org/2023/08/guia-antigua</link>
                    <description>Originally published en nuestra web en 2023 con trucos basicos.</description>
                    <pubDate>Tue, 29 Dec 2026 11:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
                "https://example.org/pol-news.xml": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Politica</title>
                  <item>
                    <title>El Parlamento aprueba la nueva regla de transparencia presupuestaria</title>
                    <link>https://example.org/2026/12/regla-transparencia</link>
                    <description>Grupos de izquierda y derecha presentan lecturas distintas sobre el decreto.</description>
                    <pubDate>Tue, 29 Dec 2026 14:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
                "https://www.nature.com/nature.rss": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Nature</title>
                  <item>
                    <title>Researchers develop solid-state battery electrolyte with 35% higher conductivity</title>
                    <link>https://www.nature.com/articles/s41586-026-solid-state</link>
                    <description>Laboratory prototype study demonstrates faster lithium transport; tested only in coin cells so far.</description>
                    <pubDate>Tue, 29 Dec 2026 09:00:00 GMT</pubDate>
                  </item>
                  <item>
                    <title>New CRISPR enzyme discovery enables precise RNA editing in mouse study</title>
                    <link>https://www.nature.com/articles/s41586-026-crispr-rna</link>
                    <description>Study finds targeted editing with reduced off-target effects; tested in mice, not yet in humans.</description>
                    <pubDate>Thu, 24 Dec 2026 09:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
                "https://www.smithsonianmag.com/hist-cur.xml": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Smithsonian History</title>
                  <item>
                    <title>Por que los mapas medievales orientaban el este en la parte superior</title>
                    <link>https://www.smithsonianmag.com/history/mapas-medievales-oriente</link>
                    <description>Estudio historico detallado sobre cartografia clasica y sus simbolos.</description>
                    <pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
            }

            # Verifica también que el prompt para «nuevo de verdad» exige capas, comparación y límites
            bt_prompt = fp.build_gemini_prompt(
                {
                    "raw_title": "New CRISPR enzyme discovery in mice",
                    "excerpt": "Tested in mice, not yet in humans.",
                    "source_name": "Nature",
                    "category": "ciencia",
                    "category_label": "Ciencia",
                    "is_breakthrough": True,
                }
            )
            self.assertIn("NUEVO DE VERDAD", bt_prompt)
            self.assertIn("Mecanismo explicado por capas", bt_prompt)
            self.assertIn("Comparación con lo conocido", bt_prompt)
            self.assertIn("Límites claros", bt_prompt)

            with mock.patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(summary_path)}):
                res = fp.run_pipeline(
                    sources_path=sources_path,
                    feed_path=data_dir / "feed.json",
                    seed_paths=(),
                    index_path=data_dir / "index.json",
                    blocks_dir=data_dir / "blocks",
                    status_path=data_dir / "status.json",
                    max_new=20,
                    max_per_source=5,
                    reference_now=datetime(2026, 12, 30, 8, 0, tzinfo=timezone.utc),
                    fetch_fn=lambda url, timeout: feeds[url],
                    summarize_fn=fp.mock_summarize_for_dry_run,
                    request_delay=0.0,
                )

            self.assertEqual(res["spain_today"], "2026-12-30")
            self.assertEqual(res["spain_yesterday"], "2026-12-29")
            # 1 curiosidad verificada Tier 1 en cupo SEPARADO sin quitar nada de las 4 noticias/breakthroughs
            self.assertEqual(res["curiosities_added_count"], 1)
            self.assertEqual(res["curiosities_by_category"], {"historia": 1})
            cur_items = [it for it in res["new_items"] if it["kind"] == "evergreen"]
            news_items = [it for it in res["new_items"] if it["kind"] == "news"]
            self.assertEqual(len(cur_items), 1)
            self.assertEqual(cur_items[0]["content_type"], "curiosidad")
            self.assertFalse(cur_items[0]["is_breakthrough"])
            # 2 noticias de ayer (ia + politica) + 2 breakthroughs de Nature (1 de ayer 29 dic + 1 del 24 dic con su fecha real!)
            self.assertEqual(len(news_items), 4)
            self.assertTrue(all(it["content_type"] == "noticia" for it in news_items))
            self.assertEqual(res["news_added_count"], 4)
            self.assertEqual(res["breakthroughs_added_count"], 2)
            self.assertEqual(res["republications_rejected"], 1)
            self.assertEqual(res["wrong_date_skipped"], 1)

            bt_items = [it for it in res["new_items"] if it.get("is_breakthrough")]
            self.assertEqual(len(bt_items), 2)
            bt_dates = sorted(it["published_at"] for it in bt_items)
            # El descubrimiento del 24 dic conserva EXACTAMENTE su fecha real 2026-12-24 (NUNCA disfrazado de ayer)
            self.assertEqual(bt_dates, ["2026-12-24", "2026-12-29"])

            status_json = json.loads((data_dir / "status.json").read_text(encoding="utf-8"))
            self.assertEqual(status_json["breakthroughs_added_count"], 2)
            self.assertEqual(status_json["curiosities_added_count"], 1)
            summary_md = summary_path.read_text(encoding="utf-8")
            self.assertIn("2026-12-30", summary_md)
            self.assertIn("2026-12-29", summary_md)
            self.assertIn("Hueco «nuevo de verdad»", summary_md)

    def test_worker_closed_vision_ranges_and_three_real_explanation_levels(self) -> None:
        import shutil
        import subprocess

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node no disponible en PATH")

        script = r"""
import assert from 'node:assert/strict';
import worker, {
  CURATED_DAILY_COVERAGE_ARTICLES,
  CURATED_POLITICS_ARTICLES,
  buildAudioVersionForLevel,
  buildLevelVariantDeterministic,
  detectOldRepublication,
  getSpainDates,
  normalizeArticleRecord,
  normalizeContentMode,
  normalizeExplanationLevel,
  normalizeNewsRange,
  rankAndFilterArticles,
} from './worker/index.js';

// Hoy 30 dic 2026 en España -> ayer es 2026-12-29
const fixedNow = new Date('2026-12-30T08:30:00Z');
const { spainToday, spainYesterday } = getSpainDates(fixedNow);
assert.equal(spainToday, '2026-12-30');
assert.equal(spainYesterday, '2026-12-29');

// Normalización de modos, rangos, niveles y versiones de audio por nivel
assert.equal(normalizeContentMode(''), 'nuevas');
assert.equal(normalizeContentMode('curiosidades'), 'curiosidades');
assert.equal(normalizeContentMode('nuevas'), 'nuevas');
assert.equal(normalizeContentMode('todas'), 'todas');
assert.equal(normalizeNewsRange(''), 'diarias');
assert.equal(normalizeNewsRange('semanales'), 'semanales');
assert.equal(normalizeNewsRange('mensuales'), 'mensuales');
assert.equal(normalizeExplanationLevel('simple'), 'superficial');
assert.equal(normalizeExplanationLevel('superficial'), 'superficial');
assert.equal(normalizeExplanationLevel('normal'), 'normal');
assert.equal(normalizeExplanationLevel('técnico'), 'tecnico');
assert.equal(buildAudioVersionForLevel('v8-es', 'normal'), 'v8-es');
assert.equal(buildAudioVersionForLevel('v8-es', 'superficial'), 'v8-es:superficial');
assert.equal(buildAudioVersionForLevel('v8-es', 'tecnico'), 'v8-es:tecnico');

// Republication check in Worker
assert.equal(
  detectOldRepublication({ canonical_url: 'https://example.org/2024/03/old', raw_title: 'Post', excerpt: 'Body' }, '2026-12-29').rejected,
  true
);
assert.equal(
  detectOldRepublication({ canonical_url: 'https://example.org/2026/12/new', raw_title: 'Avance de 2026', excerpt: 'Reglamento UE 2024/1689 vigente' }, '2026-12-29').rejected,
  false
);

const pool = [
  ...CURATED_POLITICS_ARTICLES,
  ...CURATED_DAILY_COVERAGE_ARTICLES,
  {
    id: 'science-breakthrough-5d-ago',
    canonical_url: 'https://www.nature.com/articles/s41586-026-test-5d',
    kind: 'news',
    is_breakthrough: true,
    category: 'ciencia',
    headline: 'Nuevo catalizador solar probado en laboratorio duplica la eficiencia',
    summary_beats: ['Estudio en Nature describe catalizador en capas.', 'Probado solo en laboratorio, aún sin escala industrial.'],
    takeaway: 'Quédate con esto: avance prometedor en laboratorio con límites claros.',
    source_name: 'Nature',
    published_at: '2026-12-25',
    created_at: '2026-12-30T07:00:00Z',
  },
  {
    id: 'ia-monthly-18d-ago',
    canonical_url: 'https://example.org/ia/monthly-18d',
    kind: 'news',
    category: 'ia',
    headline: 'Noticia IA publicada hace 18 días',
    summary_beats: ['Uno.', 'Dos.', 'Tres.'],
    takeaway: 'Quédate con esto: mensual.',
    published_at: '2026-12-12',
    created_at: '2026-12-12T08:00:00Z',
  },
  {
    id: 'ia-old-archive-news',
    canonical_url: 'https://example.org/ia/old-archive',
    kind: 'news',
    category: 'ia',
    headline: 'Noticia antigua de archivo IA fuera de 30 días',
    summary_beats: ['Uno.', 'Dos.', 'Tres.'],
    takeaway: 'Quédate con esto: archivo.',
    published_at: '2026-10-15',
    created_at: '2026-10-15T08:00:00Z',
  },
  {
    id: 'ia-evergreen-yesterday-date',
    canonical_url: 'https://example.org/ia/evergreen-no-diarias',
    kind: 'evergreen',
    is_breakthrough: false,
    category: 'ia',
    headline: 'Curiosidad atemporal que jamás debe entrar en Diarias',
    summary_beats: ['Uno.', 'Dos.', 'Tres.'],
    takeaway: 'Quédate con esto: curiosidad.',
    published_at: '2026-12-29',
    created_at: '2026-12-30T08:00:00Z',
  },
].map(normalizeArticleRecord);

// 1) content_mode=nuevas & news_range=diarias -> SOLO kind==='news' (CERO curiosidades); si <10 únicas de ayer amplía a ventana 2-3 días preservando fecha original
const resDiarias = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'nuevas', news_range: 'diarias', level: 'normal' }),
  { now: fixedNow }
);
assert.ok(resDiarias.ordered.length >= 2, 'Debe haber piezas reales en diarias');
assert.ok(resDiarias.ordered.every((it) => it.kind === 'news'));
assert.ok(resDiarias.ordered.every((it) => it.published_at >= '2026-12-27' && it.published_at <= '2026-12-29'));
assert.ok(!resDiarias.ordered.some((it) => it.id === 'ia-evergreen-yesterday-date'));
assert.equal(resDiarias.feedMeta.content_mode, 'nuevas');
assert.equal(resDiarias.feedMeta.news_range, 'diarias');
assert.equal(resDiarias.feedMeta.level, 'normal');
assert.equal(resDiarias.feedMeta.spain_today, '2026-12-30');
assert.equal(resDiarias.feedMeta.spain_yesterday, '2026-12-29');
assert.equal(resDiarias.feedMeta.daily_count, resDiarias.ordered.length);
assert.ok(resDiarias.feedMeta.weekly_count >= resDiarias.feedMeta.daily_count);
assert.ok(resDiarias.feedMeta.monthly_count >= resDiarias.feedMeta.weekly_count);
assert.ok(resDiarias.feedMeta.total_archive_count >= resDiarias.feedMeta.monthly_count);

// 1b) content_mode=curiosidades devuelve SOLO curiosidades verificadas (kind==='evergreen' && content_type==='curiosidad'), CERO noticias y CERO hidden_major_stories
const resCuriosidades = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'curiosidades' }),
  { now: fixedNow }
);
assert.equal(resCuriosidades.feedMeta.content_mode, 'curiosidades');
assert.ok(resCuriosidades.ordered.length >= 2);
assert.ok(resCuriosidades.ordered.every((it) => it.kind === 'evergreen' && it.content_type === 'curiosidad'));
assert.equal(resCuriosidades.feedMeta.hidden_major_count, 0);
assert.deepEqual(resCuriosidades.feedMeta.hidden_major_stories, []);

// 2) content_mode=nuevas & news_range=semanales -> últimos 7 días [2026-12-23..2026-12-30], ordenadas por fecha original DESC
const resSemanales = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'nuevas', news_range: 'semanales' }),
  { now: fixedNow }
);
assert.ok(resSemanales.ordered.some((it) => it.id === 'science-breakthrough-5d-ago'));
assert.ok(!resSemanales.ordered.some((it) => it.id === 'ia-monthly-18d-ago'));
assert.ok(resSemanales.ordered.every((it) => it.published_at >= '2026-12-23' && it.published_at <= '2026-12-30'));
for (let i = 1; i < resSemanales.ordered.length; i += 1) {
  assert.ok(resSemanales.ordered[i - 1].published_at >= resSemanales.ordered[i].published_at, 'Semanales debe ir en fecha DESC');
}

// 3) content_mode=nuevas & news_range=mensuales -> últimos 30 días [2026-11-30..2026-12-30], ordenadas por fecha original DESC
const resMensuales = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'nuevas', news_range: 'mensuales' }),
  { now: fixedNow }
);
assert.ok(resMensuales.ordered.some((it) => it.id === 'ia-monthly-18d-ago'));
assert.ok(!resMensuales.ordered.some((it) => it.id === 'ia-old-archive-news'));
for (let i = 1; i < resMensuales.ordered.length; i += 1) {
  assert.ok(resMensuales.ordered[i - 1].published_at >= resMensuales.ordered[i].published_at, 'Mensuales debe ir en fecha DESC');
}

// 4) content_mode=todas -> archivo completo fechado respetando weights y politics_types
const resTodas = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'todas', weights: JSON.stringify({ ia: 50, politica: 50 }), politics_types: 'espana' }),
  { now: fixedNow }
);
assert.ok(resTodas.ordered.some((it) => it.id === 'ia-old-archive-news'));
assert.ok(resTodas.ordered.every((it) => it.category === 'ia' || (it.category === 'politica' && it.politics_type === 'espana')));

// 5) Endpoint HTTP live via worker.fetch: GET /api/feed y GET /api/article/:id/level?level=superficial|normal|tecnico
const mockEnv = { ASSETS: null, DB: null };
const feedResp = await worker.fetch(
  new Request('https://swipe.test/api/feed?content_mode=nuevas&news_range=mensuales&level=tecnico'),
  mockEnv,
  { waitUntil() {} }
);
assert.equal(feedResp.status, 200);
const feedJson = await feedResp.json();
assert.equal(feedJson.feed_meta.content_mode, 'nuevas');
assert.equal(feedJson.feed_meta.news_range, 'mensuales');
assert.equal(feedJson.feed_meta.level, 'tecnico');
assert.ok(feedJson.items.length >= 2);
assert.ok(feedJson.items.every((it) => it.explanation_level === 'tecnico' && it.explainer?.level === 'tecnico'));

// Misma pieza en los 3 niveles: superficial (3 escenas, 3 flashcards), normal, tecnico (4 escenas, 4 flashcards)
const testArtId = 'servicio-desagregado-para-modelos-moe-glm-5-3-fl-19e5bf25';
const [rSup, rNorm, rTec, rSimpleAlias] = await Promise.all([
  worker.fetch(new Request(`https://swipe.test/api/article/${testArtId}/level?level=superficial`), mockEnv, { waitUntil() {} }).then((r) => r.json()),
  worker.fetch(new Request(`https://swipe.test/api/article/${testArtId}/level?level=normal`), mockEnv, { waitUntil() {} }).then((r) => r.json()),
  worker.fetch(new Request(`https://swipe.test/api/article/${testArtId}/level?level=tecnico`), mockEnv, { waitUntil() {} }).then((r) => r.json()),
  worker.fetch(new Request(`https://swipe.test/api/article/${testArtId}/level?level=simple`), mockEnv, { waitUntil() {} }).then((r) => r.json()),
]);

assert.equal(rSup.ok, true);
assert.equal(rNorm.ok, true);
assert.equal(rTec.ok, true);
assert.equal(rSimpleAlias.level, 'superficial');
assert.equal(rSup.level, 'superficial');
assert.equal(rNorm.level, 'normal');
assert.equal(rTec.level, 'tecnico');
assert.equal(rSup.audio_version, 'v8-es:superficial');
assert.equal(rNorm.audio_version, 'v8-es');
assert.equal(rTec.audio_version, 'v8-es:tecnico');

// Exactamente la misma noticia, fecha original y fuentes
for (const field of ['article_id', 'headline', 'published_at', 'source_name', 'source_url']) {
  assert.equal(rSup[field], rNorm[field], `Campo ${field} debe coincidir entre superficial y normal`);
  assert.equal(rTec[field], rNorm[field], `Campo ${field} debe coincidir entre tecnico y normal`);
}
assert.equal(rNorm.is_breakthrough, true);

// 3 textos, escenas y flashcards claramente distintos
assert.equal(rSup.explainer.scenes.length, 3);
assert.equal(rSup.study.flashcards.length, 3);
assert.equal(rTec.explainer.scenes.length, 4);
assert.equal(rTec.study.flashcards.length, 4);

const scriptSup = rSup.explainer.scenes.map((s) => s.voice_text).join(' ');
const scriptNorm = rNorm.explainer.scenes.map((s) => s.voice_text).join(' ');
const scriptTec = rTec.explainer.scenes.map((s) => s.voice_text).join(' ');
assert.notEqual(scriptSup, scriptNorm);
assert.notEqual(scriptTec, scriptNorm);
assert.notEqual(scriptSup, scriptTec);
assert.notEqual(JSON.stringify(rSup.study.flashcards), JSON.stringify(rNorm.study.flashcards));
assert.notEqual(JSON.stringify(rTec.study.flashcards), JSON.stringify(rNorm.study.flashcards));
assert.notEqual(JSON.stringify(rSup.study.summary_sentences), JSON.stringify(rTec.study.summary_sentences));

// También probamos con una pieza de Política para verificar preservación exacta de `politics`
const polId = 'abascal-confirma-el-apoyo-a-feijoo-en-cualquier--c3a41e77';
const [pSup, pTec] = await Promise.all([
  worker.fetch(new Request(`https://swipe.test/api/article/${polId}/level?level=superficial`), mockEnv, { waitUntil() {} }).then((r) => r.json()),
  worker.fetch(new Request(`https://swipe.test/api/article/${polId}/level?level=tecnico`), mockEnv, { waitUntil() {} }).then((r) => r.json()),
]);
assert.deepEqual(pSup.politics, pTec.politics);
assert.equal(pSup.politics.ground_news_url, 'https://ground.news/');

console.log('WORKER_CLOSED_VISION_OK');
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module", "-e", script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(proc.returncode, 0, msg=f"Fallo en prueba ESM de worker/index.js:\n{proc.stderr}\n{proc.stdout}")
        self.assertIn("WORKER_CLOSED_VISION_OK", proc.stdout)


class TestRealEditorialImportanceEngine(unittest.TestCase):
    def test_five_axis_editorial_importance_scoring_python(self) -> None:
        ref_now = datetime(2026, 12, 30, 8, 0, tzinfo=timezone.utc)

        # 1) Gran hackeo / fuga de código IA (Tier 1/2) -> major (>= 78)
        hack_entry = {
            "raw_title": "Critical zero-day breach exposes AI model source code leak affecting millions of developers",
            "excerpt": "Anthropic and CISA confirm an actively exploited CVE-2026-9910 vulnerability with emergency patch for cloud users worldwide.",
            "canonical_url": "https://www.bleepingcomputer.com/news/security/ai-source-code-leak-2026/",
            "source_name": "BleepingComputer",
            "category": "ia",
            "published_at": "2026-12-29",
        }
        hack_imp = fp.compute_editorial_importance(hack_entry, {"source_tier": 2, "domain_tags": ["cybersecurity", "hacks"]}, reference_now=ref_now)
        self.assertGreaterEqual(hack_imp["importance_score"], 78)
        self.assertEqual(hack_imp["importance_tier"], "major")
        self.assertIn("Hackeo", hack_imp["importance_reason"])
        bd = hack_imp["breakdown"]
        self.assertTrue(0 <= bd["impact"] <= 28)
        self.assertTrue(0 <= bd["novelty"] <= 22)
        self.assertTrue(0 <= bd["reach"] <= 18)
        self.assertTrue(0 <= bd["urgency"] <= 12)
        self.assertEqual(bd["reliability"], 14)

        # 2) Avance IA clínica (MedGemma, Tier 1, hace 12 días) -> major (>= 78)
        medgemma_entry = {
            "raw_title": "Google Research launches MedGemma open-weights clinical AI models for medical diagnostics",
            "excerpt": "Peer-reviewed study shows strong radiology benchmark gains for patients and hospitals globally; clinical trial validation ongoing.",
            "canonical_url": "https://research.google/blog/medgemma-2026/",
            "source_name": "Google Research Blog",
            "category": "salud",
            "published_at": "2026-12-18",
        }
        med_imp = fp.compute_editorial_importance(medgemma_entry, {"source_tier": 1, "domain_tags": ["ai", "health", "medgemma"]}, reference_now=ref_now)
        self.assertGreaterEqual(med_imp["importance_score"], 78)
        self.assertEqual(med_imp["importance_tier"], "major")
        self.assertIn("IA clínica", med_imp["importance_reason"])
        self.assertEqual(med_imp["breakdown"]["reliability"], 20)

        # 3) Decisión institucional clave (Tier 1) -> major (>= 78)
        inst_entry = {
            "raw_title": "El Parlamento Europeo aprueba la nueva ley de presupuestos y aranceles en Europa",
            "excerpt": "Acuerdo internacional con medidas fiscales que afectan a millones de ciudadanos y empresas en España y la UE.",
            "canonical_url": "https://elpais.com/economia/2026-12-29/presupuestos-ue.html",
            "source_name": "El País",
            "category": "politica",
            "politics_type": "economia_politica",
            "published_at": "2026-12-29",
        }
        inst_imp = fp.compute_editorial_importance(inst_entry, {"source_tier": 1}, reference_now=ref_now)
        self.assertGreaterEqual(inst_imp["importance_score"], 78)
        self.assertEqual(inst_imp["importance_tier"], "major")
        self.assertIn("institucional", inst_imp["importance_reason"].lower())

        # 4) Notas menores (UI tweak, patch rc/nightly, podcast) -> fuertemente penalizadas (< 45, normal)
        minor_ui = {
            "raw_title": "CLI v2.4.1-rc1 minor UI tweak updates terminal title hover highlight color",
            "excerpt": "Small patch notes with minor bug fixes and button color adjustments.",
            "canonical_url": "https://example.org/blog/cli-rc1",
            "source_name": "Random Dev Blog",
            "category": "ia",
            "published_at": "2026-12-29",
        }
        ui_imp = fp.compute_editorial_importance(minor_ui, {"source_tier": 3}, reference_now=ref_now)
        self.assertLess(ui_imp["importance_score"], 45)
        self.assertEqual(ui_imp["importance_tier"], "normal")
        self.assertEqual(ui_imp["breakdown"]["reliability"], 8)

        podcast_entry = {
            "raw_title": "Weekly digest podcast episode 120: local meetup recap",
            "excerpt": "Newsletter roundup covering community chat and webinar schedule.",
            "canonical_url": "https://example.org/podcast/120",
            "source_name": "Community Podcast",
            "category": "productividad",
            "published_at": "2026-12-29",
        }
        pod_imp = fp.compute_editorial_importance(podcast_entry, {"source_tier": 3}, reference_now=ref_now)
        self.assertLess(pod_imp["importance_score"], 40)

        # 5) Rumor sin confirmar / red social única -> penalización -30 y descarte en filtro de utilidad
        rumor_entry = {
            "raw_title": "Rumor sin confirmar en TikTok sobre un supuesto fallo",
            "excerpt": "Según un tuit viral en X y fuentes anónimas habría cambios esta semana.",
            "canonical_url": "https://example.org/rumor-1",
            "source_name": "Blog Rumores",
            "category": "ia",
            "published_at": "2026-12-29",
        }
        rumor_imp = fp.compute_editorial_importance(rumor_entry, {"source_tier": 3}, reference_now=ref_now)
        self.assertGreaterEqual(rumor_imp["breakdown"]["penalty"], 30)
        self.assertEqual(fp.evaluate_entry_utility(rumor_entry), (False, "rumor_sin_fuente"))

    def test_major_story_displaces_minor_stories_across_categories_without_filler(self) -> None:
        self.assertEqual(fp.DEFAULT_BREAKTHROUGH_RESERVED_SLOTS, 4)
        cands = [
            {
                "raw_title": "Critical zero-day source code leak hits OpenAI and cloud developers worldwide",
                "excerpt": "Actively exploited CVE-2026-8801 confirmed by CISA with emergency patch for millions of users.",
                "canonical_url": "https://www.bleepingcomputer.com/news/security/zero-day-openai-2026",
                "source_name": "BleepingComputer",
                "category": "ia",
                "is_breakthrough": True,
                "published_at": "2026-12-29",
                "source_tier": 2,
            },
            {
                "raw_title": "Google launches Gemini 4 reasoning model with major benchmark breakthrough",
                "excerpt": "Official release for millions of developers globally on Google Blog AI.",
                "canonical_url": "https://blog.google/technology/ai/gemini-4-launch-2026",
                "source_name": "Google Blog — AI",
                "category": "ia",
                "is_breakthrough": True,
                "published_at": "2026-12-29",
                "source_tier": 1,
            },
            {
                "raw_title": "Anthropic discloses major enterprise API vulnerability and urgent fix",
                "excerpt": "Confirmed breach investigation with patch for global enterprise developers.",
                "canonical_url": "https://www.anthropic.com/news/security-advisory-2026",
                "source_name": "Anthropic News",
                "category": "ia",
                "is_breakthrough": False,
                "published_at": "2026-12-29",
                "source_tier": 1,
            },
            {
                "raw_title": "Local meetup newsletter podcast recap about cinema posters",
                "excerpt": "Weekly digest with minor UI tweak and book review notes.",
                "canonical_url": "https://example.org/cine/meetup-podcast",
                "source_name": "Cine Local",
                "category": "cine",
                "is_breakthrough": False,
                "published_at": "2026-12-29",
                "source_tier": 3,
            },
            {
                "raw_title": "Patch v1.0.2-rc1 minor bug fixes and button color theme update",
                "excerpt": "Small visual adjustment for hobby app.",
                "canonical_url": "https://example.org/prod/rc1-ui",
                "source_name": "Hobby App Blog",
                "category": "productividad",
                "is_breakthrough": False,
                "published_at": "2026-12-29",
                "source_tier": 3,
            },
        ]
        # Solo hay 3 huecos: las 3 noticias tochas de IA desplazan por completo a las notas menores de cine/productividad
        picked = fp.select_balanced_candidates(cands, 3, breakthrough_slots=4, spain_yesterday="2026-12-29")
        self.assertEqual(len(picked), 3)
        picked_urls = {p["canonical_url"] for p in picked}
        self.assertIn("https://www.bleepingcomputer.com/news/security/zero-day-openai-2026", picked_urls)
        self.assertIn("https://blog.google/technology/ai/gemini-4-launch-2026", picked_urls)
        self.assertIn("https://www.anthropic.com/news/security-advisory-2026", picked_urls)
        self.assertNotIn("https://example.org/cine/meetup-podcast", picked_urls)
        self.assertNotIn("https://example.org/prod/rc1-ui", picked_urls)

    def test_major_7_to_30_day_recovery_window_preserves_real_published_at(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            sources_path = root / "sources.json"
            data_dir = root / "data"
            sources_path.write_text(
                json.dumps(
                    {
                        "sources": [
                            {
                                "id": "bleepingcomputer",
                                "name": "BleepingComputer",
                                "category": "ia",
                                "source_tier": 2,
                                "domain_tags": ["cybersecurity", "hacks"],
                                "rss_url": "https://www.bleepingcomputer.com/feed/",
                                "priority": 98,
                                "content_kind": "news",
                            },
                            {
                                "id": "google-research",
                                "name": "Google Research Blog",
                                "category": "salud",
                                "source_tier": 1,
                                "domain_tags": ["ai", "health", "medgemma"],
                                "breakthrough_source": True,
                                "rss_url": "https://research.google/blog/rss/",
                                "priority": 96,
                                "content_kind": "news",
                            },
                            {
                                "id": "niche-blog",
                                "name": "Niche Lifestyle Blog",
                                "category": "productividad",
                                "source_tier": 3,
                                "rss_url": "https://example.org/niche.xml",
                                "priority": 50,
                                "content_kind": "news",
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )

            feeds = {
                "https://www.bleepingcomputer.com/feed/": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>BleepingComputer</title>
                  <item>
                    <title>Major AI source code leak confirmed after critical zero-day breach affecting millions</title>
                    <link>https://www.bleepingcomputer.com/news/security/major-ai-code-leak-2026/</link>
                    <description>CISA confirms actively exploited CVE-2026-4412; patch available while scope remains under investigation.</description>
                    <pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate>
                  </item>
                  <item>
                    <title>Follow-up update: AI vendor publishes full forensics report on zero-day breach</title>
                    <link>https://www.bleepingcomputer.com/news/security/ai-breach-forensics-update-2026/</link>
                    <description>New official update published yesterday clarifies impacted API keys for global developers.</description>
                    <pubDate>Tue, 29 Dec 2026 12:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
                "https://research.google/blog/rss/": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Google Research</title>
                  <item>
                    <title>Google releases MedGemma open medical AI models for clinical diagnostics</title>
                    <link>https://research.google/blog/medgemma-open-clinical-ai-2026/</link>
                    <description>Peer-reviewed evaluation for patients and hospitals worldwide; clinical validation still required before autonomous use.</description>
                    <pubDate>Sat, 12 Dec 2026 09:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
                "https://example.org/niche.xml": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Niche Blog</title>
                  <item>
                    <title>Simple desk organization tips for home offices</title>
                    <link>https://example.org/2026/12/desk-tips</link>
                    <description>Three straightforward ideas to keep cables tidy on your desk.</description>
                    <pubDate>Sun, 20 Dec 2026 09:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
            }

            # Verifica prompt «nuevo de verdad» con límites explícitos
            bt_prompt = fp.build_gemini_prompt(
                {
                    "raw_title": "Major AI zero-day breach",
                    "excerpt": "Patch available, scope under investigation.",
                    "source_name": "BleepingComputer",
                    "category": "ia",
                    "category_label": "IA y tecnología",
                    "is_breakthrough": True,
                }
            )
            self.assertIn("parche disponible pero alcance aún bajo investigación", bt_prompt)
            self.assertIn("probado solo en ratones, aún no en humanos", bt_prompt)

            res = fp.run_pipeline(
                sources_path=sources_path,
                feed_path=data_dir / "feed.json",
                seed_paths=(),
                index_path=data_dir / "index.json",
                blocks_dir=data_dir / "blocks",
                status_path=data_dir / "status.json",
                max_new=20,
                max_per_source=5,
                reference_now=datetime(2026, 12, 30, 8, 0, tzinfo=timezone.utc),
                fetch_fn=lambda url, timeout: feeds[url],
                summarize_fn=fp.mock_summarize_for_dry_run,
                request_delay=0.0,
            )

            self.assertEqual(res["spain_yesterday"], "2026-12-29")
            # Deben entrar las 3 piezas tochas (2 de ventana 7-30d con fecha REAL + 1 actualización de ayer)
            # y quedar fuera la nota normal vieja de Niche Blog (wrong_date_skipped == 1)
            self.assertEqual(res["news_added_count"], 3)
            self.assertEqual(res["wrong_date_skipped"], 1)

            by_url = {it["canonical_url"]: it for it in res["new_items"]}
            leak = by_url["https://www.bleepingcomputer.com/news/security/major-ai-code-leak-2026"]
            med = by_url["https://research.google/blog/medgemma-open-clinical-ai-2026"]
            upd = by_url["https://www.bleepingcomputer.com/news/security/ai-breach-forensics-update-2026"]

            # NUNCA disfrazadas de ayer: conservan exactamente su published_at original
            self.assertEqual(leak["published_at"], "2026-12-21")
            self.assertEqual(med["published_at"], "2026-12-12")
            self.assertEqual(upd["published_at"], "2026-12-29")
            self.assertGreaterEqual(leak["importance_score"], 78)
            self.assertEqual(leak["importance_tier"], "major")
            self.assertGreaterEqual(med["importance_score"], 78)
            self.assertEqual(med["importance_tier"], "major")
            self.assertTrue(leak["importance_reason"])
            self.assertTrue(med["importance_reason"])

    def test_worker_real_importance_hidden_major_stories_ranges_and_d1_fast_stage1_esm(self) -> None:
        import shutil
        import subprocess

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node no disponible en PATH")

        script = r"""
import assert from 'node:assert/strict';
import worker, {
  IMPORTANCE_MAJOR_THRESHOLD,
  computeEditorialImportance,
  normalizeArticleRecord,
  rankAndFilterArticles,
} from './worker/index.js';

const fixedNow = new Date('2026-12-30T08:30:00Z'); // hoy 2026-12-30, ayer 2026-12-29

// 1) Verifica motor 5 ejes en JS
const hackImp = computeEditorialImportance(
  {
    raw_title: 'Critical zero-day breach exposes AI model source code leak affecting millions of developers',
    excerpt: 'CISA confirms actively exploited CVE-2026-9910 vulnerability with emergency patch for cloud users.',
    canonical_url: 'https://www.bleepingcomputer.com/news/security/ai-code-leak-2026',
    source_name: 'BleepingComputer',
    category: 'ia',
    published_at: '2026-12-29',
  },
  { source_tier: 2, domain_tags: ['cybersecurity', 'hacks'] },
  { now: fixedNow }
);
assert.ok(hackImp.importance_score >= IMPORTANCE_MAJOR_THRESHOLD, `Expected major hack >= 78, got ${hackImp.importance_score}`);
assert.equal(hackImp.importance_tier, 'major');
assert.ok(hackImp.importance_reason.length > 5);

const medImp = computeEditorialImportance(
  {
    raw_title: 'Google Research launches MedGemma open medical AI models for clinical diagnostics',
    excerpt: 'Peer-reviewed evaluation for patients and hospitals globally; clinical validation ongoing.',
    canonical_url: 'https://research.google/blog/medgemma-2026',
    source_name: 'Google Research Blog',
    category: 'salud',
    published_at: '2026-12-12',
  },
  { source_tier: 1, domain_tags: ['ai', 'health', 'medgemma'] },
  { now: fixedNow }
);
assert.ok(medImp.importance_score >= IMPORTANCE_MAJOR_THRESHOLD, `Expected MedGemma >= 78, got ${medImp.importance_score}`);
assert.equal(medImp.importance_tier, 'major');

const minorImp = computeEditorialImportance(
  {
    raw_title: 'CLI v1.2.3-rc1 minor UI tweak updates terminal title color',
    excerpt: 'Weekly digest podcast and minor bug fixes.',
    canonical_url: 'https://example.org/minor-rc1',
    source_name: 'Small Blog',
    category: 'ia',
    published_at: '2026-12-29',
  },
  { source_tier: 3 },
  { now: fixedNow }
);
assert.ok(minorImp.importance_score < 45, `Expected minor < 45, got ${minorImp.importance_score}`);
assert.equal(minorImp.importance_tier, 'normal');

// 2) Pool de prueba con major en IA (ayer), major en Salud (hace 5d -> Semanales), major en IA (hace 18d -> Mensuales) y normal en Política (ayer)
const testPool = [
  normalizeArticleRecord({
    id: 'pol-normal-yesterday',
    canonical_url: 'https://elpais.com/espana/2026-12-29/nota-normal',
    kind: 'news',
    category: 'politica',
    politics_type: 'espana',
    headline: 'Debate parlamentario sobre calendario de comisiones',
    summary_beats: ['Sesión ordinaria en el Congreso.', 'Sin cambios presupuestarios inmediatos.', 'Próxima reunión el lunes.'],
    takeaway: 'Quédate con esto: trámite parlamentario habitual.',
    source_name: 'El País',
    published_at: '2026-12-29',
    importance_score: 52,
    importance_tier: 'normal',
    importance_reason: 'Actualidad parlamentaria habitual',
  }),
  normalizeArticleRecord({
    id: 'ia-major-hack-yesterday',
    canonical_url: 'https://www.bleepingcomputer.com/news/security/major-ai-hack-2026',
    kind: 'news',
    is_breakthrough: true,
    category: 'ia',
    headline: 'Hackeo crítico expone código interno de modelo IA líder',
    summary_beats: ['Fuga confirmada por la empresa.', 'Parche desplegado para clientes cloud.', 'Alcance aún bajo investigación.'],
    takeaway: 'Quédate con esto: rota credenciales y aplica el parche oficial.',
    source_name: 'BleepingComputer',
    published_at: '2026-12-29',
    importance_score: 94,
    importance_tier: 'major',
    importance_reason: 'Hackeo / fuga de código IA de alto impacto',
  }),
  normalizeArticleRecord({
    id: 'ia-normal-yesterday',
    canonical_url: 'https://example.org/ia/normal-yesterday',
    kind: 'news',
    category: 'ia',
    headline: 'Pequeña actualización de librería auxiliar',
    summary_beats: ['Corrige formato de logs.', 'Mejora compatibilidad menor.', 'Sin cambios de API.'],
    takeaway: 'Quédate con esto: actualización menor opcional.',
    source_name: 'Blog Dev',
    published_at: '2026-12-29',
    importance_score: 41,
    importance_tier: 'normal',
    importance_reason: 'Actualización técnica menor',
  }),
  normalizeArticleRecord({
    id: 'salud-major-medgemma-5d',
    canonical_url: 'https://research.google/blog/medgemma-clinical-2026',
    kind: 'news',
    is_breakthrough: true,
    category: 'salud',
    headline: 'Google lanza MedGemma para apoyo clínico abierto',
    summary_beats: ['Modelos abiertos para radiología y triaje.', 'Validados en benchmarks médicos.', 'No sustituye diagnóstico médico humano.'],
    takeaway: 'Quédate con esto: IA clínica abierta con límites claros.',
    source_name: 'Google Research Blog',
    published_at: '2026-12-25',
    importance_score: 88,
    importance_tier: 'major',
    importance_reason: 'Avance IA clínica con fuente primaria',
  }),
  normalizeArticleRecord({
    id: 'ciencia-major-18d',
    canonical_url: 'https://www.nature.com/articles/s41586-026-fusion-18d',
    kind: 'news',
    is_breakthrough: true,
    category: 'ciencia',
    headline: 'Nuevo hito de confinamiento magnético en fusión nuclear',
    summary_beats: ['Estudio publicado en Nature.', 'Mejora estabilidad del plasma.', 'Aún en escala experimental de laboratorio.'],
    takeaway: 'Quédate con esto: avance sólido en fusión aún lejos de red eléctrica.',
    source_name: 'Nature',
    published_at: '2026-12-12',
    importance_score: 86,
    importance_tier: 'major',
    importance_reason: 'Hallazgo científico / clínico con fuente primaria',
  }),
];

// 2a) Diarias con todos los campos activos: la noticia `major` (94) sube ARRIBA de la normal (41 / 52)
const diariasAll = rankAndFilterArticles(
  testPool,
  new URLSearchParams({ content_mode: 'nuevas', news_range: 'diarias' }),
  { now: fixedNow }
);
assert.equal(diariasAll.ordered[0].id, 'ia-major-hack-yesterday', 'Major story must rise to top of Diarias');
assert.equal(diariasAll.feedMeta.hidden_major_count, 0);
assert.deepEqual(diariasAll.feedMeta.hidden_major_stories, []);

// 2b) Usuario pone Política al 100 % (IA, Salud y Ciencia al 0 %) en DIARIAS:
//     -> items SOLO contiene Política; hidden_major_stories contiene el hackeo de IA de ayer (y NO los de hace 5d/18d)
const diariasPolOnly = rankAndFilterArticles(
  testPool,
  new URLSearchParams({
    content_mode: 'nuevas',
    news_range: 'diarias',
    weights: JSON.stringify({ politica: 100 }),
  }),
  { now: fixedNow }
);
assert.ok(diariasPolOnly.ordered.every((it) => it.category === 'politica'));
assert.equal(diariasPolOnly.feedMeta.hidden_major_count, 1);
assert.equal(diariasPolOnly.feedMeta.hidden_major_stories.length, 1);
const h0 = diariasPolOnly.feedMeta.hidden_major_stories[0];
assert.equal(h0.id, 'ia-major-hack-yesterday');
assert.equal(h0.category, 'ia');
assert.equal(h0.category_label, 'IA y tecnología');
assert.equal(h0.published_at, '2026-12-29');
assert.equal(h0.source_name, 'BleepingComputer');
assert.equal(h0.importance_score, 94);
assert.equal(h0.importance_reason, 'Hackeo / fuga de código IA de alto impacto');

// 2c) Mismo filtro Política 100 % en SEMANALES -> hidden_major_stories incluye ayer (94) + MedGemma 5d (88), pero NO 18d
const semanalesPolOnly = rankAndFilterArticles(
  testPool,
  new URLSearchParams({
    content_mode: 'nuevas',
    news_range: 'semanales',
    weights: JSON.stringify({ politica: 100 }),
  }),
  { now: fixedNow }
);
assert.equal(semanalesPolOnly.feedMeta.hidden_major_count, 2);
assert.deepEqual(
  semanalesPolOnly.feedMeta.hidden_major_stories.map((s) => s.id),
  ['ia-major-hack-yesterday', 'salud-major-medgemma-5d']
);

// 2d) Mismo filtro Política 100 % en MENSUALES -> incluye las 3 piezas major ocultas ordenadas por score DESC
const mensualesPolOnly = rankAndFilterArticles(
  testPool,
  new URLSearchParams({
    content_mode: 'nuevas',
    news_range: 'mensuales',
    weights: JSON.stringify({ politica: 100 }),
  }),
  { now: fixedNow }
);
assert.equal(mensualesPolOnly.feedMeta.hidden_major_count, 3);
assert.deepEqual(
  mensualesPolOnly.feedMeta.hidden_major_stories.map((s) => s.id),
  ['ia-major-hack-yesterday', 'salud-major-medgemma-5d', 'ciencia-major-18d']
);

// 3) Verifica GET /api/feed con mock D1 (Stage 1 puramente escalar con WHERE has_explainer = 1, sin length(explainer_data) ni json_extract)
const seenQueries = [];
const mockDbRows = testPool.map((item) => ({
  ...item,
  summary_beats: JSON.stringify(item.summary_beats || []),
  tags: JSON.stringify(item.tags || []),
  hotspots: '[]',
  politics_data: item.politics ? JSON.stringify(item.politics) : null,
  politics_type_fast: item.politics_type || '',
  explainer_data: JSON.stringify({ version: 3, format: 'diagram-2d', scenes: [{ id: 'sc1', voice_text: 'Uno.' }, { id: 'sc2', voice_text: 'Dos.' }, { id: 'sc3', voice_text: 'Tres.' }] }),
  study_data: JSON.stringify({ version: 1, summary_sentences: ['Uno.', 'Dos.'], flashcards: [{ id: 'f1', front: 'Q', back: 'A' }] }),
  is_breakthrough: item.is_breakthrough ? 1 : 0,
  has_explainer: 1,
}));

const mockDb = {
  prepare(sql) {
    seenQueries.push(sql);
    let boundArgs = [];
    const stmt = {
      bind(...args) {
        boundArgs = args;
        return stmt;
      },
      async first() {
        if (sql.includes('voice_library_cache')) return { ok: 1 };
        if (sql.includes('FROM articles WHERE id = ?')) {
          return mockDbRows.find((r) => r.id === boundArgs[0]) || null;
        }
        return null;
      },
      async all() {
        if (sql.includes('FROM articles') && sql.includes('WHERE has_explainer = 1')) {
          return { results: mockDbRows };
        }
        if (sql.includes('FROM articles WHERE id IN')) {
          const idSet = new Set(boundArgs);
          return { results: mockDbRows.filter((r) => idSet.has(r.id)) };
        }
        return { results: [] };
      },
      async run() {
        return { meta: { changes: 1 } };
      },
    };
    return stmt;
  },
  async batch() {
    return [];
  },
};

const feedResp = await worker.fetch(
  new Request('https://swipe.test/api/feed?content_mode=todas&weights=' + encodeURIComponent(JSON.stringify({ politica: 100 }))),
  { DB: mockDb, ASSETS: null },
  { waitUntil() {} }
);
assert.equal(feedResp.status, 200);
const feedJson = await feedResp.json();
assert.equal(feedJson.storage_mode, 'd1');
assert.ok(feedJson.items.every((it) => it.category === 'politica'));
assert.equal(feedJson.feed_meta.hidden_major_count, 3);
assert.equal(feedJson.feed_meta.hidden_major_stories.length, 3);
assert.equal(feedJson.items[0].importance_score, 52);
assert.equal(feedJson.items[0].importance_tier, 'normal');

// Verifica que la consulta Stage 1 usa WHERE has_explainer = 1 y NO lee blobs ni json_extract
const stage1Sql = seenQueries.find((q) => q.includes('WHERE has_explainer = 1'));
assert.ok(stage1Sql, 'Stage 1 must query WHERE has_explainer = 1');
assert.ok(!stage1Sql.includes('length(explainer_data)'), 'Stage 1 must NOT use length(explainer_data)');
assert.ok(!stage1Sql.includes('json_extract'), 'Stage 1 must NOT use json_extract');
assert.ok(!stage1Sql.includes('summary_beats'), 'Stage 1 must NOT select summary_beats');

// 4) Verifica GET /api/article/:id/level devuelve el artículo completo con importance_* aunque el usuario tenga ese campo al 0 %
const levelResp = await worker.fetch(
  new Request('https://swipe.test/api/article/ia-major-hack-yesterday/level?level=normal'),
  { DB: mockDb, ASSETS: null },
  { waitUntil() {} }
);
assert.equal(levelResp.status, 200);
const levelJson = await levelResp.json();
assert.equal(levelJson.ok, true);
assert.equal(levelJson.article_id, 'ia-major-hack-yesterday');
assert.equal(levelJson.importance_score, 94);
assert.equal(levelJson.importance_tier, 'major');
assert.equal(levelJson.importance_reason, 'Hackeo / fuga de código IA de alto impacto');
assert.equal(levelJson.is_breakthrough, true);
assert.equal(levelJson.source_name, 'BleepingComputer');
assert.equal(levelJson.published_at, '2026-12-29');
assert.ok(levelJson.ingested_at);

console.log('WORKER_REAL_IMPORTANCE_OK');
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module", "-e", script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(proc.returncode, 0, msg=f"Fallo en prueba ESM de Importancia Real:\n{proc.stderr}\n{proc.stdout}")
        self.assertIn("WORKER_REAL_IMPORTANCE_OK", proc.stdout)


class TestCuriositiesV145SeparationQuotaAndWebpProxy(unittest.TestCase):
    def test_anti_news_curiosity_filter_rejects_politics_hacks_sports_markets_releases_and_tier3(self) -> None:
        # 1) Acepta divulgación verificada Tier 1-2 con enlace oficial
        good_cases = [
            {
                "raw_title": "Por qué los mapas medievales orientaban el este en la parte superior",
                "excerpt": "Análisis histórico documentado sobre cartografía clásica y orientación.",
                "canonical_url": "https://www.smithsonianmag.com/history/medieval-maps-east",
                "source_name": "Smithsonian Magazine — History",
                "category": "historia",
                "content_kind": "evergreen",
                "source_tier": 1,
            },
            {
                "raw_title": "How compound interest shapes long-term savings and wealth",
                "excerpt": "Explained with mathematical models from historical central bank data.",
                "canonical_url": "https://www.npr.org/sections/money/how-compound-interest-works",
                "source_name": "NPR Business",
                "source_id": "npr-business",
                "category": "economia",
                "content_kind": "news",
                "source_tier": 2,
            },
            {
                "raw_title": "Filibusterismo parlamentario: cómo funciona el cierre de debate",
                "excerpt": "Mecanismo histórico institucional explicado con el Reglamento del Senado.",
                "canonical_url": "https://www.bbc.com/news/politics/filibuster-explained",
                "source_name": "BBC News — Politics",
                "category": "politica",
                "politics_type": "instituciones",
                "content_kind": "both",
                "source_tier": 1,
            },
        ]
        for entry in good_cases:
            self.assertEqual(fp.is_disallowed_in_curiosities(entry)[0], False, msg=f"No debió rechazar: {entry['raw_title']}")
            self.assertTrue(fp.is_evergreen_curiosity_candidate(entry), msg=f"Debió aceptar: {entry['raw_title']}")

        # 2) Rechaza actualidad política, elecciones, hackeos/CVE, marcadores deportivos, cotizaciones, releases y Tier 3
        bad_cases = [
            {
                "raw_title": "Encuesta electoral muestra cambio en las elecciones generales de hoy",
                "excerpt": "El Partido Popular y el PSOE debaten pactos de gobierno en campaña electoral.",
                "canonical_url": "https://www.bbc.com/news/politics/poll-2026",
                "source_name": "BBC News — Politics",
                "category": "politica",
                "politics_type": "elecciones",
                "content_kind": "evergreen",
                "source_tier": 1,
            },
            {
                "raw_title": "Critical zero-day CVE-2026-9910 vulnerability exploited in ransomware breach",
                "excerpt": "CISA confirms supply chain attack and data leak affecting cloud servers.",
                "canonical_url": "https://www.bleepingcomputer.com/news/security/cve-2026-9910",
                "source_name": "BleepingComputer",
                "category": "ia",
                "content_kind": "evergreen",
                "source_tier": 2,
            },
            {
                "raw_title": "Real Madrid golea a su rival 3-0 en la jornada 18 de Liga",
                "excerpt": "Resultado del partido con marcador final y clasificación de la liga.",
                "canonical_url": "https://www.bbc.com/sport/football/match-report-18",
                "source_name": "BBC Sport",
                "category": "deporte",
                "content_kind": "evergreen",
                "source_tier": 1,
            },
            {
                "raw_title": "El IBEX 35 y Wall Street caen tras resultados trimestrales del Q4 2026",
                "excerpt": "Las acciones se desploman al cierre de bolsa y baja la cotización bancaria.",
                "canonical_url": "https://www.economist.com/finance/market-close",
                "source_name": "The Economist",
                "category": "economia",
                "content_kind": "evergreen",
                "source_tier": 1,
            },
            {
                "raw_title": "Anthropic launches today Claude v4.2.1 with pricing update and release notes",
                "excerpt": "Press release now available for all users with new changelog.",
                "canonical_url": "https://www.anthropic.com/news/release-v4-2-1",
                "source_name": "Anthropic News",
                "category": "ia",
                "content_kind": "evergreen",
                "source_tier": 1,
            },
            {
                "raw_title": "Por qué olvidamos lo que leemos rápido según un blog personal",
                "excerpt": "Curiosidad divulgativa interesante sobre memoria.",
                "canonical_url": "https://example-tier3-blog.org/memoria",
                "source_name": "Blog Personal Tier 3",
                "category": "estudios",
                "content_kind": "evergreen",
                "source_tier": 3,
            },
        ]
        for entry in bad_cases:
            self.assertFalse(fp.is_evergreen_curiosity_candidate(entry), msg=f"Debió rechazar: {entry['raw_title']}")

    def test_separate_curiosity_quota_1_per_cat_max_17_never_subtracts_from_20_news_or_4_breakthroughs(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            sources_path = root / "sources.json"
            data_dir = root / "data"

            all_17_cats = list(fp.CATEGORY_LABELS.keys())
            sources = [
                {
                    "id": "bt-science-src",
                    "name": "Nature",
                    "category": "ciencia",
                    "breakthrough_source": True,
                    "source_tier": 1,
                    "content_kind": "news",
                    "rss_url": "https://www.nature.com/bt.rss",
                    "priority": 100,
                },
                {
                    "id": "daily-news-src",
                    "name": "Reuters",
                    "category": "economia",
                    "source_tier": 1,
                    "content_kind": "news",
                    "rss_url": "https://www.reuters.com/daily.rss",
                    "priority": 95,
                },
                {
                    "id": "tier3-cur-src",
                    "name": "Random Tier 3 Blog",
                    "category": "estudios",
                    "source_tier": 3,
                    "content_kind": "evergreen",
                    "rss_url": "https://random-tier3.example/cur.rss",
                    "priority": 50,
                },
            ]

            feeds: dict[str, bytes] = {}
            # 4 breakthroughs distintos de ayer en Nature
            bt_specs = [
                ("Researchers discover breakthrough quantum catalyst for green hydrogen", "quantum-catalyst", "Peer-reviewed study finds 42% higher catalytic efficiency in laboratory prototype stage."),
                ("Clinical trial shows CRISPR gene therapy slows inherited blindness", "crispr-blindness", "Phase 2 study demonstrates vision stabilization in 38 patients with clear trial limits."),
                ("Scientists develop solid-state lithium battery electrolyte with double lifespan", "solid-state-battery", "Laboratory prototype retains 90% capacity after 2000 cycles in coin cells."),
                ("James Webb telescope detects water vapor and methane on temperate exoplanet", "jwst-exoplanet", "Spectroscopy study published in Nature confirms atmospheric markers 120 light-years away."),
            ]
            bt_items_xml = "".join(
                f"""<item>
                  <title>{bt_title}</title>
                  <link>https://www.nature.com/articles/s41586-026-{bt_slug}</link>
                  <description>{bt_desc}</description>
                  <pubDate>Tue, 29 Dec 2026 09:0{i}:00 GMT</pubDate>
                </item>"""
                for i, (bt_title, bt_slug, bt_desc) in enumerate(bt_specs, start=1)
            )
            feeds["https://www.nature.com/bt.rss"] = f"<rss version='2.0'><channel><title>Nature</title>{bt_items_xml}</channel></rss>".encode()

            # 20 noticias normales de ayer en Reuters (total 24 noticias candidatas -> deben entrar exactamente 20 incluyendo los 4 breakthroughs)
            news_topics = [
                "acuerdo energetico ferroviario en Alemania",
                "reforma portuaria del Mediterraneo occidental",
                "nuevo programa agricola de regadio inteligente",
                "plan europeo de semiconductores industriales",
                "modernizacion de redes electricas nordicas",
                "inversion publica en almacenamiento termico",
                "expansion del transporte marítimo limpio",
                "alianza universitaria de supercomputacion aplicada",
                "programa nacional de digitalizacion sanitaria",
                "proyecto piloto de hidrogeno verde industrial",
                "iniciativa de reciclaje de baterias urbanas",
                "estrategia de conectividad rural por satelite",
                "observatorio europeo de agua potable",
                "nueva normativa de eficiencia en edificios",
                "fomento de cooperativas de energia solar",
                "laboratorio abierto de materiales sostenibles",
                "acuerdo de intercambio academico internacional",
                "plan de movilidad electrica metropolitana",
                "programa de prevencion forestal con sensores",
                "red europea de bibliotecas digitales publicas",
            ]
            news_items_xml = "".join(
                f"""<item>
                  <title>Informe oficial analiza el {topic} con datos de 2026</title>
                  <link>https://www.reuters.com/world/2026/12/news-item-{idx}</link>
                  <description>Documento verificado con datos del 1{idx % 9}% de ahorro y plazos oficiales para 2026.</description>
                  <pubDate>Tue, 29 Dec 2026 10:{idx:02d}:00 GMT</pubDate>
                </item>"""
                for idx, topic in enumerate(news_topics, start=1)
            )
            feeds["https://www.reuters.com/daily.rss"] = f"<rss version='2.0'><channel><title>Reuters</title>{news_items_xml}</channel></rss>".encode()

            # Fuente Tier 3 que debe quedar fuera de curiosidades
            feeds["https://random-tier3.example/cur.rss"] = b"""<rss version='2.0'><channel><title>Tier3</title>
              <item>
                <title>Como memorizar apuntes con mapas mentales en casa</title>
                <link>https://random-tier3.example/post/mapas-mentales</link>
                <description>Explicacion divulgativa sin fuente primaria Tier 1 o Tier 2.</description>
                <pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate>
              </item>
            </channel></rss>"""

            # 1 fuente Tier 1-2 evergreen por cada uno de los 17 campos (incluyendo intentos de duplicado, hackeo y elecciones que deben rechazarse)
            cur_topics = {
                "ia": "Por que las matrices de atencion crecen de forma cuadratica en redes neuronales",
                "ciencia": "Por que el cielo adquiere tonos rojizos en los atardeceres despejados",
                "historia": "Por que los mapas medievales orientaban el este en la parte superior",
                "geografia": "Como se forman los meandros de un rio a lo largo de siglos",
                "economia": "Como funciona el interes compuesto en el ahorro a largo plazo",
                "psicologia": "Por que el efecto Zeigarnik hace recordar tareas inacabadas",
                "salud": "Como regula el nucleo supraquiasmatico el reloj circadiano humano",
                "deporte": "Como adapta el musculo esqueletico sus mitocondrias al ejercicio aerobico",
                "cine": "Por que el cine clasico adoptaba exactamente 24 fotogramas por segundo",
                "musica": "Como explican los armonicos naturales las escalas musicales antiguas",
                "idiomas": "Origen historico de las palabras de raiz arabe en el espanol actual",
                "matematicas": "Por que la paradoja del cumpleanos sorprende con solo 23 personas",
                "filosofia": "Que es la paradoja del barco de Teseo sobre la identidad personal",
                "productividad": "Como funciona la tecnica de bloques profundos para reducir fatiga mental",
                "estudios": "Por que el recuerdo activo supera a releer subrayados al estudiar",
                "curiosidades": "Por que las abejas construyen celdas hexagonales exactas en sus panales",
                "politica": "Filibusterismo parlamentario: como funciona la regla de cierre de debate",
            }
            for idx, cat in enumerate(all_17_cats, start=1):
                src_url = f"https://www.smithsonianmag.com/cur-{cat}.rss"
                sources.append(
                    {
                        "id": f"cur-src-{cat}",
                        "name": f"Smithsonian {cat}",
                        "category": cat,
                        "source_tier": 1 if idx % 2 == 1 else 2,
                        "content_kind": "evergreen",
                        "rss_url": src_url,
                        "priority": 85,
                    }
                )
                extra_bad = ""
                if cat == "ia":
                    # Hackeo/CVE metido en feed evergreen -> DEBE rechazarse!
                    extra_bad = """<item>
                      <title>Critical zero-day CVE-2026-7777 ransomware breach hits servers</title>
                      <link>https://www.smithsonianmag.com/cur/hack-bad-ia</link>
                      <description>Exploit activo confirmado por CISA con robo de datos.</description>
                      <pubDate>Mon, 28 Dec 2026 08:00:00 GMT</pubDate>
                    </item>"""
                elif cat == "politica":
                    # Elecciones / actualidad politica metida en feed evergreen -> DEBE rechazarse!
                    extra_bad = """<item>
                      <title>Encuesta electoral adelanta resultados de las elecciones generales</title>
                      <link>https://www.smithsonianmag.com/cur/elecciones-bad-pol</link>
                      <description>Sondeo sobre pacto de gobierno entre PSOE y Partido Popular.</description>
                      <pubDate>Mon, 28 Dec 2026 08:00:00 GMT</pubDate>
                    </item>"""
                # También añadimos una segunda curiosidad válida en el mismo campo para verificar tope estricto 1/campo
                second_valid = f"""<item>
                  <title>Segunda explicacion historica adicional sobre {cat} verificada en archivos</title>
                  <link>https://www.smithsonianmag.com/cur/{cat}-second-valid</link>
                  <description>Estudio divulgativo secundario verificado con fuentes universitarias y datos concretos.</description>
                  <pubDate>Mon, 28 Dec 2026 07:00:00 GMT</pubDate>
                </item>"""
                feeds[src_url] = (
                    f"<rss version='2.0'><channel><title>Cur {cat}</title>{extra_bad}"
                    f"<item>"
                    f"<title>{cur_topics[cat]}</title>"
                    f"<link>https://www.smithsonianmag.com/cur/{cat}-primary</link>"
                    f"<description>Explicacion divulgativa verificada con datos historicos y fuentes primarias fiables.</description>"
                    f"<pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate>"
                    f"</item>{second_valid}</channel></rss>"
                ).encode("utf-8")

            sources_path.write_text(json.dumps({"sources": sources}), encoding="utf-8")

            res = fp.run_pipeline(
                sources_path=sources_path,
                feed_path=data_dir / "feed.json",
                seed_paths=(),
                index_path=data_dir / "index.json",
                blocks_dir=data_dir / "blocks",
                status_path=data_dir / "status.json",
                max_new=20,
                max_per_source=25,
                reference_now=datetime(2026, 12, 30, 8, 0, tzinfo=timezone.utc),
                fetch_fn=lambda url, timeout: feeds[url],
                summarize_fn=fp.mock_summarize_for_dry_run,
                request_delay=0.0,
            )

            # 1) Noticias: exactamente 20 noticias con los 4 breakthroughs protegidos intactos (curiosidades NO quitan ni 1 hueco)
            self.assertEqual(res["news_added_count"], 20)
            self.assertEqual(res["breakthroughs_added_count"], 4)
            # 2) Curiosidades: exactamente 17 (1 por cada uno de los 17 campos), todas kind='evergreen' y content_type='curiosidad'
            self.assertEqual(res["curiosities_added_count"], 17)
            self.assertEqual(len(res["curiosities_by_category"]), 17)
            self.assertTrue(all(v == 1 for v in res["curiosities_by_category"].values()))
            self.assertEqual(res["new_items_count"], 37)

            cur_items = [it for it in res["new_items"] if it["kind"] == "evergreen"]
            news_items = [it for it in res["new_items"] if it["kind"] == "news"]
            self.assertEqual(len(cur_items), 17)
            self.assertEqual(len(news_items), 20)
            for cur in cur_items:
                self.assertEqual(cur["content_type"], "curiosidad")
                self.assertFalse(cur["is_breakthrough"])
                self.assertTrue(cur["source_url"].startswith("https://www.smithsonianmag.com/"))
                self.assertNotIn("hack-bad-ia", cur["canonical_url"])
                self.assertNotIn("elecciones-bad-pol", cur["canonical_url"])
                self.assertNotIn("random-tier3.example", cur["canonical_url"])

    def test_worker_curiosities_isolation_d1_stage1_webp_proxy_and_cron_curiosities_only_esm(self) -> None:
        import shutil
        import subprocess

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node no disponible en PATH")

        script = r"""
import assert from 'node:assert/strict';
import worker, {
  ALLOWED_REAL_PHOTO_CONTENT_TYPES,
  DEFAULT_MAX_CURIOSITIES_DAILY,
  DEFAULT_MAX_CURIOSITIES_PER_CAT,
  isDisallowedInCuriosities,
  isEvergreenCuriosityCandidate,
  normalizeArticleRecord,
  normalizeContentMode,
  rankAndFilterArticles,
  sniffRealPhotoContentType,
} from './worker/index.js';

const fixedNow = new Date('2026-12-30T08:30:00Z'); // hoy 2026-12-30, ayer 2026-12-29

assert.equal(DEFAULT_MAX_CURIOSITIES_PER_CAT, 1);
assert.equal(DEFAULT_MAX_CURIOSITIES_DAILY, 17);
assert.equal(normalizeContentMode('nuevas'), 'nuevas');
assert.equal(normalizeContentMode('curiosidades'), 'curiosidades');
assert.equal(normalizeContentMode('todas'), 'todas');
assert.equal(normalizeContentMode('desconocido'), 'nuevas');
assert.ok(ALLOWED_REAL_PHOTO_CONTENT_TYPES.has('image/webp'));

// 1) Aislamiento total de curiosidades en rankAndFilterArticles + 3 modos
const pool = [
  normalizeArticleRecord({
    id: 'news-ia-yesterday-major',
    canonical_url: 'https://www.bleepingcomputer.com/news/security/hack-2026',
    kind: 'news',
    category: 'ia',
    headline: 'Hackeo crítico expone código fuente de modelo IA',
    summary_beats: ['Brecha confirmada con CVE-2026-9001.', 'Parche urgente desplegado.', 'Alcance bajo investigación.'],
    takeaway: 'Quédate con esto: aplica el parche.',
    source_name: 'BleepingComputer',
    published_at: '2026-12-29',
    importance_score: 95,
    importance_tier: 'major',
    importance_reason: 'Hackeo / fuga de código IA de alto impacto',
  }),
  normalizeArticleRecord({
    id: 'news-historia-old-2025',
    canonical_url: 'https://elpais.com/cultura/2025-05-10/noticia-vieja',
    kind: 'news',
    category: 'historia',
    headline: 'Noticia vieja de historia que NUNCA debe convertirse en curiosidad',
    summary_beats: ['Noticia antigua de archivo.', 'Sigue siendo noticia.', 'Nunca curiosidad.'],
    takeaway: 'Quédate con esto: archivo de noticias.',
    source_name: 'El País',
    published_at: '2025-05-10',
    importance_score: 55,
    importance_tier: 'normal',
  }),
  normalizeArticleRecord({
    id: 'cur-historia-mapas',
    canonical_url: 'https://www.smithsonianmag.com/history/medieval-maps-east',
    kind: 'evergreen',
    category: 'historia',
    headline: 'Por qué los mapas medievales ponían el este arriba',
    summary_beats: ['La orientación medieval miraba al este.', 'De ahí nace la palabra orientarse.', 'La brújula cambió la convención al norte.'],
    takeaway: 'Quédate con esto: orientarse viene literalmente de Oriente.',
    source_name: 'Smithsonian Magazine — History',
    published_at: '2026-12-28',
  }),
  normalizeArticleRecord({
    id: 'cur-ciencia-tardigrados',
    canonical_url: 'https://www.livescience.com/animals/why-tardigrades-survive-space',
    kind: 'evergreen',
    category: 'ciencia',
    headline: 'Cómo sobreviven los tardígrados al vacío espacial',
    summary_beats: ['Entran en criptobiosis extrema.', 'Protegen su ADN con proteínas únicas.', 'Soportan radiación y deshidratación.'],
    takeaway: 'Quédate con esto: la criptobiosis detiene su metabolismo casi por completo.',
    source_name: 'Live Science',
    published_at: '2026-12-27',
  }),
  normalizeArticleRecord({
    id: 'cur-corrupt-hack-disguised',
    canonical_url: 'https://www.bleepingcomputer.com/news/security/bad-evergreen-cve',
    kind: 'evergreen',
    category: 'ia',
    headline: 'Vulnerabilidad CVE-2026-5555 y hackeo ransomware activo',
    summary_beats: ['Ataque de ransomware con brecha de datos.', 'Explotación activa zero-day.', 'Parche urgente.'],
    takeaway: 'Quédate con esto: nunca debe salir en curiosidades.',
    source_name: 'BleepingComputer',
    published_at: '2026-12-29',
  }),
  normalizeArticleRecord({
    id: 'cur-corrupt-politics-election',
    canonical_url: 'https://www.bbc.com/news/politics/election-poll-2026',
    kind: 'evergreen',
    category: 'politica',
    politics_type: 'elecciones',
    headline: 'Encuesta electoral tras la campaña electoral en España',
    summary_beats: ['Sondeo de elecciones generales.', 'Pacto de gobierno entre partidos.', 'Voto por correo récord.'],
    takeaway: 'Quédate con esto: actualidad política prohibida en curiosidades.',
    source_name: 'BBC News — Politics',
    published_at: '2026-12-29',
  }),
];

// 1a) Modo curiosidades: SOLO cur-historia-mapas y cur-ciencia-tardigrados (0 noticias, 0 noticias viejas, 0 hackeos, 0 elecciones, 0 hidden_major_stories)
const curAll = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'curiosidades' }),
  { now: fixedNow }
);
assert.equal(curAll.feedMeta.content_mode, 'curiosidades');
assert.deepEqual(curAll.ordered.map((x) => x.id).sort(), ['cur-ciencia-tardigrados', 'cur-historia-mapas']);
assert.ok(curAll.ordered.every((it) => it.kind === 'evergreen' && it.content_type === 'curiosidad'));
assert.equal(curAll.feedMeta.hidden_major_count, 0);
assert.deepEqual(curAll.feedMeta.hidden_major_stories, []);

// 1b) Modo curiosidades respetando Elegir feed (historia=100, ciencia=0, ia=0): ciencia al 0 % NO sale, y ia major al 0 % NO genera hidden_major_stories!
const curHistOnly = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'curiosidades', weights: JSON.stringify({ historia: 100 }) }),
  { now: fixedNow }
);
assert.deepEqual(curHistOnly.ordered.map((x) => x.id), ['cur-historia-mapas']);
assert.equal(curHistOnly.feedMeta.hidden_major_count, 0);
assert.deepEqual(curHistOnly.feedMeta.hidden_major_stories, []);

// 1c) Modo nuevas diarias: SOLO news-ia-yesterday-major (0 curiosidades, 0 noticias viejas)
const nuevasDiarias = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'nuevas', news_range: 'diarias' }),
  { now: fixedNow }
);
assert.deepEqual(nuevasDiarias.ordered.map((x) => x.id), ['news-ia-yesterday-major']);
assert.ok(nuevasDiarias.ordered.every((it) => it.kind === 'news' && it.content_type === 'noticia'));

// 1d) Modo todas: devuelve archivo completo fechado (noticias + curiosidades) respetando weights
const todasHist = rankAndFilterArticles(
  pool,
  new URLSearchParams({ content_mode: 'todas', weights: JSON.stringify({ historia: 100 }) }),
  { now: fixedNow }
);
assert.deepEqual(todasHist.ordered.map((x) => x.id).sort(), ['cur-historia-mapas', 'news-historia-old-2025']);

// 2) Stage 1 D1 query en /api/feed para curiosidades (usa kind='evergreen' AND content_type='curiosidad', sin 503 ni blobs)
const seenSql = [];
const dbRows = pool.map((item) => ({
  ...item,
  summary_beats: JSON.stringify(item.summary_beats || []),
  tags: JSON.stringify(item.tags || []),
  hotspots: '[]',
  politics_data: item.politics ? JSON.stringify(item.politics) : null,
  politics_type_fast: item.politics_type || '',
  explainer_data: JSON.stringify({ version: 3, format: 'diagram-2d', scenes: [{ id: 'sc1', voice_text: 'Uno.' }, { id: 'sc2', voice_text: 'Dos.' }, { id: 'sc3', voice_text: 'Tres.' }] }),
  study_data: JSON.stringify({ version: 1, summary_sentences: ['Uno.', 'Dos.'], flashcards: [{ id: 'f1', front: 'Q', back: 'A' }] }),
  is_breakthrough: item.is_breakthrough ? 1 : 0,
  has_explainer: 1,
}));
const mockDb = {
  prepare(sql) {
    seenSql.push(sql);
    let boundArgs = [];
    const stmt = {
      bind(...args) { boundArgs = args; return stmt; },
      async first() {
        if (sql.includes('voice_library_cache')) return { ok: 1 };
        if (sql.includes('COUNT(*) AS cnt')) return { cnt: 0 };
        return null;
      },
      async all() {
        if (sql.includes("kind = 'evergreen'") && sql.includes("content_type = 'curiosidad'")) {
          return { results: dbRows.filter((r) => r.kind === 'evergreen' && r.content_type === 'curiosidad') };
        }
        if (sql.includes("kind = 'news'") && sql.includes("content_type = 'noticia'")) {
          return { results: dbRows.filter((r) => r.kind === 'news' && r.content_type === 'noticia') };
        }
        if (sql.includes('FROM articles WHERE id IN')) {
          const s = new Set(boundArgs);
          return { results: dbRows.filter((r) => s.has(r.id)) };
        }
        if (sql.includes('FROM articles') && sql.includes('WHERE has_explainer = 1')) {
          return { results: dbRows };
        }
        return { results: [] };
      },
      async run() { return { meta: { changes: 1 } }; },
    };
    return stmt;
  },
  async batch() { return []; },
};

const feedCurResp = await worker.fetch(
  new Request('https://swipe.test/api/feed?content_mode=curiosidades&weights=' + encodeURIComponent(JSON.stringify({ historia: 100 }))),
  { DB: mockDb, ASSETS: null },
  { waitUntil() {} }
);
assert.equal(feedCurResp.status, 200);
const feedCurJson = await feedCurResp.json();
assert.equal(feedCurJson.feed_meta.content_mode, 'curiosidades');
assert.equal(feedCurJson.feed_meta.hidden_major_count, 0);
assert.deepEqual(feedCurJson.feed_meta.hidden_major_stories, []);
assert.deepEqual(feedCurJson.items.map((x) => x.id), ['cur-historia-mapas']);
assert.ok(seenSql.some((q) => q.includes("WHERE has_explainer = 1 AND kind = 'evergreen' AND content_type = 'curiosidad'")));

// 3) Proxy /api/real-photo acepta image/webp Y octet-stream con firma WebP (blog.google / storage.googleapis.com) y rechaza SVG con 415
const fakeWebpBytes = new Uint8Array(512);
fakeWebpBytes.set([0x52, 0x49, 0x46, 0x46, 0x00, 0x02, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0); // RIFF....WEBP
assert.equal(sniffRealPhotoContentType(fakeWebpBytes), 'image/webp');

const origFetch = globalThis.fetch;
try {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('blog.google/hero.webp')) {
      return new Response(fakeWebpBytes, { status: 200, headers: { 'Content-Type': 'image/webp' } });
    }
    if (u.includes('storage.googleapis.com/blog-webp-octet.webp')) {
      return new Response(fakeWebpBytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    if (u.includes('blog.google/bad-svg.png')) {
      return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>'.repeat(20), {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const rWebp = await worker.fetch(
    new Request('https://swipe.test/api/real-photo?u=' + encodeURIComponent('https://blog.google/hero.webp')),
    { DB: null, ASSETS: null },
    { waitUntil() {} }
  );
  assert.equal(rWebp.status, 200);
  assert.equal(rWebp.headers.get('Content-Type'), 'image/webp');

  const rOctetWebp = await worker.fetch(
    new Request('https://swipe.test/api/real-photo?u=' + encodeURIComponent('https://storage.googleapis.com/blog-webp-octet.webp')),
    { DB: null, ASSETS: null },
    { waitUntil() {} }
  );
  assert.equal(rOctetWebp.status, 200);
  assert.equal(rOctetWebp.headers.get('Content-Type'), 'image/webp');

  const rSvg = await worker.fetch(
    new Request('https://swipe.test/api/real-photo?u=' + encodeURIComponent('https://blog.google/bad-svg.png')),
    { DB: null, ASSETS: null },
    { waitUntil() {} }
  );
  assert.equal(rSvg.status, 415);

  // 4) POST /api/cron/run?curiosities_only=1 genera curiosidades verificadas Tier 1-2 con fuente/enlace y 0 noticias
  const insertedArticles = [];
  const cronDb = {
    prepare(sql) {
      let boundArgs = [];
      const stmt = {
        bind(...args) { boundArgs = args; return stmt; },
        async first() {
          if (sql.includes('voice_library_cache')) return { ok: 1 };
          if (sql.includes('COUNT(*) AS cnt')) return { cnt: 0 };
          return null;
        },
        async all() { return { results: [] }; },
        async run() {
          if (sql.includes('INSERT OR IGNORE INTO articles')) {
            insertedArticles.push({
              id: boundArgs[0],
              canonical_url: boundArgs[1],
              kind: boundArgs[3],
              content_type: boundArgs[4],
              category: boundArgs[5],
              headline: boundArgs[7],
              source_name: boundArgs[11],
              source_url: boundArgs[12],
            });
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
    async batch() { return []; },
  };
  const cronAssets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === '/config/sources.json') {
        return new Response(JSON.stringify({
          sources: [
            {
              id: 'smithsonian-history',
              name: 'Smithsonian Magazine — History',
              category: 'historia',
              content_kind: 'evergreen',
              source_tier: 1,
              rss_url: 'https://www.smithsonianmag.com/rss/history/',
              enabled: true,
            },
            {
              id: 'tier3-skip',
              name: 'Tier 3 Skip',
              category: 'estudios',
              content_kind: 'evergreen',
              source_tier: 3,
              rss_url: 'https://tier3.example/rss',
              enabled: true,
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    },
  };
  const cronAi = {
    async run() {
      return {
        response: JSON.stringify({
          pass_quality: true,
          headline: 'Por qué los mapas medievales orientaban el este arriba',
          summary_beats: [
            'En la Edad Media europea, los mapas T-O situaban el este en la parte superior.',
            'De esa convención cartográfica nace literalmente el verbo orientarse.',
            'La brújula magnética consolidó después el norte arriba en las cartas náuticas.',
          ],
          takeaway: 'Quédate con esto: orientarse significa literalmente mirar hacia Oriente.',
          voice_script: 'En la Edad Media europea los mapas situaban el este arriba y de ahí nació el verbo orientarse.',
          tags: ['historia', 'mapas', 'cartografia'],
          explainer_scenes: [
            { id: 'sc1', role: 'hook', duration: 3.8, diagram_type: 'dato-clave', is_qualitative: false, badge: 'Curiosidad', title: 'El este arriba', teaches_visually: 'Muestra orientación medieval', voice_text: 'En la Edad Media los mapas ponían el este en la parte superior.', trigger_word: 'este', focus_id: 'e1', callout: 'Origen de orientarse', elements: [{ id: 'e1', label: 'Mapas medievales', value: 'Este arriba', num: null, detail: 'Cartografía T-O.', group: 'left', logo: '', cue_word: 'este' }], links: [] },
            { id: 'sc2', role: 'build', duration: 3.8, diagram_type: 'antes-despues-visual', is_qualitative: true, badge: 'Cambio', title: 'Brújula hacia el norte', teaches_visually: 'Compara este vs norte', voice_text: 'Con la expansión de la brújula el norte pasó a ocupar la parte superior.', trigger_word: 'norte', focus_id: 'e2', callout: 'Siglos XIII-XV', elements: [{ id: 'e1', label: 'Antes', value: 'Este', num: null, detail: 'Tradición medieval.', group: 'left', logo: '', cue_word: 'antes' }, { id: 'e2', label: 'Después', value: 'Norte', num: null, detail: 'Navegación magnética.', group: 'right', logo: '', cue_word: 'norte' }], links: [] },
            { id: 'sc3', role: 'closing', duration: 3.8, diagram_type: 'cierre', is_qualitative: true, badge: 'Quédate con esto', title: 'Origen de orientarse', teaches_visually: 'Cierre etimológico', voice_text: 'Quédate con esto: orientarse viene literalmente de buscar Oriente en el mapa.', trigger_word: 'Oriente', focus_id: 'e3', callout: 'Fuente: Smithsonian', elements: [{ id: 'e3', label: 'Orientarse', value: 'Oriente', num: null, detail: 'Raíz histórica real.', group: 'right', logo: '', cue_word: 'Oriente' }], links: [] },
          ],
          summary_sentences: ['Los mapas medievales ponían el este arriba.', 'De ahí procede el verbo orientarse.', 'La brújula consolidó el norte arriba.'],
          simple_summary: ['Antes los mapas miraban al este.', 'Por eso decimos orientarse.', 'La brújula cambió el mapa al norte.'],
          flashcards: [
            { id: 'fc1', tag: 'Historia', front: '¿Qué punto cardinal iba arriba en muchos mapas medievales?', back: 'El este (Oriente).' },
            { id: 'fc2', tag: 'Idioma', front: '¿De dónde viene la palabra orientarse?', back: 'De buscar Oriente (el este) en los mapas antiguos.' },
            { id: 'fc3', tag: 'Navegación', front: '¿Qué instrumento impulsó poner el norte arriba?', back: 'La brújula magnética en las cartas náuticas.' },
          ],
        }),
      };
    },
  };

  globalThis.fetch = async (url) => {
    if (String(url).includes('smithsonianmag.com')) {
      return new Response(
        `<rss version="2.0"><channel><title>Smithsonian</title>
          <item>
            <title>Why medieval European maps placed east at the top</title>
            <link>https://www.smithsonianmag.com/history/why-medieval-maps-placed-east-at-top</link>
            <description>Historical cartography study explaining medieval mappae mundi and the etymology of orienting.</description>
            <pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate>
          </item>
        </channel></rss>`,
        { status: 200, headers: { 'Content-Type': 'application/xml' } }
      );
    }
    return new Response('Not found', { status: 404 });
  };

  const cronResp = await worker.fetch(
    new Request('https://swipe.test/api/cron/run?curiosities_only=1', { method: 'POST' }),
    { DB: cronDb, ASSETS: cronAssets, AI: cronAi },
    { waitUntil() {} }
  );
  assert.equal(cronResp.status, 200);
  const cronJson = await cronResp.json();
  assert.equal(cronJson.curiosities_only, true);
  assert.equal(cronJson.news_added_count, 0);
  assert.equal(cronJson.curiosities_added_count, 1);
  assert.deepEqual(cronJson.curiosities_by_category, { historia: 1 });
  assert.equal(cronJson.curiosities_added.length, 1);
  assert.equal(cronJson.curiosities_added[0].source_name, 'Smithsonian Magazine — History');
  assert.equal(cronJson.curiosities_added[0].source_url, 'https://www.smithsonianmag.com/history/why-medieval-maps-placed-east-at-top');
  assert.equal(insertedArticles.length, 1);
  assert.equal(insertedArticles[0].kind, 'evergreen');
  assert.equal(insertedArticles[0].content_type, 'curiosidad');
} finally {
  globalThis.fetch = origFetch;
}

assert.equal(isDisallowedInCuriosities({ raw_title: 'CVE-2026-1234 hackeo crítico', excerpt: 'Brecha de datos' }).disallowed, true);
assert.equal(isEvergreenCuriosityCandidate({
  raw_title: 'How medieval maps worked',
  excerpt: 'Historical cartography explained',
  canonical_url: 'https://www.smithsonianmag.com/history/maps',
  source_name: 'Smithsonian',
  content_kind: 'evergreen',
  source_tier: 1,
}), true);

console.log('WORKER_CURIOSITIES_V145_OK');
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module", "-e", script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=25,
        )
        self.assertEqual(proc.returncode, 0, msg=f"Fallo en prueba ESM v14.5 curiosidades/webp:\n{proc.stderr}\n{proc.stdout}")
        self.assertIn("WORKER_CURIOSITIES_V145_OK", proc.stdout)


class TestDiariasReliabilityCategoryDedupAndRetry(unittest.TestCase):
    def test_category_reclassification_prevents_salud_in_deporte_and_space_in_ia(self) -> None:
        # Salud desde ScienceDaily Fitness NO debe acabar en deporte
        self.assertEqual(
            fp.classify_entry_category(
                "Clinical trial shows new diabetes drug reduces cardiovascular mortality in patients",
                "Randomized medicine study published on public health impact in hospitals.",
                "deporte",
            ),
            "salud",
        )
        # Deporte real sigue en deporte
        self.assertEqual(
            fp.classify_entry_category(
                "Real Madrid wins Champions League match after late goal at the stadium",
                "Coach praises football team performance in tournament.",
                "deporte",
            ),
            "deporte",
        )
        # Ciencia espacial desde Ars Technica / MIT Tech Review NO debe acabar en ia
        self.assertEqual(
            fp.classify_entry_category(
                "NASA James Webb telescope observes exoplanet atmosphere in distant galaxy",
                "Astronomers analyze cosmic infrared spectra from the space mission.",
                "ia",
            ),
            "ciencia",
        )
        # IA real sobre satélites/espacio sigue en ia
        self.assertEqual(
            fp.classify_entry_category(
                "New AI neural network model trained by NASA detects exoplanets faster",
                "Machine learning algorithm speeds up data processing.",
                "ia",
            ),
            "ia",
        )

    def test_war_and_major_politics_score_high_and_no_visible_breakthrough_tags(self) -> None:
        ref_now = datetime(2027, 1, 2, 12, 0, tzinfo=timezone.utc)
        war_entry = {
            "raw_title": "US and Israel launch major airstrikes against military targets in Iran",
            "excerpt": "International leaders convene emergency diplomatic summit amid escalating armed conflict and missile alerts.",
            "canonical_url": "https://www.bbc.com/news/world-middle-east-2027-01-01",
            "source_name": "BBC News — World",
            "category": "politica",
            "politics_type": "internacional",
            "published_at": "2027-01-01",
        }
        war_imp = fp.compute_editorial_importance(war_entry, {"source_tier": 1}, reference_now=ref_now)
        self.assertGreaterEqual(war_imp["importance_score"], fp.IMPORTANCE_MAJOR_THRESHOLD)
        self.assertEqual(war_imp["importance_tier"], "major")

        impeach_entry = {
            "raw_title": "Parliament votes to open impeachment inquiry amid national crisis",
            "excerpt": "Historic institutional vote affects millions of citizens and triggers emergency debate.",
            "canonical_url": "https://elpais.com/internacional/2027-01-01/impeachment.html",
            "source_name": "El País",
            "category": "politica",
            "politics_type": "instituciones",
            "published_at": "2027-01-01",
        }
        imp_imp = fp.compute_editorial_importance(impeach_entry, {"source_tier": 1}, reference_now=ref_now)
        self.assertGreaterEqual(imp_imp["importance_score"], fp.IMPORTANCE_MAJOR_THRESHOLD)

        # Tags visibles nunca incluyen "nuevo-de-verdad" ni "breakthrough"
        tags = fp._sanitize_tags(["nuevo de verdad", "nuevo-de-verdad", "breakthrough", "ciencia", "nasa"], "ciencia")
        self.assertEqual(tags, ["ciencia", "nasa"])

    def test_deduplicate_batch_and_select_balanced_reject_similar_titles_and_reallocate(self) -> None:
        items = [
            {
                "canonical_url": "https://a.example/story-1",
                "headline": "European banks hit by major ransomware cyberattack targeting payment systems",
                "raw_title": "European banks hit by major ransomware cyberattack targeting payment systems",
                "category": "ia",
                "published_at": "2027-01-01",
                "importance_score": 92,
            },
            {
                "canonical_url": "https://b.example/story-1-mirror",
                "headline": "European banks hit by major ransomware cyberattack targeting payment system",
                "raw_title": "European banks hit by major ransomware cyberattack targeting payment system",
                "category": "ia",
                "published_at": "2027-01-01",
                "importance_score": 90,
            },
            {
                "canonical_url": "https://c.example/story-2",
                "headline": "NASA James Webb detects water vapor on rocky exoplanet orbit",
                "raw_title": "NASA James Webb detects water vapor on rocky exoplanet orbit",
                "category": "ciencia",
                "published_at": "2027-01-01",
                "importance_score": 82,
            },
        ]
        deduped = fp.deduplicate_batch(items)
        self.assertEqual(len(deduped), 2)

        picked = fp.select_balanced_candidates(items, max_count=5, breakthrough_slots=2, spain_yesterday="2027-01-01")
        # Sin relleno repetido ni duplicado similar
        self.assertEqual(len(picked), 2)
        self.assertEqual({p["canonical_url"] for p in picked}, {"https://a.example/story-1", "https://c.example/story-2"})

    def test_diarias_under_10_triggers_retry_window_preserving_dates_and_logs_gmail_alert(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            sources_path = root / "sources.json"
            data_dir = root / "data"
            sources_path.write_text(
                json.dumps(
                    {
                        "sources": [
                            {
                                "id": "bbc-world",
                                "name": "BBC News — World",
                                "category": "politica",
                                "politics_type": "internacional",
                                "bias": "centro",
                                "content_kind": "news",
                                "source_tier": 1,
                                "rss_url": "https://example.org/bbc-world.xml",
                                "priority": 90,
                            },
                            {
                                "id": "dark-reading-future",
                                "name": "Dark Reading",
                                "category": "ia",
                                "content_kind": "news",
                                "source_tier": 2,
                                "rss_url": "https://example.org/dark-reading.xml",
                                "priority": 80,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )

            feeds = {
                "https://example.org/bbc-world.xml": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>BBC World</title>
                  <item>
                    <title>Summit opens in Geneva on global energy treaty for 2027</title>
                    <link>https://example.org/2027/01/geneva-energy</link>
                    <description>Ministers discuss binding grid targets and trade rules.</description>
                    <pubDate>Fri, 01 Jan 2027 10:00:00 GMT</pubDate>
                  </item>
                  <item>
                    <title>European Parliament advances digital transparency bill</title>
                    <link>https://example.org/2026/12/eu-transparency</link>
                    <description>Lawmakers agree on reporting timeline across member states.</description>
                    <pubDate>Thu, 31 Dec 2026 11:00:00 GMT</pubDate>
                  </item>
                  <item>
                    <title>Regional rail consortium expands electric cargo corridors</title>
                    <link>https://example.org/2026/12/rail-cargo</link>
                    <description>Public investment modernizes cross-border freight lines.</description>
                    <pubDate>Wed, 30 Dec 2026 09:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
                "https://example.org/dark-reading.xml": b"""<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Dark Reading</title>
                  <item>
                    <title>[VIRTUAL EVENT] Future cybersecurity webinar schedule</title>
                    <link>https://example.org/2027/02/future-webinar</link>
                    <description>Scheduled future event that must be ignored by Diarias.</description>
                    <pubDate>Tue, 09 Feb 2027 16:00:00 GMT</pubDate>
                  </item>
                </channel></rss>""",
            }

            with mock.patch.dict(os.environ, {}, clear=True):
                res = fp.run_pipeline(
                    sources_path=sources_path,
                    feed_path=data_dir / "feed.json",
                    seed_paths=(),
                    index_path=data_dir / "index.json",
                    blocks_dir=data_dir / "blocks",
                    status_path=data_dir / "status.json",
                    max_new=20,
                    max_per_source=5,
                    reference_now=datetime(2027, 1, 2, 12, 0, tzinfo=timezone.utc),
                    fetch_fn=lambda url, timeout: feeds[url],
                    summarize_fn=fp.mock_summarize_for_dry_run,
                    request_delay=0.0,
                )

            self.assertEqual(res["spain_today"], "2027-01-02")
            self.assertEqual(res["spain_yesterday"], "2027-01-01")
            self.assertTrue(res["diarias_retry_triggered"])
            self.assertGreaterEqual(res["diarias_retry_added_count"], 2)
            self.assertEqual(res["alert_status"], "skipped_no_smtp_secret")
            self.assertIn("2027-01-01", res["diarias_root_cause"])

            # Verifica que se preservan fechas originales (30 y 31 dic) y se ignora el evento futuro de febrero
            pub_dates = sorted(it["published_at"] for it in res["new_items"])
            self.assertIn("2027-01-01", pub_dates)
            self.assertIn("2026-12-31", pub_dates)
            self.assertIn("2026-12-30", pub_dates)
            self.assertNotIn("2027-02-09", pub_dates)


if __name__ == "__main__":
    unittest.main()
