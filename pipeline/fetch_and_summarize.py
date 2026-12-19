#!/usr/bin/env python3
"""Swipe — Pipeline diario de ingesta RSS/Atom, archivo histórico por bloques,
imágenes legales de Wikimedia Commons y resúmenes con Google Gemini.

Usa únicamente la librería estándar de Python 3 (cero dependencias externas).
- Archivo histórico permanente SIN límite de 60 piezas:
  * `data/index.json` (índice v2 con metadatos de todos los bloques)
  * `data/blocks/block-0001.json`, `block-0002.json`, ... (10 piezas por bloque)
  * `data/feed.json` (espejo retrocompatible con las últimas 30 piezas)
- Deduplica contra TODO el histórico en bloques (+ Supabase si está configurado)
  mediante `canonical_url` normalizada (sin `utm_*`), `title_hash` y similitud de titular.
- Resume en español con la API REST de Google Gemini (`GEMINI_API_KEY` solo en entorno)
  con respaldo automático secuencial de modelos:
  `gemini-3.8-flash` -> `gemini-3.6-flash` -> `gemini-3.5-flash-lite` -> `gemini-2.5-flash`.
- Resuelve imágenes legales con licencia abierta (CC0, PD, CC BY / CC BY-SA 2.0-4.0)
  vía Wikimedia Commons API (0 €/mes, sin API key, con autor, licencia y enlace).
- Incluye `--enrich-images` (enriquece piezas existentes sin llamar a Gemini) y `--dry-run`.
"""

from __future__ import annotations

import argparse
import difflib
import email.utils
import hashlib
import html
import json
import logging
import math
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
DEFAULT_INDEX_PATH = REPO_ROOT / "data" / "index.json"
DEFAULT_BLOCKS_DIR = REPO_ROOT / "data" / "blocks"

DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"
GEMINI_FALLBACK_MODELS: tuple[str, ...] = (
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
)
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
WIKIMEDIA_API_ENDPOINT = "https://commons.wikimedia.org/w/api.php"

DEFAULT_TIMEOUT_SECONDS = 15
DEFAULT_PAGE_SIZE = 10
DEFAULT_FEED_MIRROR_LIMIT = 30
DEFAULT_MAX_NEW_ITEMS = 12
DEFAULT_MAX_PER_SOURCE = 3
DEFAULT_GEMINI_DELAY_SECONDS = 4.0
DEFAULT_WIKIMEDIA_DELAY_SECONDS = 0.35
DEFAULT_TITLE_SIMILARITY_THRESHOLD = 0.82

USER_AGENT = "SwipeNewsBot/2.0 (https://github.com/swipe-app; editorial@swipe.app) Python-urllib/3"

CATEGORY_LABELS: dict[str, str] = {
    "ia": "IA",
    "tecnologia": "Tecnología",
    "salud": "Salud",
    "habitos": "Hábitos",
    "desarrollo": "Desarrollo personal",
    "estudios": "Estudios",
}

CATEGORY_FALLBACK_QUERIES: dict[str, str] = {
    "ia": "supercomputer server",
    "tecnologia": "circuit board",
    "salud": "medical research",
    "habitos": "writing journal",
    "desarrollo": "reading books",
    "estudios": "university library",
}

ALLOWED_IMAGE_MIMES = frozenset({"image/jpeg", "image/png", "image/webp"})
VALID_INTERACTION_TYPES = frozenset({"hotspots", "compare", "parallax"})

DISALLOWED_IMAGE_FILENAME_RE = re.compile(
    r"(?:^|[\s_\-.])("
    r"logo|icon|favicon|symbol|flag|coat_of_arms|emblem|signature|blank|placeholder|"
    r"stub|pictogram|wordmark|arrow|button|screenshot|pdf|diagram|flowchart|banner|"
    r"dall-e|dalle|anthropomorphic|meme|cartoon|comic|caricature"
    r")(?:$|[\s_\-.])",
    re.IGNORECASE,
)

DISALLOWED_LICENSE_RE = re.compile(
    r"\b("
    r"nc|nd|non-?commercial|no-?deriv\w*|fair\s*use|copyrighted|all\s+rights\s+reserved|"
    r"restricted|gfdl|gpl|lgpl|agpl|cc-by-nc|cc-by-nd"
    r")\b",
    re.IGNORECASE,
)

ALLOWED_CC_LICENSE_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bcc\s*0\b|\bcc0\b|\bcc[-\s]?zero\b", re.IGNORECASE), "CC0"),
    (re.compile(r"\bcc[-\s]+by[-\s]+sa[-\s]+4\.0\b", re.IGNORECASE), "CC BY-SA 4.0"),
    (re.compile(r"\bcc[-\s]+by[-\s]+4\.0\b", re.IGNORECASE), "CC BY 4.0"),
    (re.compile(r"\bcc[-\s]+by[-\s]+sa[-\s]+3\.0\b", re.IGNORECASE), "CC BY-SA 3.0"),
    (re.compile(r"\bcc[-\s]+by[-\s]+3\.0\b", re.IGNORECASE), "CC BY 3.0"),
    (re.compile(r"\bcc[-\s]+by[-\s]+sa[-\s]+2\.0\b", re.IGNORECASE), "CC BY-SA 2.0"),
    (re.compile(r"\bcc[-\s]+by[-\s]+2\.0\b", re.IGNORECASE), "CC BY 2.0"),
    (re.compile(r"\bpublic\s+domain\b|\bpd(?:-[a-z0-9]+)?\b", re.IGNORECASE), "Public domain"),
)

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

    iso_candidate = cleaned.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is not None:
            dt = dt.astimezone(timezone.utc)
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        pass

    try:
        dt = email.utils.parsedate_to_datetime(cleaned)
        if dt is not None:
            if dt.tzinfo is not None:
                dt = dt.astimezone(timezone.utc)
            return dt.strftime("%Y-%m-%d")
    except (TypeError, ValueError):
        pass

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
        item_elements = [elem for elem in root.iter() if _local_name(elem.tag) == "item"]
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
# Metadatos visuales e imágenes legales de Wikimedia Commons
# ---------------------------------------------------------------------------


