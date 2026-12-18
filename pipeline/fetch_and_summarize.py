#!/usr/bin/env python3
"""Swipe — Pipeline diario de ingesta RSS/Atom, deduplicación y resumen con Gemini.

Usa únicamente la librería estándar de Python 3 (cero dependencias externas).
- Lee fuentes RSS/Atom desde `config/sources.json`.
- Descarga entradas recientes con timeout y tolerancia a fallos por fuente.
- Deduplica contra `data/feed.json` (respaldo `data/seed-items.json`) y Supabase
  mediante `canonical_url` normalizada (sin `utm_*`), `title_hash` y similitud de titular.
- Resume en español con la API REST de Google Gemini (`GEMINI_API_KEY` solo en entorno).
- Sube nuevas piezas a Supabase (`news_items`, `on_conflict=canonical_url`) si están
  configuradas `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`.
- Actualiza `data/feed.json` de forma atómica conservando las últimas ~60 piezas.
- Si fallan las fuentes o Gemini, mantiene intacto el contenido previo.
- Incluye modo `--dry-run` 100% offline para pruebas sin red ni claves.
"""

from __future__ import annotations

import argparse
import difflib
import email.utils
import hashlib
import html
import json
import logging
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

# ---------------------------------------------------------------------------
# Configuración y constantes
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCES_PATH = REPO_ROOT / "config" / "sources.json"
DEFAULT_FEED_PATH = REPO_ROOT / "data" / "feed.json"
DEFAULT_SEED_PATH = REPO_ROOT / "data" / "seed-items.json"

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

DEFAULT_TIMEOUT_SECONDS = 15
DEFAULT_MAX_FEED_ITEMS = 60
DEFAULT_MAX_NEW_ITEMS = 12
DEFAULT_MAX_PER_SOURCE = 3
DEFAULT_GEMINI_DELAY_SECONDS = 4.0
DEFAULT_TITLE_SIMILARITY_THRESHOLD = 0.82

USER_AGENT = "SwipeNewsBot/1.0 (+https://github.com/swipe-app; RSS/Atom Reader)"

CATEGORY_LABELS: dict[str, str] = {
    "ia": "IA",
    "tecnologia": "Tecnología",
    "salud": "Salud",
    "habitos": "Hábitos",
    "desarrollo": "Desarrollo personal",
    "estudios": "Estudios",
}

TRACKING_QUERY_PARAMS = frozenset(
    {
        "fbclid",
        "gclid",
        "dclid",
        "gbraid",
        "wbraid",
        "msclkid",
        "mc_cid",
        "mc_eid",
        "igshid",
        "ref",
        "ref_src",
        "ref_url",
        "si",
        "s",
        "ocid",
        "ncid",
        "cmpid",
        "rss",
        "source",
        "spm",
        "yclid",
    }
)

TITLE_STOPWORDS = frozenset(
    {
        "a",
        "al",
        "and",
        "con",
        "de",
        "del",
        "el",
        "en",
        "for",
        "in",
        "la",
        "las",
        "los",
        "of",
        "on",
        "para",
        "por",
        "que",
        "the",
        "to",
        "un",
        "una",
        "with",
        "y",
    }
)

logger = logging.getLogger("swipe.pipeline")


# ---------------------------------------------------------------------------
# Normalización de URLs, titulares y deduplicación
# ---------------------------------------------------------------------------


def normalize_url(url: str) -> str:
    """Normaliza una URL eliminando parámetros de rastreo (`utm_*`, etc.),
    fragmentos, puertos por defecto y barras finales sobrantes.
    """
    raw = (url or "").strip()
    if not raw:
        return ""

    parsed = urllib.parse.urlsplit(raw)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return ""

    hostname = (parsed.hostname or "").lower()
    if not hostname:
        return ""

    try:
        port = parsed.port
    except ValueError:
        port = None

    if port and not ((scheme == "http" and port == 80) or (scheme == "https" and port == 443)):
        netloc = f"{hostname}:{port}"
    else:
        netloc = hostname

    path = re.sub(r"/{2,}", "/", parsed.path or "/")
    if path != "/" and path.endswith("/"):
        path = path.rstrip("/")

    filtered_query: list[tuple[str, str]] = []
    for key, value in urllib.parse.parse_qsl(parsed.query, keep_blank_values=False):
        lower_key = key.lower()
        if lower_key.startswith("utm_") or lower_key in TRACKING_QUERY_PARAMS:
            continue
        filtered_query.append((key, value))

    filtered_query.sort(key=lambda pair: (pair[0].lower(), pair[1]))
    query = urllib.parse.urlencode(filtered_query, doseq=True)

    return urllib.parse.urlunsplit((scheme, netloc, path, query, ""))


def normalize_title(title: str) -> str:
    """Devuelve una versión normalizada del titular (sin acentos ni puntuación)."""
    text = html.unescape(title or "").strip().lower()
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def compute_title_hash(title: str) -> str:
    """Hash SHA-256 estable (32 hex) del titular normalizado para deduplicación."""
    normalized = normalize_title(title)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:32]