def sanitize_visual_metadata(
    raw_obj: dict[str, Any],
    fallback_alt: str = "",
) -> dict[str, Any]:
    """Limpia y valida `image_query`, `image_alt`, `interaction_type`, `hotspots` y `compare`."""
    image_query = str(raw_obj.get("image_query") or "").strip()[:100]
    image_alt = str(raw_obj.get("image_alt") or fallback_alt).strip()[:120]

    interaction_type = str(raw_obj.get("interaction_type") or "parallax").strip().lower()
    if interaction_type not in VALID_INTERACTION_TYPES:
        interaction_type = "parallax"

    hotspots: list[dict[str, Any]] = []
    raw_hotspots = raw_obj.get("hotspots")
    if isinstance(raw_hotspots, list):
        for pt in raw_hotspots:
            if not isinstance(pt, dict):
                continue
            label = str(pt.get("label") or "").strip()[:48]
            detail = str(pt.get("detail") or "").strip()[:160]
            try:
                x = max(15, min(85, int(round(float(pt.get("x", 50))))))
                y = max(15, min(85, int(round(float(pt.get("y", 50))))))
            except (TypeError, ValueError):
                x, y = 50, 50
            if label and detail:
                hotspots.append({"x": x, "y": y, "label": label, "detail": detail})
            if len(hotspots) >= 3:
                break

    compare: dict[str, str] | None = None
    raw_compare = raw_obj.get("compare")
    if isinstance(raw_compare, dict):
        before_label = str(raw_compare.get("before_label") or "Antes").strip()[:36]
        after_label = str(raw_compare.get("after_label") or "Ahora").strip()[:36]
        before_note = str(raw_compare.get("before_note") or "").strip()[:140]
        after_note = str(raw_compare.get("after_note") or "").strip()[:140]
        if before_note and after_note:
            compare = {
                "before_label": before_label or "Antes",
                "after_label": after_label or "Ahora",
                "before_note": before_note,
                "after_note": after_note,
            }

    if interaction_type == "hotspots":
        if len(hotspots) < 2:
            interaction_type = "parallax"
            hotspots = []
        compare = None
    elif interaction_type == "compare":
        if compare is None:
            interaction_type = "parallax"
        hotspots = []
    else:
        hotspots = []
        compare = None

    return {
        "image_query": image_query,
        "image_alt": image_alt,
        "interaction_type": interaction_type,
        "hotspots": hotspots,
        "compare": compare,
    }


def normalize_open_license(extmetadata: dict[str, Any]) -> str | None:
    """Valida estrictamente que la imagen tenga una licencia abierta permitida.

    Acepta únicamente: CC0, Public domain / PD, CC BY 4.0, CC BY-SA 4.0,
    CC BY 3.0, CC BY-SA 3.0, CC BY 2.0, CC BY-SA 2.0.
    Rechaza cualquier licencia NC, ND, Fair use, Copyrighted, GFDL-only o desconocida.
    """
    if not isinstance(extmetadata, dict):
        return None

    non_free = str((extmetadata.get("NonFree") or {}).get("value") or "").strip().lower()
    if non_free in ("true", "1", "yes"):
        return None

    short_name = strip_html(str((extmetadata.get("LicenseShortName") or {}).get("value") or ""), max_chars=120)
    license_code = strip_html(str((extmetadata.get("License") or {}).get("value") or ""), max_chars=120)
    usage_terms = strip_html(str((extmetadata.get("UsageTerms") or {}).get("value") or ""), max_chars=200)

    combined_check = f"{short_name} {license_code} {usage_terms}".strip()
    if not combined_check:
        return None

    # Rechazar cualquier restricción incompatible (NC, ND, fair use, copyright, GFDL...)
    if DISALLOWED_LICENSE_RE.search(short_name) or DISALLOWED_LICENSE_RE.search(license_code):
        return None
    if re.search(r"\b(non-?commercial|no-?deriv\w*|fair\s*use|all\s+rights\s+reserved)\b", usage_terms, re.IGNORECASE):
        return None

    for candidate in (short_name, license_code, usage_terms):
        if not candidate:
            continue
        for pattern, canonical_label in ALLOWED_CC_LICENSE_PATTERNS:
            if pattern.search(candidate):
                return canonical_label

    return None


def _extract_wikimedia_author(extmetadata: dict[str, Any]) -> str:
    """Extrae un nombre de autor limpio y legible desde `extmetadata` de Wikimedia."""
    for key in ("Artist", "Attribution", "Credit"):
        raw = str((extmetadata.get(key) or {}).get("value") or "")
        cleaned = strip_html(raw, max_chars=80)
        cleaned = re.sub(r"^(?:By|Photo by|Author:?)\s+", "", cleaned, flags=re.IGNORECASE).strip()
        if cleaned and cleaned.lower() not in ("unknown", "unknown author", "own work", "self-photographed"):
            return cleaned[:64]
    return "Wikimedia Commons"


def _derive_thumb_url(url_960: str, original_url: str, target_width: int = 330) -> str:
    """Deriva la URL de miniatura estándar de Wikimedia (330px) a partir de la URL de 960px."""
    if url_960 and re.search(r"/\d+px-[^/]+$", url_960):
        return re.sub(r"/\d+px-([^/]+)$", f"/{target_width}px-\\1", url_960)
    return url_960 or original_url


def _is_suitable_wikimedia_file(title: str, imageinfo: dict[str, Any]) -> bool:
    """Filtra archivos raster de buena calidad evitando logos, iconos y diagramas pequeños."""
    mime = str(imageinfo.get("mime") or "").lower()
    if mime not in ALLOWED_IMAGE_MIMES:
        return False

    try:
        width = int(imageinfo.get("width") or 0)
        height = int(imageinfo.get("height") or 0)
    except (TypeError, ValueError):
        return False

    if width < 600 or height < 300:
        return False

    aspect_ratio = width / float(height)
    if not (0.45 <= aspect_ratio <= 2.6):
        return False

    clean_title = re.sub(r"^File:", "", title or "", flags=re.IGNORECASE)
    if DISALLOWED_IMAGE_FILENAME_RE.search(clean_title):
        return False

    return True


def _query_wikimedia_commons(
    query: str,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> list[dict[str, Any]]:
    """Consulta la API de Wikimedia Commons buscando archivos bitmap + metadatos."""
    clean_query = re.sub(r"\s+", " ", (query or "").strip())
    if not clean_query:
        return []

    params = {
        "action": "query",
        "format": "json",
        "formatversion": "2",
        "generator": "search",
        "gsrnamespace": "6",
        "gsrsearch": f"{clean_query} filetype:bitmap",
        "gsrlimit": "20",
        "prop": "imageinfo",
        "iiprop": "url|size|mime|extmetadata",
        "iiurlwidth": "960",
    }
    url = f"{WIKIMEDIA_API_ENDPOINT}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        },
        method="GET",
    )
    with urlopen_fn(req, timeout=timeout) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    pages = payload.get("query", {}).get("pages", [])
    if not isinstance(pages, list):
        return []
    pages.sort(key=lambda p: int(p.get("index", 999)))
    return pages


def fetch_wikimedia_image(
    query: str,
    category: str = "tecnologia",
    *,
    alt: str = "",
    interaction_type: str = "parallax",
    hotspots: list[dict[str, Any]] | None = None,
    compare: dict[str, str] | None = None,
    used_urls: set[str] | None = None,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any] | None:
    """Busca una imagen legal con licencia abierta en Wikimedia Commons.

    - Acepta solo CC0, Public domain/PD y CC BY / CC BY-SA (2.0, 3.0, 4.0).
    - Filtra JPEG/PNG/WebP con ancho >= 600px evitando logos/iconos/diagramas.
    - Si la consulta inicial falla o no devuelve imagen válida, reintenta con una
      consulta genérica de la categoría. Si falla todo, devuelve `None`.
    """
    cat_key = category if category in CATEGORY_FALLBACK_QUERIES else "tecnologia"
    visual = sanitize_visual_metadata(
        {
            "image_query": query,
            "image_alt": alt or f"Imagen editorial sobre {CATEGORY_LABELS.get(cat_key, 'actualidad')}",
            "interaction_type": interaction_type,
            "hotspots": hotspots or [],
            "compare": compare,
        }
    )

    queries_to_try: list[str] = []
    seen_q: set[str] = set()

    def _add_query(candidate: str) -> None:
        cleaned_q = re.sub(r"\s+", " ", (candidate or "").strip())
        if cleaned_q and cleaned_q.lower() not in seen_q:
            seen_q.add(cleaned_q.lower())
            queries_to_try.append(cleaned_q)

    if visual["image_query"]:
        _add_query(visual["image_query"])
        words = visual["image_query"].split()
        if len(words) > 2:
            _add_query(" ".join(words[:2]))
            _add_query(" ".join(words[-2:]))
    _add_query(CATEGORY_FALLBACK_QUERIES[cat_key])

    already_used = used_urls if used_urls is not None else set()

    for idx, q in enumerate(queries_to_try):
        try:
            pages = _query_wikimedia_commons(q, timeout=timeout, urlopen_fn=urlopen_fn)
        except Exception as exc:
            logger.warning("Wikimedia Commons falló para '%s': %s", q, exc)
            continue

        for page in pages:
            title = str(page.get("title") or "")
            info_list = page.get("imageinfo") or []
            if not info_list or not isinstance(info_list[0], dict):
                continue
            info = info_list[0]

            if not _is_suitable_wikimedia_file(title, info):
                continue

            extmeta = info.get("extmetadata") or {}
            canonical_license = normalize_open_license(extmeta)
            if not canonical_license:
                continue

            original_url = str(info.get("url") or "").strip()
            thumb_960 = str(info.get("thumburl") or original_url).strip()
            if not thumb_960.startswith("https://"):
                continue

            if thumb_960 in already_used:
                continue

            source_page = str(info.get("descriptionurl") or "").strip()
            if not source_page.startswith("https://"):
                encoded_title = urllib.parse.quote(title.replace(" ", "_"), safe=":/_()")
                source_page = f"https://commons.wikimedia.org/wiki/{encoded_title}"

            author = _extract_wikimedia_author(extmeta)
            thumb_330 = _derive_thumb_url(thumb_960, original_url, target_width=330)

            already_used.add(thumb_960)
            return {
                "url": thumb_960,
                "thumb_url": thumb_330,
                "alt": visual["image_alt"],
                "credit": f"{author} · {canonical_license} (Wikimedia Commons)",
                "license": canonical_license,
                "source_page": source_page,
                "interaction_type": visual["interaction_type"],
                "hotspots": visual["hotspots"],
                "compare": visual["compare"],
            }

        if idx == 0 and len(queries_to_try) > 1:
            logger.info("Sin imagen válida en Wikimedia para '%s'; reintentando con respaldo '%s'", q, queries_to_try[1])

    return None


def _sanitize_existing_image(raw_image: Any, fallback_visual: dict[str, Any]) -> dict[str, Any] | None:
    """Valida y conserva un objeto `image` ya resuelto en disco."""
    if not isinstance(raw_image, dict):
        return None
    url = str(raw_image.get("url") or "").strip()
    if not url.startswith("https://"):
        return None

    visual = sanitize_visual_metadata(
        {
            "image_alt": raw_image.get("alt") or fallback_visual.get("image_alt", ""),
            "interaction_type": raw_image.get("interaction_type") or fallback_visual.get("interaction_type", "parallax"),
            "hotspots": raw_image.get("hotspots") if "hotspots" in raw_image else fallback_visual.get("hotspots", []),
            "compare": raw_image.get("compare") if "compare" in raw_image else fallback_visual.get("compare"),
        }
    )
    return {
        "url": url,
        "thumb_url": str(raw_image.get("thumb_url") or url).strip(),
        "alt": visual["image_alt"],
        "credit": str(raw_image.get("credit") or "Wikimedia Commons").strip(),
        "license": str(raw_image.get("license") or "CC BY-SA 4.0").strip(),
        "source_page": str(raw_image.get("source_page") or "").strip(),
        "interaction_type": visual["interaction_type"],
        "hotspots": visual["hotspots"],
        "compare": visual["compare"],
    }