def are_titles_similar(
    title_a: str,
    title_b: str,
    threshold: float = DEFAULT_TITLE_SIMILARITY_THRESHOLD,
) -> bool:
    """Comprueba si dos titulares son equivalentes o muy parecidos."""
    norm_a = normalize_title(title_a)
    norm_b = normalize_title(title_b)
    if not norm_a or not norm_b:
        return False
    if norm_a == norm_b:
        return True

    seq_ratio = difflib.SequenceMatcher(None, norm_a, norm_b).ratio()
    if seq_ratio >= threshold:
        return True

    tokens_a = {tok for tok in norm_a.split() if len(tok) > 2 and tok not in TITLE_STOPWORDS}
    tokens_b = {tok for tok in norm_b.split() if len(tok) > 2 and tok not in TITLE_STOPWORDS}
    if len(tokens_a) >= 4 and len(tokens_b) >= 4:
        jaccard = len(tokens_a & tokens_b) / len(tokens_a | tokens_b)
        if jaccard >= 0.72:
            return True

    return False


def build_item_id(canonical_url: str, headline: str) -> str:
    """Construye un identificador slug único y estable a partir del titular y URL."""
    slug_base = normalize_title(headline).replace(" ", "-")
    slug_base = re.sub(r"-{2,}", "-", slug_base).strip("-")[:48] or "pieza"
    url_hash = hashlib.sha256(canonical_url.encode("utf-8")).hexdigest()[:8]
    return f"{slug_base}-{url_hash}"


def strip_html(raw_text: str, max_chars: int = 1600) -> str:
    """Elimina etiquetas HTML y limpia espacios en blanco."""
    if not raw_text:
        return ""
    text = html.unescape(raw_text)
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_chars:
        text = text[:max_chars].rsplit(" ", 1)[0].strip() + "..."
    return text


def parse_publication_date(raw_date: str | None) -> str:
    """Convierte fechas RSS (RFC 2822) o Atom (ISO-8601) a formato YYYY-MM-DD (UTC)."""
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if not raw_date:
        return today_utc

    cleaned = raw_date.strip()
    if not cleaned:
        return today_utc

    # Intento 1: ISO-8601 (Atom / dc:date / YYYY-MM-DD)
    iso_candidate = cleaned.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is not None:
            dt = dt.astimezone(timezone.utc)
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        pass

    # Intento 2: RFC 2822 (RSS pubDate)
    try:
        dt = email.utils.parsedate_to_datetime(cleaned)
        if dt is not None:
            if dt.tzinfo is not None:
                dt = dt.astimezone(timezone.utc)
            return dt.strftime("%Y-%m-%d")
    except (TypeError, ValueError):
        pass

    # Intento 3: prefijo YYYY-MM-DD
    match = re.search(r"(\d{4}-\d{2}-\d{2})", cleaned)
    if match:
        return match.group(1)

    return today_utc


# ---------------------------------------------------------------------------
# Parseo de feeds RSS y Atom
# ---------------------------------------------------------------------------


def _local_name(tag: str) -> str:
    """Devuelve el nombre local de una etiqueta XML sin el prefijo de namespace."""
    if "}" in tag:
        return tag.rsplit("}", 1)[1].lower()
    return tag.lower()


def _find_child_text(element: ET.Element, candidate_names: tuple[str, ...]) -> str:
    """Busca el primer subelemento cuyo nombre local coincida con candidate_names."""
    for name in candidate_names:
        for child in element:
            if _local_name(child.tag) == name:
                text = "".join(child.itertext()).strip()
                if text:
                    return text
    return ""


def _extract_atom_link(entry: ET.Element) -> str:
    """Extrae el mejor enlace de una entrada Atom (priorizando rel='alternate')."""
    fallback = ""
    for child in entry:
        if _local_name(child.tag) != "link":
            continue
        href = (child.attrib.get("href") or "".join(child.itertext())).strip()
        if not href:
            continue
        rel = (child.attrib.get("rel") or "alternate").lower()
        if rel == "alternate":
            return href
        if not fallback:
            fallback = href
    return fallback