# ---------------------------------------------------------------------------
# Carga y guardado del archivo histórico por bloques (sin límite de 60)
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
    """Asegura que un elemento heredado (seed/feed/block) tenga todos los campos normalizados."""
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

    visual = sanitize_visual_metadata(item, fallback_alt=headline)
    resolved_image = _sanitize_existing_image(item.get("image"), visual)

    hydrated: dict[str, Any] = {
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
        "image_query": visual["image_query"],
        "image_alt": visual["image_alt"],
        "interaction_type": visual["interaction_type"],
        "hotspots": visual["hotspots"],
        "compare": visual["compare"],
        "image": resolved_image,
        "created_at": str(
            item.get("created_at") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        ),
    }
    return hydrated


def _write_json_atomic(target_path: Path, payload: Any) -> None:
    """Escribe un archivo JSON de forma atómica (archivo temporal + os.replace)."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target_path.stem}_", suffix=".tmp", dir=str(target_path.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(serialized)
        os.replace(tmp_name, target_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_existing_feed(feed_path: Path, seed_path: Path | None = None) -> list[dict[str, Any]]:
    """Carga piezas desde `data/feed.json` o respaldo `data/seed-items.json`."""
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


def _load_items_from_blocks(index_path: Path, blocks_dir: Path) -> list[dict[str, Any]]:
    """Lee todas las piezas del archivo histórico por bloques (`index.json` + `blocks/*.json`)."""
    block_files: list[Path] = []
    if index_path.exists():
        try:
            index_data = json.loads(index_path.read_text(encoding="utf-8"))
            for block_meta in index_data.get("blocks", []):
                if not isinstance(block_meta, dict):
                    continue
                block_id = str(block_meta.get("id") or "").strip()
                rel_path = str(block_meta.get("path") or "").strip()
                resolved: Path | None = None
                if rel_path:
                    cand_from_root = index_path.parent.parent / rel_path
                    cand_from_data = index_path.parent / Path(rel_path).name
                    if cand_from_root.exists():
                        resolved = cand_from_root
                    elif cand_from_data.exists():
                        resolved = cand_from_data
                if resolved is None and block_id:
                    cand_by_id = blocks_dir / f"{block_id}.json"
                    if cand_by_id.exists():
                        resolved = cand_by_id
                if resolved is not None:
                    block_files.append(resolved)
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer %s: %s", index_path, exc)

    if not block_files and blocks_dir.exists():
        block_files = sorted(blocks_dir.glob("block-*.json"))

    items: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for block_file in block_files:
        try:
            raw = json.loads(block_file.read_text(encoding="utf-8"))
            for item in _extract_items_list(raw):
                hydrated = hydrate_existing_item(item)
                if hydrated and hydrated["canonical_url"] not in seen_urls:
                    seen_urls.add(hydrated["canonical_url"])
                    items.append(hydrated)
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer bloque %s: %s", block_file, exc)

    if items:
        logger.info(
            "Cargadas %d piezas históricas desde %d bloques (%s)",
            len(items),
            len(block_files),
            blocks_dir,
        )
    return items


def _merge_item_metadata(primary: dict[str, Any], secondary: dict[str, Any]) -> dict[str, Any]:
    """Combina dos versiones de la misma pieza conservando `image` ya resuelta y metadatos visuales."""
    merged = dict(primary)
    for key in ("image_query", "image_alt"):
        if not merged.get(key) and secondary.get(key):
            merged[key] = secondary[key]

    if merged.get("interaction_type") == "parallax" and secondary.get("interaction_type") in ("hotspots", "compare"):
        merged["interaction_type"] = secondary["interaction_type"]
        merged["hotspots"] = secondary.get("hotspots", [])
        merged["compare"] = secondary.get("compare")
    elif not merged.get("hotspots") and secondary.get("hotspots"):
        merged["hotspots"] = secondary["hotspots"]
    elif not merged.get("compare") and secondary.get("compare"):
        merged["compare"] = secondary["compare"]

    if not merged.get("image") and secondary.get("image"):
        merged["image"] = secondary["image"]
    elif isinstance(merged.get("image"), dict):
        # Sincronizar interacción enriquecida dentro de `image` si estaba vacía
        img = dict(merged["image"])
        if img.get("interaction_type") == "parallax" and merged.get("interaction_type") in ("hotspots", "compare"):
            img["interaction_type"] = merged["interaction_type"]
            img["hotspots"] = merged.get("hotspots", [])
            img["compare"] = merged.get("compare")
        if not img.get("alt") and merged.get("image_alt"):
            img["alt"] = merged["image_alt"]
        merged["image"] = img

    return merged


def load_all_existing_items(
    *,
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    feed_path: Path = DEFAULT_FEED_PATH,
    seed_path: Path | None = DEFAULT_SEED_PATH,
    merge_seed_and_feed: bool = False,
) -> list[dict[str, Any]]:
    """Carga TODO el historial existente (bloques + respaldo feed/seed) sin límite de 60."""
    block_items = _load_items_from_blocks(index_path, blocks_dir)
    if block_items and not merge_seed_and_feed:
        return block_items

    by_url: dict[str, dict[str, Any]] = {item["canonical_url"]: item for item in block_items}

    fallback_sources: list[Path | None] = [feed_path, seed_path]
    for source_file in fallback_sources:
        if source_file is None or not source_file.exists():
            continue
        try:
            raw = json.loads(source_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer %s: %s", source_file, exc)
            continue

        for raw_item in _extract_items_list(raw):
            hydrated = hydrate_existing_item(raw_item)
            if not hydrated:
                continue
            url = hydrated["canonical_url"]
            if url in by_url:
                by_url[url] = _merge_item_metadata(by_url[url], hydrated)
            else:
                by_url[url] = hydrated

        # Si no estamos en modo merge completo y ya cargamos feed.json sin bloques, basta con ese respaldo
        if by_url and not merge_seed_and_feed and not block_items:
            break

    items = list(by_url.values())
    items.sort(
        key=lambda x: (str(x.get("published_at") or ""), str(x.get("created_at") or ""), str(x.get("id") or "")),
        reverse=True,
    )
    return items


def save_feed_atomic(feed_path: Path, items: list[dict[str, Any]]) -> None:
    """Guarda `data/feed.json` (espejo retrocompatible) de forma atómica."""
    payload = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "item_count": len(items),
        "items": items,
    }
    _write_json_atomic(feed_path, payload)


def save_archive_blocks(
    items: list[dict[str, Any]],
    *,
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    feed_path: Path | None = DEFAULT_FEED_PATH,
    page_size: int = DEFAULT_PAGE_SIZE,
    feed_mirror_limit: int = DEFAULT_FEED_MIRROR_LIMIT,
) -> dict[str, Any]:
    """Escribe el historial completo en bloques de `page_size` (10) sin borrar piezas antiguas,
    genera `data/index.json` v2 y actualiza el espejo `data/feed.json` con las últimas 30 piezas.
    """
    if page_size < 1:
        page_size = DEFAULT_PAGE_SIZE

    ordered = merge_archive(items, [])
    blocks_dir.mkdir(parents=True, exist_ok=True)

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    block_descriptors: list[dict[str, Any]] = []
    written_filenames: set[str] = set()

    total_blocks = math.ceil(len(ordered) / page_size) if ordered else 0
    for block_idx in range(total_blocks):
        start = block_idx * page_size
        chunk = ordered[start : start + page_size]
        block_id = f"block-{block_idx + 1:04d}"
        filename = f"{block_id}.json"
        block_file = blocks_dir / filename
        written_filenames.add(filename)

        block_payload = {
            "block_id": block_id,
            "count": len(chunk),
            "items": chunk,
        }
        _write_json_atomic(block_file, block_payload)

        dates = [str(it.get("published_at") or "") for it in chunk if it.get("published_at")]
        newest_date = max(dates) if dates else ""
        oldest_date = min(dates) if dates else ""

        # Ruta web relativa estable ("data/blocks/block-0001.json")
        rel_dir = f"{index_path.parent.name}/{blocks_dir.name}"
        block_descriptors.append(
            {
                "id": block_id,
                "path": f"{rel_dir}/{filename}",
                "count": len(chunk),
                "newest_date": newest_date,
                "oldest_date": oldest_date,
            }
        )

    # Limpia posibles bloques huérfanos si se regeneró con menos bloques
    for existing_block in blocks_dir.glob("block-*.json"):
        if existing_block.name not in written_filenames:
            try:
                existing_block.unlink()
            except OSError:
                pass

    latest_date = ordered[0]["published_at"] if ordered else ""
    index_payload = {
        "version": 2,
        "updated_at": now_iso,
        "latest_date": latest_date,
        "total_items": len(ordered),
        "page_size": page_size,
        "blocks": block_descriptors,
    }
    _write_json_atomic(index_path, index_payload)

    if feed_path is not None:
        save_feed_atomic(feed_path, ordered[:feed_mirror_limit])

    return index_payload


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

    image = item.get("image")
    if image is not None:
        if not isinstance(image, dict):
            errors.append("image debe ser null o un objeto")
        else:
            if not str(image.get("url") or "").startswith("https://"):
                errors.append("image.url debe ser una URL https:// válida")
            if not str(image.get("license") or "").strip():
                errors.append("image.license es obligatorio cuando existe image")
            if not str(image.get("credit") or "").strip():
                errors.append("image.credit es obligatorio cuando existe image")
            if image.get("interaction_type") not in VALID_INTERACTION_TYPES:
                errors.append(f"image.interaction_type inválido: {image.get('interaction_type')}")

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
# Red: descarga RSS/Atom, llamada REST a Gemini con fallback y upsert Supabase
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


def get_gemini_model_chain(preferred_model: str | None = None) -> list[str]:
    """Devuelve la cadena ordenada de modelos Gemini con respaldo automático."""
    chain: list[str] = []
    if preferred_model and preferred_model.strip():
        chain.append(preferred_model.strip())
    for fallback_model in GEMINI_FALLBACK_MODELS:
        if fallback_model not in chain:
            chain.append(fallback_model)
    return chain


def _extract_safe_http_error(exc: urllib.error.HTTPError) -> str:
    """Extrae un motivo breve y seguro del cuerpo HTTP sin exponer claves API."""
    reason = str(getattr(exc, "reason", "") or "").strip()
    body_msg = ""
    try:
        raw_body = exc.read()
        if raw_body:
            text = raw_body.decode("utf-8", errors="replace")
            try:
                err_json = json.loads(text)
                body_msg = str(err_json.get("error", {}).get("message") or "").strip()
            except json.JSONDecodeError:
                body_msg = re.sub(r"\s+", " ", text).strip()
    except Exception:
        body_msg = ""
    finally:
        try:
            exc.close()
        except Exception:
            pass

    summary = body_msg or reason or "Error HTTP"
    # Redactar cualquier posible parámetro key=... o token por seguridad
    summary = re.sub(r"(key|token|apikey)=[^&\s]+", r"\1=REDACTED", summary, flags=re.IGNORECASE)
    return summary[:180]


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
    """Construye el prompt editorial en español para resumir una noticia y proponer metadatos visuales."""
    return (
        "Eres editor senior de Swipe, una app de noticias breves y útiles en español.\n"
        "Resume fielmente la siguiente noticia usando SOLO la información proporcionada "
        "(no inventes cifras, fechas, URLs ni afirmaciones que no estén en el texto).\n\n"
        f"Categoría: {entry['category_label']} ({entry['category']})\n"
        f"Fuente oficial: {entry['source_name']}\n"
        f"Titular original: {entry['raw_title']}\n"
        f"Extracto original: {entry['excerpt'] or '(sin extracto adicional)'}\n\n"
        "Devuelve EXCLUSIVAMENTE un JSON con estas claves exactas:\n"
        '- "headline": titular gancho claro y veraz en español (máximo 75 caracteres, sin comillas innecesarias).\n'
        '- "summary_beats": array de exactamente 3 o 4 frases cortas en español (máx 140 caracteres cada una) '
        "explicando: qué ocurrió, cómo funciona o en qué consiste, por qué importa y qué impacto práctico tiene.\n"
        '- "takeaway": 1 frase accionable que empiece por "Quédate con esto: ".\n'
        '- "tags": array de 3 a 5 etiquetas cortas en minúsculas sin # (ej. ["gemini", "ia", "productividad"]).\n'
        '- "image_query": 2 a 4 palabras clave en inglés muy fotografiables para buscar una foto real en Wikimedia Commons '
        '(ej. "solar battery power grid", "brain neurons microscope", "data center servers").\n'
        '- "image_alt": descripción breve y accesible en español de la escena sugerida (máx 110 caracteres).\n'
        '- "interaction_type": elige "hotspots", "compare" (si hay antes/después o cambio medible) o "parallax".\n'
        '- "hotspots": si interaction_type es "hotspots", array de 2 o 3 puntos '
        '{"x": 20..80, "y": 20..80, "label": "Etiqueta corta", "detail": "Explicación útil en 1 frase"}; si no, [].\n'
        '- "compare": si interaction_type es "compare", objeto '
        '{"before_label": "Antes", "after_label": "Ahora", "before_note": "Dato breve", "after_note": "Dato nuevo"}; si no, null.'
    )


def summarize_with_gemini(
    entry: dict[str, Any],
    api_key: str,
    model: str = DEFAULT_GEMINI_MODEL,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
    retry_delay: float = 2.0,
) -> dict[str, Any] | None:
    """Llama a la API REST de Google Gemini con respaldo secuencial automático de modelos."""
    if not api_key:
        logger.warning("GEMINI_API_KEY no configurada; se omite el resumen con IA.")
        return None

    model_chain = get_gemini_model_chain(model)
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
                    "image_query": {"type": "STRING"},
                    "image_alt": {"type": "STRING"},
                    "interaction_type": {
                        "type": "STRING",
                        "enum": ["hotspots", "compare", "parallax"],
                    },
                    "hotspots": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {
                                "x": {"type": "INTEGER"},
                                "y": {"type": "INTEGER"},
                                "label": {"type": "STRING"},
                                "detail": {"type": "STRING"},
                            },
                            "required": ["x", "y", "label", "detail"],
                        },
                    },
                    "compare": {
                        "type": "OBJECT",
                        "nullable": True,
                        "properties": {
                            "before_label": {"type": "STRING"},
                            "after_label": {"type": "STRING"},
                            "before_note": {"type": "STRING"},
                            "after_note": {"type": "STRING"},
                        },
                        "required": ["before_label", "after_label", "before_note", "after_note"],
                    },
                },
                "required": [
                    "headline",
                    "summary_beats",
                    "takeaway",
                    "tags",
                    "image_query",
                    "image_alt",
                    "interaction_type",
                    "hotspots",
                ],
            },
        },
    }
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")

    for candidate_idx, candidate_model in enumerate(model_chain):
        endpoint = f"{GEMINI_API_BASE}/{urllib.parse.quote(candidate_model, safe='')}:generateContent"
        req = urllib.request.Request(
            endpoint,
            data=data,
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "x-goog-api-key": api_key,
            },
            method="POST",
        )

        has_next_model = candidate_idx < len(model_chain) - 1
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
                if candidate_idx > 0:
                    logger.info("Resumen completado con modelo de respaldo '%s'", candidate_model)
                return assemble_news_item(entry, summary_obj)
            except urllib.error.HTTPError as exc:
                safe_reason = _extract_safe_http_error(exc)
                if exc.code in (404, 429):
                    if has_next_model:
                        logger.warning(
                            "Gemini '%s' devolvió HTTP %d (%s); cambiando a modelo de respaldo '%s'",
                            candidate_model,
                            exc.code,
                            safe_reason,
                            model_chain[candidate_idx + 1],
                        )
                        break  # Pasa inmediatamente al siguiente modelo
                    logger.warning(
                        "Gemini '%s' devolvió HTTP %d (%s) y no quedan modelos de respaldo.",
                        candidate_model,
                        exc.code,
                        safe_reason,
                    )
                    return None
                if exc.code in (500, 503) and attempt == 0:
                    logger.warning(
                        "Gemini '%s' devolvió HTTP %d (%s); reintentando...",
                        candidate_model,
                        exc.code,
                        safe_reason,
                    )
                    if retry_delay > 0:
                        time.sleep(retry_delay)
                    continue
                if exc.code in (500, 503) and has_next_model:
                    logger.warning(
                        "Gemini '%s' falló con HTTP %d (%s); probando respaldo '%s'",
                        candidate_model,
                        exc.code,
                        safe_reason,
                        model_chain[candidate_idx + 1],
                    )
                    break
                logger.warning(
                    "Error HTTP de Gemini (%d) con '%s' al resumir '%s': %s",
                    exc.code,
                    candidate_model,
                    entry["raw_title"],
                    safe_reason,
                )
                return None
            except (urllib.error.URLError, TimeoutError, ValueError, KeyError, json.JSONDecodeError) as exc:
                logger.warning(
                    "Error al resumir con Gemini '%s' ('%s'): %s",
                    candidate_model,
                    entry["raw_title"],
                    exc,
                )
                return None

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
    visual = sanitize_visual_metadata(summary_obj, fallback_alt=headline or entry["raw_title"])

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
        "image_query": visual["image_query"],
        "image_alt": visual["image_alt"],
        "interaction_type": visual["interaction_type"],
        "hotspots": visual["hotspots"],
        "compare": visual["compare"],
        "image": None,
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
        "?select=canonical_url,title_hash,headline&order=published_at.desc&limit=1000"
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
        logger.warning("No se pudo consultar histórico en Supabase (se continúa con archivo local): %s", exc)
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
            "image": item.get("image"),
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
        logger.warning("Fallo al subir piezas a Supabase (archivo local sigue intacto): %s", exc)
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
      <pubDate>Sat, 19 Dec 2026 06:23:00 GMT</pubDate>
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
            "Este modo dry-run valida normalización de URLs, deduplicación por bloques y esquema sin red.",
        ],
        "takeaway": "Quédate con esto: el pipeline de Swipe está listo para ejecutarse automáticamente cada mañana.",
        "tags": [entry["category"], "dry-run", "swipe"],
        "image_query": CATEGORY_FALLBACK_QUERIES.get(entry["category"], "technology computer"),
        "image_alt": f"Escena ilustrativa sobre {entry['category_label']}",
        "interaction_type": "parallax",
        "hotspots": [],
        "compare": None,
    }
    return assemble_news_item(entry, summary_obj)


# ---------------------------------------------------------------------------
# Combinación permanente sin borrado y enriquecimiento de imágenes
# ---------------------------------------------------------------------------


def merge_archive(
    new_items: list[dict[str, Any]],
    existing_items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Combina nuevas piezas con TODO el historial previo sin eliminar piezas antiguas."""
    merged: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for item in [*new_items, *existing_items]:
        canonical = normalize_url(str(item.get("canonical_url") or ""))
        if not canonical or canonical in seen_urls:
            continue
        seen_urls.add(canonical)
        merged.append(item)

    merged.sort(
        key=lambda x: (str(x.get("published_at") or ""), str(x.get("created_at") or ""), str(x.get("id") or "")),
        reverse=True,
    )
    return merged