def parse_feed_xml(xml_bytes: bytes, source: dict[str, Any]) -> list[dict[str, Any]]:
    """Parsea un documento XML RSS 2.0, RSS 1.0/RDF o Atom 1.0 en entradas normalizadas."""
    if not xml_bytes:
        return []

    try:
        # Eliminar posible BOM UTF-8
        cleaned_bytes = xml_bytes.lstrip(b"\xef\xbb\xbf").strip()
        root = ET.fromstring(cleaned_bytes)
    except ET.ParseError as exc:
        logger.warning("XML inválido en fuente %s: %s", source.get("name", "desconocida"), exc)
        return []

    root_name = _local_name(root.tag)
    entries: list[dict[str, Any]] = []
    source_name = str(source.get("name") or source.get("id") or "Fuente oficial").strip()
    category = str(source.get("category") or "tecnologia").strip().lower()
    if category not in CATEGORY_LABELS:
        category = "tecnologia"

    if root_name == "feed":
        # Atom 1.0
        for child in root:
            if _local_name(child.tag) != "entry":
                continue
            title = strip_html(_find_child_text(child, ("title",)), max_chars=240)
            link = _extract_atom_link(child)
            summary = strip_html(
                _find_child_text(child, ("summary", "content", "description")),
                max_chars=1600,
            )
            pub_raw = _find_child_text(child, ("published", "updated", "date"))
            canonical = normalize_url(link)
            if not title or not canonical:
                continue
            entries.append(
                {
                    "raw_title": title,
                    "title_hash": compute_title_hash(title),
                    "source_url": link.strip(),
                    "canonical_url": canonical,
                    "excerpt": summary,
                    "published_at": parse_publication_date(pub_raw),
                    "source_name": source_name,
                    "category": category,
                    "category_label": CATEGORY_LABELS[category],
                    "language": str(source.get("language") or "en").lower(),
                }
            )
    else:
        # RSS 2.0 (<rss><channel><item>) o RSS 1.0/RDF (<rdf:RDF><item>)
        item_elements: list[ET.Element] = []
        for elem in root.iter():
            if _local_name(elem.tag) == "item":
                item_elements.append(elem)

        for item in item_elements:
            title = strip_html(_find_child_text(item, ("title",)), max_chars=240)
            link = _find_child_text(item, ("link",))
            if not link:
                guid = _find_child_text(item, ("guid",))
                if guid.startswith(("http://", "https://")):
                    link = guid
            summary = strip_html(
                _find_child_text(item, ("encoded", "description", "summary", "content")),
                max_chars=1600,
            )
            pub_raw = _find_child_text(item, ("pubdate", "date", "published", "updated"))
            canonical = normalize_url(link)
            if not title or not canonical:
                continue
            entries.append(
                {
                    "raw_title": title,
                    "title_hash": compute_title_hash(title),
                    "source_url": link.strip(),
                    "canonical_url": canonical,
                    "excerpt": summary,
                    "published_at": parse_publication_date(pub_raw),
                    "source_name": source_name,
                    "category": category,
                    "category_label": CATEGORY_LABELS[category],
                    "language": str(source.get("language") or "en").lower(),
                }
            )

    return entries


# ---------------------------------------------------------------------------
# Carga y guardado de fuentes y feed
# ---------------------------------------------------------------------------