def enrich_existing_images(
    *,
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    feed_path: Path = DEFAULT_FEED_PATH,
    seed_path: Path | None = DEFAULT_SEED_PATH,
    page_size: int = DEFAULT_PAGE_SIZE,
    feed_mirror_limit: int = DEFAULT_FEED_MIRROR_LIMIT,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    wikimedia_delay: float = DEFAULT_WIKIMEDIA_DELAY_SECONDS,
    image_resolver_fn: Callable[..., dict[str, Any] | None] = fetch_wikimedia_image,
) -> dict[str, Any]:
    """Toma todas las piezas existentes sin imagen, busca imágenes legales en Wikimedia Commons
    y regenera `data/index.json`, `data/blocks/*.json` y `data/feed.json` sin llamar a Gemini.
    """
    all_items = load_all_existing_items(
        index_path=index_path,
        blocks_dir=blocks_dir,
        feed_path=feed_path,
        seed_path=seed_path,
        merge_seed_and_feed=True,
    )
    if not all_items:
        logger.warning("No se encontraron piezas existentes para enriquecer imágenes.")
        return {
            "total_items": 0,
            "enriched_count": 0,
            "already_had_image": 0,
            "missing_image_after": 0,
            "blocks_count": 0,
            "wrote_archive": False,
        }

    used_urls: set[str] = {
        str(item["image"]["url"])
        for item in all_items
        if isinstance(item.get("image"), dict) and item["image"].get("url")
    }

    already_had = 0
    enriched_count = 0
    missing_after = 0

    for idx, item in enumerate(all_items):
        if isinstance(item.get("image"), dict) and str(item["image"].get("url") or "").startswith("https://"):
            already_had += 1
            continue

        if enriched_count > 0 and wikimedia_delay > 0:
            time.sleep(wikimedia_delay)

        query = str(item.get("image_query") or "").strip() or CATEGORY_FALLBACK_QUERIES.get(
            item["category"], "technology"
        )
        alt = str(item.get("image_alt") or item.get("headline") or "").strip()
        image_obj = image_resolver_fn(
            query,
            item["category"],
            alt=alt,
            interaction_type=str(item.get("interaction_type") or "parallax"),
            hotspots=item.get("hotspots") or [],
            compare=item.get("compare"),
            used_urls=used_urls,
            timeout=timeout,
        )
        if image_obj is not None:
            item["image"] = image_obj
            enriched_count += 1
            logger.info(
                "[%d/%d] Imagen legal encontrada para '%s' (%s)",
                idx + 1,
                len(all_items),
                item["id"],
                image_obj["license"],
            )
        else:
            item["image"] = None
            missing_after += 1
            logger.info("[%d/%d] Sin imagen válida para '%s'; usará fondo animado.", idx + 1, len(all_items), item["id"])

    index_payload = save_archive_blocks(
        all_items,
        index_path=index_path,
        blocks_dir=blocks_dir,
        feed_path=feed_path,
        page_size=page_size,
        feed_mirror_limit=feed_mirror_limit,
    )

    logger.info(
        "Enriquecimiento finalizado: %d piezas totales, %d nuevas imágenes, %d ya tenían, %d con fondo animado, %d bloques.",
        len(all_items),
        enriched_count,
        already_had,
        missing_after,
        len(index_payload["blocks"]),
    )
    return {
        "total_items": len(all_items),
        "enriched_count": enriched_count,
        "already_had_image": already_had,
        "missing_image_after": missing_after,
        "blocks_count": len(index_payload["blocks"]),
        "wrote_archive": True,
    }