def load_sources(sources_path: Path) -> list[dict[str, Any]]:
    """Carga fuentes desde `config/sources.json` (acepta lista o {'sources': [...]})."""
    if not sources_path.exists():
        logger.warning("No se encontró el archivo de fuentes: %s", sources_path)
        return []

    try:
        raw = json.loads(sources_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.error("No se pudo leer %s: %s", sources_path, exc)
        return []

    if isinstance(raw, list):
        sources = raw
    elif isinstance(raw, dict) and isinstance(raw.get("sources"), list):
        sources = raw["sources"]
    else:
        logger.error("Formato inesperado en %s (se esperaba lista o {'sources': [...]})", sources_path)
        return []

    valid_sources = [
        src
        for src in sources
        if isinstance(src, dict) and src.get("rss_url") and src.get("enabled", True) is not False
    ]
    # Prioridad más alta primero (IA / Gemini / Google AI primero)
    valid_sources.sort(key=lambda s: float(s.get("priority", 0)), reverse=True)
    return valid_sources


def _extract_items_list(raw: Any) -> list[dict[str, Any]]:
    """Extrae la lista de noticias tanto de un array directo como de {'items': [...]}."""
    if isinstance(raw, list):
        return [item for item in raw if isinstance(item, dict)]
    if isinstance(raw, dict) and isinstance(raw.get("items"), list):
        return [item for item in raw["items"] if isinstance(item, dict)]
    return []


def hydrate_existing_item(item: dict[str, Any]) -> dict[str, Any] | None:
    """Asegura que un elemento heredado (p. ej. de seed-items.json) tenga campos normalizados."""
    canonical = normalize_url(str(item.get("canonical_url") or item.get("source_url") or ""))
    headline = str(item.get("headline") or "").strip()
    if not canonical or not headline:
        return None

    category = str(item.get("category") or "tecnologia").strip().lower()
    if category not in CATEGORY_LABELS:
        category = "tecnologia"

    beats = item.get("summary_beats")
    if not isinstance(beats, list):
        beats = []
    clean_beats = [str(b).strip() for b in beats if str(b).strip()]

    tags = item.get("tags")
    if not isinstance(tags, list):
        tags = []
    clean_tags = _sanitize_tags(tags, category)

    hydrated = {
        "id": str(item.get("id") or build_item_id(canonical, headline)).strip(),
        "canonical_url": canonical,
        "title_hash": str(item.get("title_hash") or compute_title_hash(headline)).strip(),
        "category": category,
        "category_label": str(item.get("category_label") or CATEGORY_LABELS[category]).strip(),
        "headline": headline,
        "summary_beats": clean_beats,
        "takeaway": str(item.get("takeaway") or "").strip(),
        "source_name": str(item.get("source_name") or "Fuente verificada").strip(),
        "source_url": str(item.get("source_url") or canonical).strip(),
        "published_at": parse_publication_date(str(item.get("published_at") or "")),
        "tags": clean_tags,
        "created_at": str(
            item.get("created_at") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        ),
    }
    return hydrated


def load_existing_feed(feed_path: Path, seed_path: Path | None = None) -> list[dict[str, Any]]:
    """Carga el histórico desde `data/feed.json`, o desde `data/seed-items.json` si aún no existe."""
    for candidate in (feed_path, seed_path):
        if candidate is None or not candidate.exists():
            continue
        try:
            raw = json.loads(candidate.read_text(encoding="utf-8"))
            items = _extract_items_list(raw)
            hydrated = [h for item in items if (h := hydrate_existing_item(item)) is not None]
            if hydrated:
                logger.info("Cargadas %d piezas existentes desde %s", len(hydrated), candidate)
                return hydrated
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer %s: %s", candidate, exc)
    return []


def save_feed_atomic(feed_path: Path, items: list[dict[str, Any]]) -> None:
    """Guarda `data/feed.json` de forma atómica para evitar archivos corruptos."""
    feed_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "item_count": len(items),
        "items": items,
    }
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"

    fd, tmp_name = tempfile.mkstemp(
        prefix=".feed_", suffix=".tmp", dir=str(feed_path.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(serialized)
        os.replace(tmp_name, feed_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


# ---------------------------------------------------------------------------
# Validación de esquema de salida
# ---------------------------------------------------------------------------


def _sanitize_tags(tags: Any, category: str) -> list[str]:
    """Limpia y normaliza etiquetas (minúsculas, sin #, sin duplicados, máx 5)."""
    result: list[str] = []
    seen: set[str] = set()
    if isinstance(tags, list):
        for raw_tag in tags:
            cleaned = normalize_title(str(raw_tag).lstrip("#")).replace(" ", "-")
            cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")[:28]
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                result.append(cleaned)
            if len(result) >= 5:
                break
    if not result:
        result.append(category)
    return result


def validate_news_item(item: dict[str, Any]) -> tuple[bool, list[str]]:
    """Valida que una pieza generada cumpla el contrato de Swipe."""
    errors: list[str] = []
    required_str_fields = (
        "id",
        "canonical_url",
        "title_hash",
        "category",
        "category_label",
        "headline",
        "takeaway",
        "source_name",
        "source_url",
        "published_at",
    )
    for field in required_str_fields:
        val = item.get(field)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"Campo requerido ausente o vacío: {field}")

    if item.get("category") not in CATEGORY_LABELS:
        errors.append(f"Categoría inválida: {item.get('category')}")

    for url_field in ("canonical_url", "source_url"):
        url_val = str(item.get(url_field) or "")
        if not url_val.startswith(("http://", "https://")):
            errors.append(f"URL inválida en {url_field}: {url_val}")

    headline = str(item.get("headline") or "").strip()
    if len(headline) > 110:
        errors.append(f"Titular demasiado largo ({len(headline)} caracteres)")

    beats = item.get("summary_beats")
    if not isinstance(beats, list) or not (3 <= len(beats) <= 4):
        errors.append("summary_beats debe ser una lista de 3 a 4 frases")
    elif any(not isinstance(b, str) or len(b.strip()) < 10 for b in beats):
        errors.append("Cada frase de summary_beats debe tener al menos 10 caracteres")

    tags = item.get("tags")
    if not isinstance(tags, list) or not tags or not all(isinstance(t, str) and t.strip() for t in tags):
        errors.append("tags debe ser una lista no vacía de textos")

    pub = str(item.get("published_at") or "")
    if not re.match(r"^\d{4}-\d{2}-\d{2}", pub):
        errors.append(f"published_at debe tener formato YYYY-MM-DD: {pub}")

    return (len(errors) == 0, errors)


# ---------------------------------------------------------------------------
# Deduplicación indexada
# ---------------------------------------------------------------------------


class DeduplicationIndex:
    """Índice en memoria para evitar duplicados por URL canónica, hash o similitud de titular."""

    def __init__(self, existing_items: list[dict[str, Any]] | None = None) -> None:
        self.canonical_urls: set[str] = set()
        self.title_hashes: set[str] = set()
        self.titles: list[str] = []
        if existing_items:
            for item in existing_items:
                self.add(
                    canonical_url=str(item.get("canonical_url") or ""),
                    title=str(item.get("headline") or ""),
                    title_hash=str(item.get("title_hash") or ""),
                )

    def add(self, canonical_url: str, title: str, title_hash: str = "") -> None:
        norm_url = normalize_url(canonical_url)
        if norm_url:
            self.canonical_urls.add(norm_url)
        if title_hash:
            self.title_hashes.add(title_hash)
        if title:
            self.title_hashes.add(compute_title_hash(title))
            self.titles.append(title)

    def is_duplicate(self, canonical_url: str, title: str, title_hash: str = "") -> bool:
        norm_url = normalize_url(canonical_url)
        if norm_url and norm_url in self.canonical_urls:
            return True
        computed_hash = title_hash or compute_title_hash(title)
        if computed_hash and computed_hash in self.title_hashes:
            return True
        for existing_title in self.titles:
            if are_titles_similar(title, existing_title):
                return True
        return False


# ---------------------------------------------------------------------------
# Red: descarga RSS/Atom, llamada REST a Gemini y upsert en Supabase
# ---------------------------------------------------------------------------


def fetch_url_bytes(url: str, timeout: int = DEFAULT_TIMEOUT_SECONDS) -> bytes:
    """Descarga el contenido binario de un feed RSS/Atom con cabeceras seguras."""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.read()


def _extract_json_object(text: str) -> dict[str, Any]:
    """Extrae un objeto JSON desde la respuesta de texto de Gemini (incluso si trae fences)."""
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if match:
            parsed = json.loads(match.group(0))
            if isinstance(parsed, dict):
                return parsed
    raise ValueError("La respuesta de Gemini no contiene un objeto JSON válido.")


def build_gemini_prompt(entry: dict[str, Any]) -> str:
    """Construye el prompt editorial en español para resumir una entrada RSS/Atom."""
    return (
        "Eres editor senior de Swipe, una app de noticias breves y útiles en español.\n"
        "Resume fielmente la siguiente noticia usando SOLO la información proporcionada "
        "(no inventes cifras, fechas ni afirmaciones que no estén en el texto).\n\n"
        f"Categoría: {entry['category_label']} ({entry['category']})\n"
        f"Fuente oficial: {entry['source_name']}\n"
        f"Titular original: {entry['raw_title']}\n"
        f"Extracto original: {entry['excerpt'] or '(sin extracto adicional)'}\n\n"
        "Devuelve EXCLUSIVAMENTE un JSON con estas claves exactas:\n"
        '- "headline": titular gancho claro y veraz en español (máximo 75 caracteres, sin comillas innecesarias).\n'
        '- "summary_beats": array de exactamente 3 o 4 frases cortas en español (máx 140 caracteres cada una) '
        "explicando: qué ocurrió, cómo funciona o en qué consiste, por qué importa y qué impacto práctico tiene.\n"
        '- "takeaway": 1 frase accionable que empiece por "Quédate con esto: ".\n'
        '- "tags": array de 3 a 5 etiquetas cortas en minúsculas sin # (ej. ["gemini", "ia", "productividad"]).'
    )


def summarize_with_gemini(
    entry: dict[str, Any],
    api_key: str,
    model: str = DEFAULT_GEMINI_MODEL,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any] | None:
    """Llama a la API REST de Google Gemini para generar el resumen estructurado en español."""
    if not api_key:
        logger.warning("GEMINI_API_KEY no configurada; se omite el resumen con IA.")
        return None

    endpoint = f"{GEMINI_API_BASE}/{urllib.parse.quote(model, safe='')}:generateContent"
    body = {
        "contents": [{"parts": [{"text": build_gemini_prompt(entry)}]}],
        "generationConfig": {
            "temperature": 0.35,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "headline": {"type": "STRING"},
                    "summary_beats": {
                        "type": "ARRAY",
                        "items": {"type": "STRING"},
                    },
                    "takeaway": {"type": "STRING"},
                    "tags": {
                        "type": "ARRAY",
                        "items": {"type": "STRING"},
                    },
                },
                "required": ["headline", "summary_beats", "takeaway", "tags"],
            },
        },
    }

    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=data,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    last_error: Exception | None = None
    for attempt in range(2):
        try:
            with urlopen_fn(req, timeout=timeout) as resp:
                raw_resp = resp.read().decode("utf-8")
            parsed_resp = json.loads(raw_resp)
            candidates = parsed_resp.get("candidates") or []
            if not candidates:
                raise ValueError("Gemini devolvió 0 candidatos.")
            parts = candidates[0].get("content", {}).get("parts", [])
            text_payload = "".join(str(p.get("text", "")) for p in parts)
            summary_obj = _extract_json_object(text_payload)
            return assemble_news_item(entry, summary_obj)
        except urllib.error.HTTPError as exc:
            last_error = exc
            if exc.code in (429, 500, 503) and attempt == 0:
                logger.warning("Gemini devolvió HTTP %d; reintentando en 3s...", exc.code)
                time.sleep(3)
                continue
            logger.warning("Error HTTP de Gemini (%d) al resumir '%s'", exc.code, entry["raw_title"])
            return None
        except (urllib.error.URLError, TimeoutError, ValueError, KeyError, json.JSONDecodeError) as exc:
            last_error = exc
            logger.warning("Error al resumir con Gemini '%s': %s", entry["raw_title"], exc)
            return None

    logger.warning("No se pudo resumir '%s' tras reintento: %s", entry["raw_title"], last_error)
    return None