# ---------------------------------------------------------------------------
# Orquestación principal del pipeline diario
# ---------------------------------------------------------------------------


def run_pipeline(
    *,
    sources_path: Path = DEFAULT_SOURCES_PATH,
    feed_path: Path = DEFAULT_FEED_PATH,
    seed_path: Path | None = DEFAULT_SEED_PATH,
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    page_size: int = DEFAULT_PAGE_SIZE,
    feed_mirror_limit: int = DEFAULT_FEED_MIRROR_LIMIT,
    max_new: int = DEFAULT_MAX_NEW_ITEMS,
    max_per_source: int = DEFAULT_MAX_PER_SOURCE,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    dry_run: bool = False,
    fetch_fn: Callable[[str, int], bytes] = fetch_url_bytes,
    summarize_fn: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    image_resolver_fn: Callable[..., dict[str, Any] | None] | None = None,
    request_delay: float | None = None,
) -> dict[str, Any]:
    """Ejecuta el pipeline diario completo conservando TODO el archivo histórico por bloques."""
    existing_items = load_all_existing_items(
        index_path=index_path,
        blocks_dir=blocks_dir,
        feed_path=feed_path,
        seed_path=seed_path,
        merge_seed_and_feed=False,
    )
    dedup_index = DeduplicationIndex(existing_items)
    used_image_urls: set[str] = {
        str(item["image"]["url"])
        for item in existing_items
        if isinstance(item.get("image"), dict) and item["image"].get("url")
    }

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

    if image_resolver_fn is None and not dry_run:
        image_resolver_fn = fetch_wikimedia_image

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

        if any(are_titles_similar(item["headline"], prev["headline"]) for prev in [*existing_items, *new_items]):
            logger.info("Omitida pieza por titular resumido muy similar: %s", item["headline"])
            continue

        # Resolver imagen legal de Wikimedia Commons si no es dry-run y el item aún no tiene imagen
        if not dry_run and image_resolver_fn is not None and not item.get("image"):
            item["image"] = image_resolver_fn(
                str(item.get("image_query") or ""),
                item["category"],
                alt=str(item.get("image_alt") or item["headline"]),
                interaction_type=str(item.get("interaction_type") or "parallax"),
                hotspots=item.get("hotspots") or [],
                compare=item.get("compare"),
                used_urls=used_image_urls,
                timeout=timeout,
            )

        new_items.append(item)

    merged_items = merge_archive(new_items, existing_items)

    supabase_synced = False
    wrote_feed = False
    blocks_count = math.ceil(len(merged_items) / page_size) if merged_items else 0

    if dry_run:
        logger.info(
            "Dry-run finalizado: %d fuentes leídas, %d candidatas, %d nuevas válidas, %d en archivo total (%d bloques).",
            len(sources),
            len(candidates),
            len(new_items),
            len(merged_items),
            blocks_count,
        )
    else:
        if has_supabase and new_items:
            supabase_synced = upsert_to_supabase(new_items, supabase_url, supabase_key, timeout=timeout)

        # Resiliencia total: jamás sobrescribir con un archivo vacío ni generar commits ruido si nada cambió
        needs_bootstrap = (not index_path.exists() or not feed_path.exists()) and bool(merged_items)
        if (new_items and merged_items) or needs_bootstrap:
            index_payload = save_archive_blocks(
                merged_items,
                index_path=index_path,
                blocks_dir=blocks_dir,
                feed_path=feed_path,
                page_size=page_size,
                feed_mirror_limit=feed_mirror_limit,
            )
            blocks_count = len(index_payload["blocks"])
            wrote_feed = True
            logger.info(
                "Archivo histórico actualizado: %d nuevas, %d totales en %d bloques (+ espejo %s).",
                len(new_items),
                len(merged_items),
                blocks_count,
                feed_path,
            )
        else:
            logger.info(
                "Sin nuevas piezas válidas hoy; se conserva intacto el archivo previo (%d piezas).",
                len(existing_items),
            )

    return {
        "dry_run": dry_run,
        "sources_loaded": len(sources),
        "failed_sources": failed_sources,
        "candidates": len(candidates),
        "new_items_count": len(new_items),
        "total_items_count": len(merged_items),
        "blocks_count": blocks_count,
        "wrote_feed": wrote_feed,
        "supabase_synced": supabase_synced,
        "new_items": new_items,
    }


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Pipeline diario de Swipe: RSS/Atom, bloques permanentes, Wikimedia Commons y Gemini."
    )
    parser.add_argument("--dry-run", action="store_true", help="Ejecuta pruebas offline sin red ni claves API.")
    parser.add_argument(
        "--enrich-images",
        action="store_true",
        help="Enriquece piezas existentes sin imagen vía Wikimedia Commons y regenera bloques sin llamar a Gemini.",
    )
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES_PATH, help="Ruta a config/sources.json")
    parser.add_argument("--feed", type=Path, default=DEFAULT_FEED_PATH, help="Ruta a data/feed.json")
    parser.add_argument("--seed", type=Path, default=DEFAULT_SEED_PATH, help="Ruta a data/seed-items.json")
    parser.add_argument("--index", type=Path, default=DEFAULT_INDEX_PATH, help="Ruta a data/index.json")
    parser.add_argument("--blocks-dir", type=Path, default=DEFAULT_BLOCKS_DIR, help="Directorio data/blocks/")
    parser.add_argument("--page-size", type=int, default=DEFAULT_PAGE_SIZE, help="Piezas por bloque (por defecto 10)")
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

    if args.enrich_images:
        summary = enrich_existing_images(
            index_path=args.index,
            blocks_dir=args.blocks_dir,
            feed_path=args.feed,
            seed_path=args.seed,
            page_size=args.page_size,
            timeout=args.timeout,
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    result = run_pipeline(
        sources_path=args.sources,
        feed_path=args.feed,
        seed_path=args.seed,
        index_path=args.index,
        blocks_dir=args.blocks_dir,
        page_size=args.page_size,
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