def assemble_news_item(entry: dict[str, Any], summary_obj: dict[str, Any]) -> dict[str, Any] | None:
    """Combina metadatos de la entrada RSS/Atom con el JSON de Gemini y valida el resultado."""
    headline = str(summary_obj.get("headline") or "").strip().strip('"«»')
    if len(headline) > 85:
        headline = headline[:82].rsplit(" ", 1)[0].strip() + "..."

    raw_beats = summary_obj.get("summary_beats")
    beats = (
        [str(b).strip() for b in raw_beats if isinstance(b, str) and str(b).strip()][:4]
        if isinstance(raw_beats, list)
        else []
    )

    takeaway = str(summary_obj.get("takeaway") or "").strip()
    if takeaway and not takeaway.lower().startswith("quédate con esto:"):
        takeaway = f"Quédate con esto: {takeaway}"

    category = entry["category"]
    canonical_url = entry["canonical_url"]
    tags = _sanitize_tags(summary_obj.get("tags"), category)

    item = {
        "id": build_item_id(canonical_url, headline or entry["raw_title"]),
        "canonical_url": canonical_url,
        "title_hash": entry.get("title_hash") or compute_title_hash(entry["raw_title"]),
        "category": category,
        "category_label": CATEGORY_LABELS[category],
        "headline": headline,
        "summary_beats": beats,
        "takeaway": takeaway,
        "source_name": entry["source_name"],
        "source_url": canonical_url,
        "published_at": entry["published_at"],
        "tags": tags,
        "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }

    is_valid, errors = validate_news_item(item)
    if not is_valid:
        logger.warning("Pieza descartada por validación (%s): %s", entry["raw_title"], "; ".join(errors))
        return None
    return item


def fetch_existing_supabase_index(
    supabase_url: str,
    service_role_key: str,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> list[dict[str, Any]]:
    """Consulta las últimas URLs y hashes en Supabase para reforzar deduplicación entre ejecuciones."""
    base = supabase_url.rstrip("/")
    endpoint = (
        f"{base}/rest/v1/news_items"
        "?select=canonical_url,title_hash,headline&order=published_at.desc&limit=500"
    )
    req = urllib.request.Request(
        endpoint,
        headers={
            "apikey": service_role_key,
            "Authorization": f"Bearer {service_role_key}",
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with urlopen_fn(req, timeout=timeout) as resp:
            rows = json.loads(resp.read().decode("utf-8"))
        if isinstance(rows, list):
            logger.info("Cargadas %d referencias previas desde Supabase para deduplicación", len(rows))
            return rows
    except Exception as exc:
        logger.warning("No se pudo consultar histórico en Supabase (se continúa con feed local): %s", exc)
    return []


def upsert_to_supabase(
    items: list[dict[str, Any]],
    supabase_url: str,
    service_role_key: str,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> bool:
    """Hace upsert de las nuevas piezas en `public.news_items` con `on_conflict=canonical_url`."""
    if not items:
        return True

    base = supabase_url.rstrip("/")
    endpoint = f"{base}/rest/v1/news_items?on_conflict=canonical_url"

    rows = [
        {
            "id": item["id"],
            "canonical_url": item["canonical_url"],
            "title_hash": item["title_hash"],
            "category": item["category"],
            "category_label": item["category_label"],
            "headline": item["headline"],
            "summary_beats": item["summary_beats"],
            "takeaway": item["takeaway"],
            "source_name": item["source_name"],
            "source_url": item["source_url"],
            "published_at": item["published_at"],
            "tags": item["tags"],
        }
        for item in items
    ]

    req = urllib.request.Request(
        endpoint,
        data=json.dumps(rows, ensure_ascii=False).encode("utf-8"),
        headers={
            "apikey": service_role_key,
            "Authorization": f"Bearer {service_role_key}",
            "Content-Type": "application/json; charset=utf-8",
            "Prefer": "resolution=merge-duplicates,return=minimal",
        },
        method="POST",
    )

    try:
        with urlopen_fn(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            logger.info("Upsert en Supabase completado (%d piezas, HTTP %s)", len(rows), status)
            return True
    except Exception as exc:
        logger.warning("Fallo al subir piezas a Supabase (data/feed.json sigue intacto): %s", exc)
        return False


# ---------------------------------------------------------------------------
# Modo --dry-run (sin red ni claves)
# ---------------------------------------------------------------------------

DRY_RUN_RSS_FIXTURE = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Swipe Dry-Run Demo Feed</title>
    <item>
      <title>Gemini mejora la comprension de documentos largos para estudio diario</title>
      <link>https://blog.google/technology/ai/dry-run-demo-gemini/?utm_source=rss&amp;utm_medium=feed</link>
      <description>Ejemplo local de prueba sin red para validar parseo, deduplicacion y formato de Swipe.</description>
      <pubDate>Fri, 18 Dec 2026 06:30:00 GMT</pubDate>
    </item>
  </channel>
</rss>
"""


def mock_summarize_for_dry_run(entry: dict[str, Any]) -> dict[str, Any] | None:
    """Genera un resumen determinista válido para pruebas `--dry-run` sin red ni API."""
    summary_obj = {
        "headline": entry["raw_title"][:75],
        "summary_beats": [
            f"{entry['source_name']} publica una novedad relevante en {entry['category_label']}.",
            "El resumen se genera en formato breve de 3 a 4 frases pensadas para lectura vertical.",
            "Este modo dry-run valida normalización de URLs, deduplicación y esquema sin usar red.",
        ],
        "takeaway": "Quédate con esto: el pipeline de Swipe está listo para ejecutarse automáticamente cada mañana.",
        "tags": [entry["category"], "dry-run", "swipe"],
    }
    return assemble_news_item(entry, summary_obj)


# ---------------------------------------------------------------------------
# Orquestación principal del pipeline
# ---------------------------------------------------------------------------


def merge_and_trim_feed(
    new_items: list[dict[str, Any]],
    existing_items: list[dict[str, Any]],
    max_items: int = DEFAULT_MAX_FEED_ITEMS,
) -> list[dict[str, Any]]:
    """Combina nuevas piezas con las anteriores sin duplicar URLs y conserva las más recientes."""
    merged: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for item in [*new_items, *existing_items]:
        canonical = normalize_url(str(item.get("canonical_url") or ""))
        if not canonical or canonical in seen_urls:
            continue
        seen_urls.add(canonical)
        merged.append(item)

    merged.sort(
        key=lambda x: (str(x.get("published_at") or ""), str(x.get("created_at") or "")),
        reverse=True,
    )
    return merged[:max_items]


def run_pipeline(
    *,
    sources_path: Path = DEFAULT_SOURCES_PATH,
    feed_path: Path = DEFAULT_FEED_PATH,
    seed_path: Path | None = DEFAULT_SEED_PATH,
    max_items: int = DEFAULT_MAX_FEED_ITEMS,
    max_new: int = DEFAULT_MAX_NEW_ITEMS,
    max_per_source: int = DEFAULT_MAX_PER_SOURCE,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    dry_run: bool = False,
    fetch_fn: Callable[[str, int], bytes] = fetch_url_bytes,
    summarize_fn: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    request_delay: float | None = None,
) -> dict[str, Any]:
    """Ejecuta el pipeline completo y devuelve un diccionario con métricas del resultado."""
    existing_items = load_existing_feed(feed_path, seed_path)
    dedup_index = DeduplicationIndex(existing_items)

    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    supabase_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    has_supabase = bool(supabase_url and supabase_key and not dry_run)

    if has_supabase:
        remote_rows = fetch_existing_supabase_index(supabase_url, supabase_key, timeout=timeout)
        for row in remote_rows:
            dedup_index.add(
                canonical_url=str(row.get("canonical_url") or ""),
                title=str(row.get("headline") or ""),
                title_hash=str(row.get("title_hash") or ""),
            )

    sources = load_sources(sources_path)
    candidates: list[dict[str, Any]] = []
    failed_sources = 0

    if dry_run:
        logger.info("Modo --dry-run activo: sin llamadas de red ni claves API.")
        sample_source = (
            sources[0]
            if sources
            else {"id": "dry-run-ia", "name": "Google AI Blog (Demo)", "category": "ia", "language": "es"}
        )
        parsed = parse_feed_xml(DRY_RUN_RSS_FIXTURE, sample_source)
        for entry in parsed:
            if not dedup_index.is_duplicate(entry["canonical_url"], entry["raw_title"], entry["title_hash"]):
                candidates.append(entry)
    else:
        for source in sources:
            rss_url = str(source.get("rss_url") or "").strip()
            if not rss_url:
                continue
            try:
                xml_bytes = fetch_fn(rss_url, timeout)
                parsed_entries = parse_feed_xml(xml_bytes, source)
            except Exception as exc:
                failed_sources += 1
                logger.warning("Error descargando fuente '%s' (%s): %s", source.get("name"), rss_url, exc)
                continue

            added_for_source = 0
            for entry in parsed_entries:
                if added_for_source >= max_per_source:
                    break
                if dedup_index.is_duplicate(entry["canonical_url"], entry["raw_title"], entry["title_hash"]):
                    continue
                candidates.append(entry)
                dedup_index.add(entry["canonical_url"], entry["raw_title"], entry["title_hash"])
                added_for_source += 1

            if len(candidates) >= max_new * 2:
                break

    if summarize_fn is None:
        if dry_run:
            summarize_fn = mock_summarize_for_dry_run
        else:
            api_key = os.environ.get("GEMINI_API_KEY", "").strip()
            model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
            if not api_key:
                logger.warning(
                    "Variable GEMINI_API_KEY no definida. Se conserva el contenido existente sin cambios."
                )

            def _default_gemini_summarizer(entry: dict[str, Any]) -> dict[str, Any] | None:
                return summarize_with_gemini(entry, api_key=api_key, model=model, timeout=timeout)

            summarize_fn = _default_gemini_summarizer

    if request_delay is None:
        if dry_run:
            request_delay = 0.0
        else:
            try:
                request_delay = float(os.environ.get("GEMINI_REQUEST_DELAY", DEFAULT_GEMINI_DELAY_SECONDS))
            except ValueError:
                request_delay = DEFAULT_GEMINI_DELAY_SECONDS

    new_items: list[dict[str, Any]] = []
    for idx, entry in enumerate(candidates):
        if len(new_items) >= max_new:
            break
        if idx > 0 and request_delay > 0:
            time.sleep(request_delay)

        item = summarize_fn(entry)
        if item is None:
            continue

        # Doble comprobación del titular resumido contra duplicados
        if any(are_titles_similar(item["headline"], prev["headline"]) for prev in [*existing_items, *new_items]):
            logger.info("Omitida pieza por titular resumido muy similar: %s", item["headline"])
            continue

        new_items.append(item)

    merged_items = merge_and_trim_feed(new_items, existing_items, max_items=max_items)

    supabase_synced = False
    wrote_feed = False

    if dry_run:
        logger.info(
            "Dry-run finalizado: %d fuentes leídas, %d candidatas, %d nuevas válidas, %d en feed combinado.",
            len(sources),
            len(candidates),
            len(new_items),
            len(merged_items),
        )
    else:
        if has_supabase and new_items:
            supabase_synced = upsert_to_supabase(new_items, supabase_url, supabase_key, timeout=timeout)

        # Resiliencia total: jamás sobrescribir con un feed vacío ni generar commits ruido si nada cambió
        if new_items and merged_items:
            save_feed_atomic(feed_path, merged_items)
            wrote_feed = True
            logger.info("Feed actualizado en %s (%d nuevas, %d totales).", feed_path, len(new_items), len(merged_items))
        elif not feed_path.exists() and merged_items:
            save_feed_atomic(feed_path, merged_items)
            wrote_feed = True
            logger.info("Inicializado %s con %d piezas base.", feed_path, len(merged_items))
        else:
            logger.info(
                "Sin nuevas piezas válidas hoy; se conserva intacto el contenido previo (%d piezas).",
                len(existing_items),
            )

    return {
        "dry_run": dry_run,
        "sources_loaded": len(sources),
        "failed_sources": failed_sources,
        "candidates": len(candidates),
        "new_items_count": len(new_items),
        "total_items_count": len(merged_items),
        "wrote_feed": wrote_feed,
        "supabase_synced": supabase_synced,
        "new_items": new_items,
    }


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Pipeline diario de Swipe: descarga RSS/Atom, deduplica y resume con Gemini."
    )
    parser.add_argument("--dry-run", action="store_true", help="Ejecuta pruebas offline sin red ni claves API.")
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES_PATH, help="Ruta a config/sources.json")
    parser.add_argument("--feed", type=Path, default=DEFAULT_FEED_PATH, help="Ruta a data/feed.json")
    parser.add_argument("--seed", type=Path, default=DEFAULT_SEED_PATH, help="Ruta a data/seed-items.json")
    parser.add_argument("--max-items", type=int, default=DEFAULT_MAX_FEED_ITEMS, help="Máximo de piezas en data/feed.json")
    parser.add_argument("--max-new", type=int, default=DEFAULT_MAX_NEW_ITEMS, help="Máximo de nuevas piezas por ejecución")
    parser.add_argument("--max-per-source", type=int, default=DEFAULT_MAX_PER_SOURCE, help="Máximo de candidatas por fuente")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT_SECONDS, help="Timeout HTTP en segundos")
    parser.add_argument("--verbose", action="store_true", help="Muestra logs detallados (DEBUG)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    result = run_pipeline(
        sources_path=args.sources,
        feed_path=args.feed,
        seed_path=args.seed,
        max_items=args.max_items,
        max_new=args.max_new,
        max_per_source=args.max_per_source,
        timeout=args.timeout,
        dry_run=args.dry_run,
    )

    if args.dry_run:
        preview = {k: v for k, v in result.items() if k != "new_items"}
        preview["sample_item"] = result["new_items"][0] if result["new_items"] else None
        print(json.dumps(preview, ensure_ascii=False, indent=2))

    return 0


if __name__ == "__main__":
    sys.exit(main())
