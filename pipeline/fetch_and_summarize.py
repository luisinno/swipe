#!/usr/bin/env python3
"""Swipe v3 — Pipeline diario de ingesta RSS/Atom, archivo histórico por bloques,
resúmenes con Google Gemini (16 categorías) e imágenes IA únicas (`/api/image/<id>`).

Usa únicamente la librería estándar de Python 3 (cero dependencias externas).
- Archivo histórico permanente SIN límite de 60 piezas:
  * `data/index.json` (índice v2 con metadatos de todos los bloques)
  * `data/blocks/block-0001.json`, `block-0002.json`, ... (10 piezas por bloque)
  * `data/feed.json` (espejo retrocompatible con las últimas 30 piezas)
  * `data/status.json` (diagnóstico real de la última ejecución)
- Soporta las 16 categorías de Swipe v3 (+ compatibilidad con alias antiguos:
  `tecnologia` -> `ia`, `habitos` -> `salud`, `desarrollo` -> `psicologia`).
- Modelo de imagen editorial IA única: `/api/image/<id>` (o `/assets/generated/<id>.jpg`
  si existe pre-generada en disco), con `image_prompt`, `image_alt`, `image_status`
  y crédito «Ilustración generada por IA · Swipe».
- Diagnóstico real en GitHub Actions:
  * Corte rápido (fast-fail) tras 2 fallos consecutivos de autenticación/cuota en Gemini.
  * Escribe siempre `data/status.json` y un resumen claro en `$GITHUB_STEP_SUMMARY`.
"""

from __future__ import annotations

import argparse
import colorsys
import difflib
import email.utils
import hashlib
import html
import json
import logging
import math
import os
import re
import smtplib
import ssl
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone, tzinfo
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

# ---------------------------------------------------------------------------
# Configuración y constantes (17 categorías + 3 alias de compatibilidad)
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCES_PATH = REPO_ROOT / "config" / "sources.json"
DEFAULT_FEED_PATH = REPO_ROOT / "data" / "feed.json"
DEFAULT_SEED_PATH = REPO_ROOT / "data" / "seed-items.json"
DEFAULT_SEED_PART1_PATH = REPO_ROOT / "data" / "seed-part1.json"
DEFAULT_SEED_PART2_PATH = REPO_ROOT / "data" / "seed-part2.json"
DEFAULT_INDEX_PATH = REPO_ROOT / "data" / "index.json"
DEFAULT_BLOCKS_DIR = REPO_ROOT / "data" / "blocks"
DEFAULT_STATUS_PATH = REPO_ROOT / "data" / "status.json"
DEFAULT_GENERATED_IMAGES_DIR = REPO_ROOT / "assets" / "generated"

DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"
GEMINI_FALLBACK_MODELS: tuple[str, ...] = (
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
)
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

DEFAULT_TIMEOUT_SECONDS = 15
DEFAULT_PAGE_SIZE = 10
DEFAULT_FEED_MIRROR_LIMIT = 30
DEFAULT_MAX_NEW_ITEMS = 20
MIN_DIARIAS_ITEMS = 10
DIARIAS_RETRY_WINDOW_DAYS = 3
ALERT_EMAIL_TO = "swipe.workers.fundator@gmail.com"
DEFAULT_MAX_CURIOSITIES_PER_CAT = 1
DEFAULT_MAX_CURIOSITIES_DAILY = 17
DEFAULT_BREAKTHROUGH_RESERVED_SLOTS = 4
DEFAULT_BREAKTHROUGH_LOOKBACK_DAYS = 30
IMPORTANCE_MAJOR_THRESHOLD = 78
IMPORTANCE_HIGH_THRESHOLD = 60
DEFAULT_MAX_PER_SOURCE = 2
DEFAULT_GEMINI_DELAY_SECONDS = 3.0
DEFAULT_TITLE_SIMILARITY_THRESHOLD = 0.82
MAX_CONSECUTIVE_GEMINI_FATAL = 2

BREAKTHROUGH_SOURCE_DOMAINS: tuple[str, ...] = (
    "nature.com",
    "science.org",
    "arxiv.org",
    "nasa.gov",
    "news.mit.edu",
    "technologyreview.com",
    "quantamagazine.org",
    "sciencedaily.com",
    "nih.gov",
    "who.int",
    "statnews.com",
    "news.harvard.edu",
    "research.google",
    "deepmind.google",
    "blog.google",
    "developers.googleblog.com",
    "openai.com",
    "anthropic.com",
    "ai.meta.com",
    "huggingface.co",
    "blogs.nvidia.com",
    "machinelearning.apple.com",
    "cisa.gov",
    "incibe.es",
    "projectzero.google",
    "googleprojectzero.blogspot.com",
    "microsoft.com/en-us/security",
    "bleepingcomputer.com",
    "krebsonsecurity.com",
    "thehackernews.com",
    "securityweek.com",
    "darkreading.com",
    "therecord.media",
    "arstechnica.com",
    "nejm.org",
    "esa.int",
    "home.cern",
)
BREAKTHROUGH_SOURCE_NAMES: tuple[str, ...] = (
    "nature",
    "science (aaas)",
    "sciencedaily",
    "arxiv",
    "nasa",
    "mit news",
    "mit technology review",
    "quanta magazine",
    "nih news",
    "who news",
    "stat news",
    "harvard gazette",
    "google research",
    "google blog",
    "deepmind",
    "openai",
    "anthropic",
    "meta ai",
    "hugging face",
    "nvidia",
    "apple machine learning",
    "cisa",
    "incibe",
    "project zero",
    "microsoft security",
    "bleepingcomputer",
    "krebs on security",
    "the hacker news",
    "cern",
)
BREAKTHROUGH_CUE_RE = re.compile(
    r"\b(discover(?:y|ed|s|ing)?|breakthrough|invent(?:ion|ed|s)?|new\s+(?:method|material|device|drug|vaccine|algorithm|model|chip|battery|enzyme|sensor|technique)|"
    r"clinical\s+trial|study\s+(?:finds|shows|reveals|demonstrates)|researchers?\s+(?:develop|create|find|discover|build|demonstrate)|"
    r"scientist(?:s)?\s+(?:find|discover|develop|create|reveal)|quantum|fusion|genome|crispr|exoplanet|telescope|satellite|prototype|catalyst|"
    r"medgemma|gemini\s+\d|gpt-?[456]|claude\s+\d|llama\s+[34]|alphafold|alphaevolve|open[- ]weights|disaggregated|moe|"
    r"zero[- ]?day|ransomware|cve-\d{4}-\d+|data\s+breach|source\s+code\s+(?:leak|stolen|theft)|supply\s+chain\s+attack|"
    r"hack(?:ed|ing|eo)?|brecha\s+de\s+(?:datos|seguridad)|fuga\s+de\s+c[oó]digo|robo\s+de\s+c[oó]digo|ciberataque|vulnerabilidad\s+cr[ií]tica|"
    r"descubr(?:e|en|imiento|ieron)|hallazgo|invent(?:o|an|aron)|estudio\s+(?:revela|demuestra|halla)|ensayo\s+cl[ií]nico|prototipo|mol[eé]cula|"
    r"telescopio|exoplaneta|bater[ií]a|vacuna|genoma|cu[aá]ntic[oa]|fusi[oó]n|superconductor|nuevo\s+material|nueva\s+t[eé]cnica|paper|benchmark|desagregad[oa])\b",
    flags=re.IGNORECASE,
)
BREAKTHROUGH_EXCLUDE_RE = re.compile(
    r"\b(podcast|newsletter|opinion|editorial|book\s+review|best\s+of\s+20\d{2}|top\s+\d+|roundup|weekly\s+digest|obituary|careers?|job\s+opening)\b",
    flags=re.IGNORECASE,
)

TIER1_SOURCE_DOMAINS: tuple[str, ...] = (
    "nature.com",
    "science.org",
    "arxiv.org",
    "nasa.gov",
    "esa.int",
    "home.cern",
    "nih.gov",
    "who.int",
    "cisa.gov",
    "incibe.es",
    "blog.google",
    "deepmind.google",
    "research.google",
    "developers.googleblog.com",
    "antigravity.google",
    "openai.com",
    "anthropic.com",
    "ai.meta.com",
    "microsoft.com",
    "apple.com",
    "machinelearning.apple.com",
    "blogs.nvidia.com",
    "projectzero.google",
    "googleprojectzero.blogspot.com",
    "nejm.org",
    "github.com/google-",
    "github.com/anthropics",
    "github.com/openai",
    "github.com/meta-llama",
    "huggingface.co",
    "reuters.com",
    "apnews.com",
    "efe.com",
    "rtve.es",
    "bbc.co.uk",
    "bbc.com",
    "elpais.com",
    "elmundo.es",
    "theguardian.com",
    "abc.es",
    "eldiario.es",
    "politico.eu",
    "euronews.com",
    "news.mit.edu",
    "news.harvard.edu",
    "statnews.com",
    "maldita.es",
    "newtral.es",
    "fullfact.org",
    "factcheck.org",
    "plato.stanford.edu",
    "smithsonianmag.com",
    "dictionaryblog.cambridge.org",
    "npr.org",
    "archaeology.org",
    "medlineplus.gov",
    "ecb.europa.eu",
    "economist.com",
    "federalreserve.gov",
)
TIER2_SOURCE_DOMAINS: tuple[str, ...] = (
    "bleepingcomputer.com",
    "thehackernews.com",
    "feedburner.com/thehackersnews",
    "krebsonsecurity.com",
    "arstechnica.com",
    "darkreading.com",
    "securityweek.com",
    "sciencedaily.com",
    "technologyreview.com",
    "quantamagazine.org",
    "simonwillison.net",
    "theverge.com",
    "wired.com",
    "techcrunch.com",
    "publico.es",
    "telegraph.co.uk",
    "ground.news",
    "theconversation.com",
    "atlasobscura.com",
    "livescience.com",
    "learningscientists.org",
    "aeon.co",
    "worldhistory.org",
    "blog.duolingo.com",
    "psychologytoday.com",
    "greatergood.berkeley.edu",
    "psyche.co",
    "indiewire.com",
)
TIER1_SOURCE_NAMES: tuple[str, ...] = (
    "nature",
    "science (aaas)",
    "nasa",
    "esa",
    "cern",
    "nih",
    "who",
    "cisa",
    "incibe",
    "google",
    "deepmind",
    "openai",
    "anthropic",
    "meta ai",
    "microsoft",
    "apple",
    "nvidia",
    "project zero",
    "hugging face",
    "reuters",
    "associated press",
    "efe",
    "rtve",
    "bbc",
    "el país",
    "el pais",
    "el mundo",
    "the guardian",
    "abc",
    "eldiario",
    "politico",
    "euronews",
    "mit news",
    "harvard",
    "stat news",
    "maldita",
    "newtral",
    "full fact",
)
TIER2_SOURCE_NAMES: tuple[str, ...] = (
    "bleepingcomputer",
    "the hacker news",
    "krebs on security",
    "ars technica",
    "dark reading",
    "securityweek",
    "sciencedaily",
    "mit technology review",
    "quanta magazine",
    "simon willison",
    "the verge",
    "wired",
    "techcrunch",
    "público",
    "publico",
    "the telegraph",
    "ground news",
)

IMP_CYBER_RE = re.compile(
    r"\b(hack(?:ed|ing|eo|ers?)?|breach(?:ed)?|brecha\s+de\s+(?:datos|seguridad)|data\s+leak|fuga\s+de\s+(?:c[oó]digo|datos)|"
    r"source\s+code\s+(?:leak|stolen|theft|exposed)|robo\s+de\s+c[oó]digo|filtraci[oó]n\s+de\s+c[oó]digo|"
    r"zero[- ]?day|ransomware|cve-\d{4}-\d+|critical\s+vulnerabilit(?:y|ies)|vulnerabilidad\s+cr[ií]tica|"
    r"supply\s+chain\s+attack|ataque\s+a\s+la\s+cadena|ciberataque|cyberattack|exploit(?:ed|ation)?|backdoor|spyware|exfiltrat\w+|compromis(?:ed|o\s+de\s+seguridad))\b",
    flags=re.IGNORECASE,
)
IMP_AI_MODEL_RE = re.compile(
    r"\b(gemini|medgemma|gemma|gpt-?[456]\w*|o[134]-?(?:mini|pro)?|claude(?:\s+\d|\s+code)?|llama\s*[34]|"
    r"grok(?:\s*\d+)?|xai|openai|anthropic|deepmind|antigravity|deepseek|mistral|qwen|alphafold|alphaevolve|codex|veo|sora|"
    r"frontier\s+(?:model|ai)|open[- ]weights|reasoning\s+model|multimodal\s+model|nuevo\s+modelo\s+de\s+ia|modelo\s+fundacional|"
    r"ia\s+cl[ií]nica|medical\s+ai|clinical\s+ai|ai\s+act|ley\s+de\s+ia|ai\s+law)\b",
    flags=re.IGNORECASE,
)
IMP_CLINICAL_AI_RE = re.compile(
    r"\b(medgemma|embeddinggemma|biomedicine|medical\s+ai|clinical\s+ai|ia\s+cl[ií]nica|ia\s+m[eé]dica|diagn[oó]stico\s+cl[ií]nico|healthcare\s+ai|biomedical\s+ai|radiolog|oncolog|alphafold)\b",
    flags=re.IGNORECASE,
)
IMP_SCIENCE_CLINICAL_RE = re.compile(
    r"\b(clinical\s+trial|ensayo\s+cl[ií]nico|phase\s+[23]|fase\s+[23]|crispr|cancer|c[aá]ncer|alzheimer|"
    r"vaccine|vacuna|fusion|fusi[oó]n\s+nuclear|superconductor|quantum|cu[aá]ntic[oa]|exoplanet|exoplaneta|"
    r"james\s+webb|hubble|genome|genoma|antibiotic|antibi[oó]tico|new\s+(?:drug|therapy|material|battery|enzyme|invention)|"
    r"nuevo\s+(?:f[aá]rmaco|tratamiento|material|catalizador|invento)|invention|invento|breakthrough|descubrimiento|hallazgo|peer[- ]reviewed|paper\b|estudio\s+(?:cl[ií]nico|publicado|en\s+nature|en\s+science))\b",
    flags=re.IGNORECASE,
)
IMP_WAR_GEOPOLITICS_RE = re.compile(
    r"\b(war|guerra|airstrike|ataque\s+(?:a[eé]reo|militar)|military\s+strike|bombard(?:eo|ment)|"
    r"missile|misil|invasi[oó]n|invasion|impeachment|ceasefire|alto\s+el\s+fuego|"
    r"armed\s+conflict|conflicto\s+armado|state\s+of\s+war|estado\s+de\s+guerra|crisis\s+diplom[aá]tica)\b",
    flags=re.IGNORECASE,
)
IMP_INSTITUTIONAL_RE = re.compile(
    r"\b(ley\s+|decreto|presupuestos|reforma\s+(?:fiscal|de\s+pensiones)|pensiones|salario\s+m[ií]nimo|\bsmi\b|"
    r"investidura|moci[oó]n\s+de\s+censura|arancel(?:es)?|tariff(?:s)?|sanciones|sanctions|"
    r"tratado|treaty|acuerdo\s+(?:hist[oó]rico|internacional|comercial|de\s+paz)|otan|nato|banco\s+central|\bbce\b|\bfed\b|"
    r"tipos\s+de\s+inter[eé]s|elecciones|tribunal\s+(?:constitucional|supremo)|parlamento|congreso\s+aprueba|cumbre|"
    r"reglamento\s+ue|ai\s+act|ley\s+de\s+ia|ai\s+law|antitrust|multa\s+hist[oó]rica|state\s+of\s+emergency|estado\s+de\s+emergencia|guerra\s+comercial|"
    r"impeachment|war|guerra|airstrike|ataque\s+(?:a[eé]reo|militar)|missile|misil|bombard(?:eo|ment)|invasi[oó]n|invasion|ceasefire|alto\s+el\s+fuego)\b",
    flags=re.IGNORECASE,
)
CAT_HEALTH_STRONG_RE = re.compile(
    r"\b(clinical\s+trial|ensayo\s+cl[ií]nico|cancer|c[aá]ncer|alzheimer|diabetes|vaccine|vacuna|"
    r"antibiotic|antibi[oó]tico|patient(?:s)?|paciente(?:s)?|hospital(?:es)?|public\s+health|salud\s+p[uú]blica|"
    r"infection|infecci[oó]n|disease|enfermedad|drug|f[aá]rmaco|therapy|terapia|mental\s+health|salud\s+mental|"
    r"hypertension|hipertensi[oó]n|heart\s+disease|cardiopat[ií]a|stroke|ictus|dementia|demencia|"
    r"surgery|cirug[ií]a|diagnosis|diagn[oó]stico|oncolog\w*|neurolog\w*|epidemi\w*|virus|mortality|mortalidad|"
    r"nutrition|nutrici[oó]n|obesity|obesidad|pregnancy|embarazo|sleep\s+disorder|trastorno\s+del\s+sue[nñ]o|"
    r"medicine|medicina|clinical|cl[ií]nic[oa]|medical|m[eé]dic[oa]|biomedic\w*)\b",
    flags=re.IGNORECASE,
)
CAT_SPORT_STRONG_RE = re.compile(
    r"\b(football|f[uú]tbol|soccer|champions\s+league|premier\s+league|la\s+liga|nba|nfl|mlb|"
    r"tennis|tenis|formula\s+1|\bf1\b|motogp|olympic|ol[ií]mpic[oa]|match\s+report|partido|"
    r"tournament|torneo|championship|campeonato|copa\s+del\s+rey|world\s+cup|mundial\s+de\s+f[uú]tbol|"
    r"goal(?:keeper)?|gol(?:es)?|portero|transfer\s+window|fichaje|coach|entrenador|"
    r"athlete|atleta|striker|delantero|referee|[aá]rbitro|stadium|estadio|playoffs?|medal|medalla|"
    r"marathon|marat[oó]n|cycling|ciclismo|basketball|baloncesto|workout|entrenamiento\s+deportivo)\b",
    flags=re.IGNORECASE,
)
CAT_SPACE_SCIENCE_STRONG_RE = re.compile(
    r"\b(nasa|esa|spacex|telescope|telescopio|james\s+webb|jwst|hubble|exoplanet|exoplaneta|"
    r"mars|marte|lunar|artemis|orbit(?:al)?|[oó]rbita|galaxy|galaxia|asteroid|asteroide|"
    r"comet|cometa|supernova|black\s+hole|agujero\s+negro|spacecraft|sonda\s+espacial|nave\s+espacial|"
    r"space\s+station|estaci[oó]n\s+espacial|\biss\b|astronaut|astronauta|astronom\w*|astrophys\w*|astrof[ií]s\w*|"
    r"cosmos|cosmic|c[oó]smic[oa]|nebula|nebulosa|solar\s+flare|tormenta\s+solar|rocket\s+launch|"
    r"lanzamiento\s+espacial|perseverance|curiosity\s+rover|voyager|europa\s+clipper|solar\s+system|"
    r"sistema\s+solar|dark\s+matter|materia\s+oscura|gravitational\s+wave|onda\s+gravitacional|space\s+mission|misi[oó]n\s+espacial)\b",
    flags=re.IGNORECASE,
)
CAT_AI_COMPUTE_STRONG_RE = re.compile(
    r"\b(artificial\s+intelligence|inteligencia\s+artificial|machine\s+learning|deep\s+learning|"
    r"neural\s+network|red\s+neuronal|\bllm\b|gpt-?[456]|gemini|claude|llama|grok|mistral|deepseek|"
    r"openai|anthropic|deepmind|chatgpt|copilot|chatbot|language\s+model|modelo\s+de\s+lenguaje|"
    r"cyberattack|ciberataque|ransomware|zero[- ]?day|cve-\d{4}-\d+|data\s+breach|brecha\s+de\s+datos|"
    r"malware|phishing|hack(?:ed|ing|eo)?|software|semiconductor|\bgpu\b|smartphone|iphone|android|windows|linux)\b",
    flags=re.IGNORECASE,
)
VISIBLE_BREAKTHROUGH_LABEL_RE = re.compile(
    r"^(?:nuevo[-_\s]*de[-_\s]*verdad|breakthrough(?:[-_\s]*slot)?)$",
    flags=re.IGNORECASE,
)
IMP_MINOR_UI_RE = re.compile(
    r"\b(minor\s+ui|ui\s+tweak|button\s+color|icon\s+update|hover\s+highlight|terminal\s+title|theme\s+color|"
    r"dark\s+mode\s+tweak|typo\s+fix|css\s+fix|cambio\s+menor\s+de\s+ui|ajuste\s+visual|peque[nñ]o\s+ajuste|"
    r"evento\s+local|local\s+meetup|podcast|newsletter|bolet[ií]n\s+semanal|weekly\s+digest|roundup|book\s+review|"
    r"opin[ií]on|editorial|careers?|job\s+opening|webinar)\b",
    flags=re.IGNORECASE,
)
IMP_MINOR_PATCH_RE = re.compile(
    r"(\b(?:rc\d*|alpha\d*|beta\d*|nightly|canary|snapshot|dev\s+build|patch\s+notes|bugfix\s+only|minor\s+bug\s+fixes)\b|"
    r"\bv?\d+\.\d+\.\d+[-.]?(?:rc|alpha|beta|nightly|canary)\w*)",
    flags=re.IGNORECASE,
)
IMP_NOVELTY_STRONG_RE = re.compile(
    r"\b(launch(?:es|ed)?|lanza|lanzamiento|release[sd]?|announc(?:es|ed|ing)|anuncia|unveil(?:s|ed)?|presenta|"
    r"introduc(?:es|ed)|first[- ]ever|primer[ao]?\s+(?:vez|modelo|ensayo|tratamiento)|discover(?:s|ed|y)|descubre|hallazgo|"
    r"confirm(?:s|ed)?|confirma|disclos(?:es|ed)|revela|publica\s+(?:estudio|paper)|published\s+in|aprueba|aprobado|estrena|major\s+update|actualizaci[oó]n\s+clave)\b",
    flags=re.IGNORECASE,
)
IMP_REACH_HIGH_RE = re.compile(
    r"\b(millions?|millones|billions?|mil\s+millones|global(?:ly)?|mundial|worldwide|internacional|european|europa|\bue\b|\beu\b|"
    r"espa[nñ]a|nacional|ciudadanos|patients?|pacientes|public\s+health|salud\s+p[uú]blica|hospitales|"
    r"developers?|desarrolladores|all\s+users|todos\s+los\s+usuarios|internet|cloud|android|ios|windows|linux|chrome|github|aws|azure|"
    r"google|openai|anthropic|meta|microsoft|apple|nvidia|who|oms|industria\s+global)\b",
    flags=re.IGNORECASE,
)
IMP_URGENCY_CRITICAL_RE = re.compile(
    r"\b(actively\s+exploited|exploit\s+activo|en\s+explotaci[oó]n|zero[- ]?day|parche\s+urgente|emergency\s+patch|"
    r"critical\s+advisory|alerta\s+cr[ií]tica|ongoing\s+(?:attack|breach|incident)|en\s+desarrollo|urgente|patch\s+now|actualiza\s+ya|cve-\d{4}-\d+)\b",
    flags=re.IGNORECASE,
)
IMP_SOCIAL_RUMOR_RE = re.compile(
    r"\b(rumor(?:es)?|se\s+rumorea|sin\s+confirmar|unconfirmed|allegedly\s+leaked|seg[uú]n\s+un\s+tuit|"
    r"viral\s+en\s+(?:tiktok|x|twitter|reddit)|tiktok\s+rumor|reddit\s+rumor|hilo\s+de\s+x|fuentes\s+an[oó]nimas)\b",
    flags=re.IGNORECASE,
)

REPUBLICATION_PHRASE_RE = re.compile(
    r"\b(originally\s+published|first\s+published|re-?published|publicado\s+originalmente|"
    r"publicado\s+por\s+primera\s+vez|republicad[oa]|reeditad[oa]|"
    r"actualizado\s+(?:de|desde)\s+20\d{2}|updated\s+from\s+20\d{2}|"
    r"from\s+the\s+archive|del\s+archivo|re-?run|throwback|"
    r"best\s+of\s+20\d{2}|lo\s+mejor\s+de\s+20\d{2}|revisiting\s+our\s+20\d{2}|"
    r"archive\s+edition)\b",
    flags=re.IGNORECASE,
)
REGULATION_YEAR_RE = re.compile(
    r"\b(?:ue|eu|reglamento|regulation|directive|directiva|ley|real\s+decreto|iso|ieee|rfc)\s*20\d{2}\s*/\s*\d+",
    flags=re.IGNORECASE,
)
EVERGREEN_CURIOSITY_CUE_RE = re.compile(
    r"\b(c[oó]mo\s+funciona|por\s+qu[eé]|qu[eé]\s+es|historia\s+de|origen\s+de|gu[ií]a|"
    r"explicado|explicamos|curiosidad|ciencia\s+de|efecto\s+|paradoja|teorema|misterio|mecanismo|fen[oó]meno|"
    r"filibusterismo|ley\s+d'?hondt|separaci[oó]n\s+de\s+poderes|constituci[oó]n|mito\s+o\s+realidad|"
    r"psicolog[ií]a\s+de|cerebro|evoluci[oó]n\s+de|etimolog[ií]a|arqueolog[ií]a|civilizaci[oó]n|"
    r"inter[eé]s\s+compuesto|sesgo\s+cognitivo|"
    r"how\s+(?:to|the|do|does|did|our|a|an|[a-z]+\s+(?:works?|shapes?|affects?|forms?|changes?|helps?|creates?|keeps?|makes?|evolved|builds?|drives?))|"
    r"why\s+(?:do|does|did|we|the|some|our|humans|animals|people|[a-z]+\s+(?:is|are|matters?|happens?|works?))|"
    r"what\s+is|what\s+makes|history\s+of|origin\s+of|guide\s+to|explained|the\s+science\s+of|deep\s+dive|"
    r"secret\s+history|fascinating|phenomenon|psychology\s+of|brain\s+science|cognitive|paradox|theorem|"
    r"mechanism|evolution\s+of|ancient|archaeolog|etymolog|linguistic|philosophy\s+of|behind\s+the|"
    r"curious|hidden\s+history|mystery\s+of|surprising\s+science|compound\s+interest)\b",
    flags=re.IGNORECASE,
)
EPHEMERAL_BREAKING_RE = re.compile(
    r"\b(en\s+directo|minuto\s+a\s+minuto|[uú]ltima\s+hora|breaking\s+news|live\s+updates?|"
    r"marcador\s+de\s+hoy|resultados?\s+de\s+hoy|jornada\s+\d+|match\s+report)\b",
    flags=re.IGNORECASE,
)
CURIOSITY_ANTI_CYBER_RE = re.compile(
    r"\b(hack(?:ed|ing|eo|ers?)?|breach(?:ed)?|brecha(?:\s+de\s+(?:datos|seguridad))?|data\s+leak|"
    r"fuga\s+de\s+(?:c[oó]digo|datos)|source\s+code\s+(?:leak|stolen|theft|exposed)|robo\s+de\s+c[oó]digo|"
    r"filtraci[oó]n\s+de\s+(?:c[oó]digo|datos)|zero[- ]?day|ransomware|cve-\d{4}-\d+|vulnerabilit(?:y|ies)|"
    r"vulnerabilidad(?:es)?|supply\s+chain\s+attack|ciberataque|cyberattack|exploit(?:ed|ation)?|backdoor|"
    r"spyware|phishing|malware|trojan|botnet|ddos|security\s+(?:flaw|patch|advisory)|fallo\s+de\s+seguridad|"
    r"parche\s+de\s+seguridad|alerta\s+de\s+seguridad|cibercrimen|cisa|incibe)\b",
    flags=re.IGNORECASE,
)
CURIOSITY_ANTI_POLITICS_CURRENT_RE = re.compile(
    r"\b(elecciones|comicios|urnas|encuesta\s+electoral|sondeo\s+electoral|campa[nñ]a\s+electoral|"
    r"voto\s+por\s+correo|elecciones\s+primarias|primarias\s+(?:electorales|del\s+partido|del\s+psoe|del\s+pp|dem[oó]cratas|republicanas)|"
    r"refer[eé]ndum|moci[oó]n\s+de\s+censura|investidura|consejo\s+de\s+ministros|"
    r"rueda\s+de\s+prensa|dimite|dimisi[oó]n|confirma\s+el\s+apoyo|apoyo\s+parlamentario|pacto\s+de\s+gobierno|"
    r"coalici[oó]n\s+de\s+gobierno|presupuestos\s+prorrogados|guerra\s+comercial|aranceles\s+(?:de|a|contra|impuestos)|"
    r"sanciones\s+(?:a|contra|de)|alto\s+el\s+fuego|ataque\s+a[eé]reo|bombardeo|declaraciones\s+de|"
    r"cumbre\s+de\s+la\s+otan|presidential\s+election|general\s+election|midterm\s+election|election\s+results?|"
    r"poll\s+shows?|polling\s+data|prime\s+minister|white\s+house\s+(?:announces|says)|congress\s+votes?|"
    r"senate\s+passes?|tariff\s+hike|sanctions\s+against|ceasefire|airstrike|cabinet\s+reshuffle|opposition\s+leader|"
    r"partido\s+popular|psoe|vox|partido\s+sumar|coalici[oó]n\s+sumar|yolanda\s+d[ií]az|feij[oó]o|abascal|s[aá]nchez|trump|biden|macron|putin|zelenski|zelensky|netanyahu)\b",
    flags=re.IGNORECASE,
)
CURIOSITY_ANTI_SPORTS_SCORES_RE = re.compile(
    r"\b(marcador(?:\s+final|\s+de\s+hoy)?|resultado\s+del\s+partido|resultados?\s+de\s+(?:hoy|ayer)|jornada\s+\d+|"
    r"golea\s+a|vence\s+a|derrota\s+a|empata\s+(?:ante|contra|con)|\b\d+\s*-\s*\d+\b\s+(?:ante|contra|en\s+la|vs)|"
    r"clasificaci[oó]n\s+de\s+la\s+liga|champions\s+league|fichaje\s+de|lesi[oó]n\s+de|alineaci[oó]n\s+oficial|"
    r"match\s+report|final\s+score|beats\s+\w+\s+\d+-\d+|post[- ]match|transfer\s+window|injury\s+update|"
    r"box\s+score|playoffs?\s+game\s+\d+)\b",
    flags=re.IGNORECASE,
)
CURIOSITY_ANTI_MARKETS_RE = re.compile(
    r"\b(cotizaci[oó]n|ibex\s*35|wall\s+street|dow\s+jones|s&p\s*500|nasdaq|bolsa\s+(?:cierra|abre|sube|cae)|"
    r"acciones\s+(?:suben|caen|se\s+desploman)|bitcoin\s+(?:sube|cae|supera)|precio\s+del\s+petr[oó]leo|"
    r"resultados?\s+trimestral(?:es)?|earnings\s+report|quarterly\s+earnings|stock\s+(?:plunges|surges|jumps|drops|rallies)|"
    r"shares\s+(?:jump|drop|slide|surge)|market\s+(?:close|rally|selloff)|q[1-4]\s+20\d{2}\s+(?:results|earnings)|ipo\s+filing)\b",
    flags=re.IGNORECASE,
)
CURIOSITY_ANTI_BREAKING_PRODUCT_RE = re.compile(
    r"\b(en\s+directo|minuto\s+a\s+minuto|[uú]ltima\s+hora|breaking\s+news|live\s+updates?|just\s+announced|"
    r"acaba\s+de\s+(?:anunciar|lanzar|presentar)|lanzamiento\s+(?:hoy|ayer)|lanzad[oa]\s+ayer|disponible\s+hoy|"
    r"press\s+release|comunicado\s+de\s+prensa|release\s+notes|changelog|notas\s+de\s+la\s+versi[oó]n|"
    r"\bv?\d+\.\d+\.\d+\b|\b(?:rc\d+|alpha\d+|beta\d+|nightly)\b|pricing\s+update|now\s+available|"
    r"rolling\s+out\s+today|launches\s+today|unveils\s+new\s+product|announces\s+new\s+pricing|disponible\s+desde\s+hoy)\b",
    flags=re.IGNORECASE,
)
CURIOSITY_ELIGIBLE_EXPLAINER_SOURCE_IDS = frozenset(
    {
        "nih-news-in-health",
        "medlineplus-new",
        "sciencedaily-health",
        "archaeology-magazine",
        "quanta-magazine",
        "the-economist-finance",
        "npr-business",
    }
)

AD_PROMO_RE = re.compile(
    r"\b(sponsored|patrocinad[oa]|publicidad|advertorial|branded\s+content|partner\s+content|"
    r"paid\s+post|promoci[oó]n\s+comercial|descuento|cup[oó]n|oferta\s+flash|black\s+friday|"
    r"cyber\s+monday|suscr[ií]bete\s+ahora|reg[ií]strate\s+gratis|webinar\s+gratis|compra\s+ahora|"
    r"save\s+\d+%|limited[- ]time\s+deal|promo\s+code|affiliate)\b",
    flags=re.IGNORECASE,
)
CLICKBAIT_RE = re.compile(
    r"\b(no\s+vas\s+a\s+creer|te\s+sorprender[aá]|lo\s+que\s+nadie\s+te\s+cuenta|secreto\s+revelado|"
    r"impactante|imperdible|brutal\s+truco|esc[aá]ndalo\s+total|you\s+won'?t\s+believe|"
    r"shocking|mind[- ]?blowing|doctors\s+hate|this\s+one\s+weird\s+trick|must\s+see)\b",
    flags=re.IGNORECASE,
)
UNVERIFIED_RUMOR_RE = re.compile(
    r"\b(rumor(es)?|se\s+rumorea|filtrado\s+sin\s+confirmar|sin\s+confirmar|fuentes\s+an[oó]nimas|"
    r"unconfirmed\s+rumor|allegedly\s+leaked|gossip|cotilleo|chisme)\b",
    flags=re.IGNORECASE,
)
FACT_CUE_RE = re.compile(
    r"(\d+%|\d+[.,]\d+|\b(202[0-9]|19\d\d)\b|\bestudio\b|\binforme\b|\bpaper\b|\bdatos\b|"
    r"\bley\b|\bdecreto\b|\bpresupuesto|\beleccion|\bverific|\bfact[- ]?check|\brelease\b|"
    r"\bv\d+\.\d+|\bapi\b|\bsdk\b|\bstudy\b|\breport\b|\bresearch\b|\bofficial\b|\blanzamiento\b)",
    flags=re.IGNORECASE,
)

USER_AGENT = "SwipeNewsBot/3.0 (https://github.com/swipe-app; editorial@swipe.app) Python-urllib/3"
AI_IMAGE_CREDIT = "Ilustración generada por IA · Swipe"

CATEGORY_LABELS: dict[str, str] = {
    "ia": "IA y tecnología",
    "ciencia": "Ciencia",
    "historia": "Historia",
    "geografia": "Geografía",
    "economia": "Economía y dinero",
    "psicologia": "Psicología",
    "salud": "Salud y hábitos",
    "deporte": "Deporte",
    "cine": "Cine",
    "musica": "Música",
    "idiomas": "Idiomas",
    "matematicas": "Matemáticas",
    "filosofia": "Filosofía",
    "productividad": "Productividad",
    "estudios": "Estudios",
    "curiosidades": "Curiosidades",
    "politica": "Política",
}

POLITICS_TYPE_LABELS: dict[str, str] = {
    "espana": "España",
    "internacional": "Internacional",
    "economia_politica": "Economía política",
    "elecciones": "Elecciones",
    "instituciones": "Instituciones",
    "fact_check": "Fact-check",
}
VALID_POLITICS_TYPES = frozenset(POLITICS_TYPE_LABELS.keys())
POLITICS_BIAS_LABELS: dict[str, str] = {
    "izquierda": "Izquierda / Centro-izquierda",
    "centro": "Centro",
    "derecha": "Derecha / Centro-derecha",
    "fact_check": "Verificación independiente",
    "agregador": "Agregador de sesgos",
}
VALID_POLITICS_BIASES = frozenset(POLITICS_BIAS_LABELS.keys())
VALID_FACT_CHECK_STATUSES = frozenset({"Verificado", "En contexto", "Disputado"})
GROUND_NEWS_URL = "https://ground.news/"

LEGACY_CATEGORY_MAP: dict[str, str] = {
    "tecnologia": "ia",
    "habitos": "salud",
    "desarrollo": "psicologia",
}

VALID_KINDS = frozenset({"news", "evergreen"})
VALID_INTERACTION_TYPES = frozenset({"hotspots", "compare", "parallax"})
VALID_IMAGE_STATUSES = frozenset({"pending", "ready", "failed"})
VALID_STORY_TEMPLATES = frozenset({
    "globo",
    "grafica",
    "red",
    "comparativa",
    "linea-tiempo",
    "orbita",
    "objeto",
})
VALID_STORY_ROLES = frozenset({"hook", "what", "why", "closing"})
VALID_STORY_V2_SCENES = frozenset({
    "laboratorio",
    "oficina-tech",
    "espacio",
    "ciudad",
    "naturaleza",
    "aula",
    "neutro",
})
VALID_STORY_V2_ROLES = frozenset({"hook", "banter", "demo", "closing"})
VALID_STORY_V2_SPEAKERS = frozenset({"cora", "naro"})
VALID_STORY_V2_CAMERAS = frozenset({"general", "medio", "primer_plano"})
VALID_STORY_V2_FACINGS = frozenset({"cora", "naro", "camera", "prop"})
VALID_STORY_V2_EXPRESSIONS = frozenset({"normal", "sorpresa", "duda", "alegria", "enfado", "guino"})
VALID_STORY_V2_GESTURES = frozenset({"senalar", "encoger_hombros", "saludar", "sujetar", "teclear", "celebrar"})
VALID_STORY_V2_SFX = frozenset({"", "pop", "whoosh", "ding", "boing"})
STORY_MAX_SUBTITLE_WORDS = 12
STORY_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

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
# Normalización de categorías, URLs, titulares y deduplicación
# ---------------------------------------------------------------------------


def normalize_category(raw_category: str | None) -> str:
    """Normaliza una categoría a uno de los 17 slugs oficiales (mapea alias antiguos)."""
    slug = str(raw_category or "ia").strip().lower()
    mapped = LEGACY_CATEGORY_MAP.get(slug, slug)
    return mapped if mapped in CATEGORY_LABELS else "ia"


def classify_entry_category(
    title: str,
    excerpt: str,
    source_category: str | None,
    domain_tags: list[str] | None = None,
) -> str:
    """Corrige asignaciones erróneas conocidas entre categoría de fuente y contenido:
    - Evita que noticias de salud/medicina caigan en `deporte` (ej. ScienceDaily Fitness).
    - Evita que noticias de ciencia espacial/astronomía caigan en `ia` (ej. Ars Technica / MIT Tech Review / Xataka).
    """
    cat = normalize_category(source_category)
    combined = f"{title or ''} {excerpt or ''}".strip()
    if not combined:
        return cat

    if cat == "deporte":
        has_health = bool(CAT_HEALTH_STRONG_RE.search(combined))
        has_sport = bool(CAT_SPORT_STRONG_RE.search(combined))
        if has_health and not has_sport:
            return "salud"

    if cat == "ia":
        tags_lower = {str(t).strip().lower() for t in (domain_tags or []) if str(t).strip()}
        has_space = bool(CAT_SPACE_SCIENCE_STRONG_RE.search(combined)) or ("space" in tags_lower)
        has_ai_or_cyber = bool(CAT_AI_COMPUTE_STRONG_RE.search(combined)) or bool(IMP_CYBER_RE.search(combined))
        if has_space and not has_ai_or_cyber:
            return "ciencia"

    return cat


def normalize_politics_type(raw_type: str | None, fallback: str = "espana") -> str:
    """Normaliza un subtipo de Política a uno de los 6 slugs oficiales."""
    slug = str(raw_type or "").strip().lower().replace("-", "_").replace(" ", "_")
    aliases = {
        "españa": "espana",
        "economia": "economia_politica",
        "factcheck": "fact_check",
        "verificacion": "fact_check",
    }
    slug = aliases.get(slug, slug)
    if slug in VALID_POLITICS_TYPES:
        return slug
    fb = str(fallback or "espana").strip().lower()
    return fb if fb in VALID_POLITICS_TYPES else "espana"


def infer_politics_type(text: str = "", source_type: str = "", source_bias: str = "") -> str:
    """Infiere el subtipo de Política priorizando metadato de fuente o señales del texto."""
    if source_bias == "fact_check":
        return "fact_check"
    if source_type and source_type in VALID_POLITICS_TYPES:
        return source_type
    norm = normalize_title(text)
    if any(k in norm for k in ("bulo", "desinformacion", "fact check", "verificado", "deepfake", "maldita", "newtral")):
        return "fact_check"
    if any(k in norm for k in ("eleccion", "comicios", "urnas", "escanos", "dhondt", "encuesta", "voto")):
        return "elecciones"
    if any(k in norm for k in ("arancel", "presupuesto", "impuesto", "pib", "inflacion", "deficit", "fiscal")):
        return "economia_politica"
    if any(k in norm for k in ("tribunal", "constitucional", "cgpj", "parlamento", "senado", "estado de derecho", "jueces")):
        return "instituciones"
    if any(k in norm for k in ("otan", "bruselas", "onu", "geopolitica", "ue", "washington", "china", "rusia", "europa")):
        return "internacional"
    return "espana"


def sanitize_politics_metadata(
    raw_politics: Any,
    *,
    source_name: str = "Fuente verificada",
    source_url: str = "",
    source_bias: str = "",
    fallback_type: str = "espana",
    headline: str = "",
) -> dict[str, Any]:
    """Sanitiza y garantiza el contrato completo `politics` para piezas de Política."""
    obj = raw_politics if isinstance(raw_politics, dict) else {}
    p_type = normalize_politics_type(
        obj.get("type") or obj.get("politics_type"),
        fallback=infer_politics_type(headline, fallback_type, source_bias),
    )
    type_label = POLITICS_TYPE_LABELS[p_type]
    gn_url = normalize_url(str(obj.get("ground_news_url") or "")) or GROUND_NEWS_URL
    if not gn_url.startswith(("http://", "https://")):
        gn_url = GROUND_NEWS_URL

    raw_dist = obj.get("bias_distribution") if isinstance(obj.get("bias_distribution"), dict) else {}
    try:
        d_left = max(0, min(100, int(round(float(raw_dist.get("left", 35))))))
        d_center = max(0, min(100, int(round(float(raw_dist.get("center", 30))))))
        d_right = max(0, min(100, int(round(float(raw_dist.get("right", 35))))))
    except (TypeError, ValueError):
        d_left, d_center, d_right = 35, 30, 35
    total_d = d_left + d_center + d_right
    if total_d <= 0:
        d_left, d_center, d_right = 35, 30, 35
    elif total_d != 100:
        d_left = round((d_left / total_d) * 100)
        d_center = round((d_center / total_d) * 100)
        d_right = max(0, 100 - d_left - d_center)

    side_defaults = {
        "izquierda": ("Enfoque izquierda", "Izquierda / Centro-izquierda"),
        "centro": ("Enfoque centro", "Centro"),
        "derecha": ("Enfoque derecha", "Derecha / Centro-derecha"),
    }
    perspectives: list[dict[str, str]] = []
    seen_sides: set[str] = set()
    raw_persp = obj.get("perspectives")
    if isinstance(raw_persp, list):
        for p in raw_persp:
            if not isinstance(p, dict):
                continue
            side = str(p.get("side") or "").strip().lower()
            if side not in side_defaults or side in seen_sides:
                continue
            framing = str(p.get("framing") or "").strip()[:260]
            if not framing:
                continue
            def_side_label, def_bias_label = side_defaults[side]
            outlet = str(p.get("outlet") or source_name or "Medios contrastados").strip()[:80]
            p_url = normalize_url(str(p.get("url") or "")) or normalize_url(source_url) or gn_url
            perspectives.append(
                {
                    "side": side,
                    "side_label": str(p.get("side_label") or def_side_label).strip()[:40],
                    "outlet": outlet,
                    "bias_label": str(p.get("bias_label") or def_bias_label).strip()[:48],
                    "framing": framing,
                    "url": p_url,
                }
            )
            seen_sides.add(side)

    safe_src_url = normalize_url(source_url) or gn_url
    if "izquierda" not in seen_sides:
        perspectives.append(
            {
                "side": "izquierda",
                "side_label": "Enfoque izquierda",
                "outlet": source_name if source_bias == "izquierda" else "Cobertura centro-izquierda (Ground News)",
                "bias_label": POLITICS_BIAS_LABELS["izquierda"],
                "framing": f"Según medios de centro-izquierda, el foco de «{headline[:90]}» se centra en el impacto social e institucional y la protección de servicios públicos.",
                "url": safe_src_url if source_bias == "izquierda" else gn_url,
            }
        )
    if "derecha" not in seen_sides:
        perspectives.append(
            {
                "side": "derecha",
                "side_label": "Enfoque derecha",
                "outlet": source_name if source_bias == "derecha" else "Cobertura centro-derecha (Ground News)",
                "bias_label": POLITICS_BIAS_LABELS["derecha"],
                "framing": f"Según medios de centro-derecha, el análisis de «{headline[:90]}» prioriza la seguridad jurídica, la estabilidad económica y el control institucional.",
                "url": safe_src_url if source_bias == "derecha" else gn_url,
            }
        )

    raw_fc = obj.get("fact_check") if isinstance(obj.get("fact_check"), dict) else {}
    fc_status = str(raw_fc.get("status") or "En contexto").strip()
    if fc_status not in VALID_FACT_CHECK_STATUSES:
        fc_status = "En contexto"
    fc_summary = str(raw_fc.get("summary") or "").strip()[:260] or (
        "Los datos principales están atribuidos a fuentes primarias verificables y pueden contrastarse en Ground News y verificadores independientes."
    )
    fc_source = str(raw_fc.get("source_name") or "Maldita.es / Newtral / Ground News").strip()[:80]
    fc_url = normalize_url(str(raw_fc.get("url") or "")) or gn_url
    fact_check = {
        "status": fc_status,
        "summary": fc_summary,
        "source_name": fc_source,
        "url": fc_url,
    }

    sources: list[dict[str, str]] = []
    seen_src_urls: set[str] = set()
    raw_sources = obj.get("sources")
    if isinstance(raw_sources, list):
        for s in raw_sources:
            if not isinstance(s, dict):
                continue
            s_name = str(s.get("name") or "").strip()[:80]
            s_url = normalize_url(str(s.get("url") or ""))
            if not s_name or not s_url or s_url in seen_src_urls:
                continue
            s_bias = str(s.get("bias") or "centro").strip().lower()
            if s_bias not in VALID_POLITICS_BIASES:
                s_bias = "centro"
            sources.append(
                {
                    "name": s_name,
                    "bias": s_bias,
                    "bias_label": str(s.get("bias_label") or POLITICS_BIAS_LABELS[s_bias]).strip()[:48],
                    "url": s_url,
                }
            )
            seen_src_urls.add(s_url)

    if safe_src_url and safe_src_url not in seen_src_urls and source_name:
        norm_bias = source_bias if source_bias in VALID_POLITICS_BIASES else "centro"
        sources.insert(
            0,
            {
                "name": source_name[:80],
                "bias": norm_bias,
                "bias_label": POLITICS_BIAS_LABELS[norm_bias],
                "url": safe_src_url,
            },
        )
        seen_src_urls.add(safe_src_url)
    if gn_url not in seen_src_urls:
        sources.append(
            {
                "name": "Ground News",
                "bias": "agregador",
                "bias_label": POLITICS_BIAS_LABELS["agregador"],
                "url": gn_url,
            }
        )

    return {
        "type": p_type,
        "type_label": type_label,
        "ground_news_url": gn_url,
        "bias_distribution": {"left": d_left, "center": d_center, "right": d_right},
        "perspectives": perspectives[:3],
        "fact_check": fact_check,
        "sources": sources[:6],
    }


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


class _EuropeMadridFallbackTz(tzinfo):
    """Fallback puro stdlib para Europe/Madrid (CET +1 / CEST +2) si falta tzdata en Windows."""

    @staticmethod
    def _last_sunday_utc(year: int, month: int) -> datetime:
        next_month = datetime(year + 1, 1, 1, 1, 0, tzinfo=timezone.utc) if month == 12 else datetime(year, month + 1, 1, 1, 0, tzinfo=timezone.utc)
        last_day = next_month - timedelta(days=1)
        days_back = (last_day.weekday() + 1) % 7  # Sunday == 6 -> 0
        return last_day - timedelta(days=days_back)

    def _is_cest(self, dt: datetime | None) -> bool:
        if dt is None:
            return False
        utc_dt = dt.replace(tzinfo=timezone.utc) - timedelta(hours=1)
        start = self._last_sunday_utc(utc_dt.year, 3)
        end = self._last_sunday_utc(utc_dt.year, 10)
        return start <= utc_dt < end

    def utcoffset(self, dt: datetime | None) -> timedelta:
        return timedelta(hours=2 if self._is_cest(dt) else 1)

    def dst(self, dt: datetime | None) -> timedelta:
        return timedelta(hours=1 if self._is_cest(dt) else 0)

    def tzname(self, dt: datetime | None) -> str:
        return "CEST" if self._is_cest(dt) else "CET"


def get_spain_tz() -> tzinfo:
    """Devuelve la zona horaria oficial Europe/Madrid (con fallback stdlib si falta tzdata)."""
    try:
        return ZoneInfo("Europe/Madrid")
    except (ZoneInfoNotFoundError, KeyError, OSError):
        return _EuropeMadridFallbackTz()


def get_spain_dates(now: datetime | None = None) -> tuple[str, str]:
    """Devuelve `(spain_today, spain_yesterday)` en formato YYYY-MM-DD para Europe/Madrid."""
    spain_tz = get_spain_tz()
    ref = now if now is not None else datetime.now(timezone.utc)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=timezone.utc)
    local_now = ref.astimezone(spain_tz)
    today_date = local_now.date()
    yesterday_date = today_date - timedelta(days=1)
    return today_date.strftime("%Y-%m-%d"), yesterday_date.strftime("%Y-%m-%d")


def to_spain_date_str(
    raw_date: str | None,
    *,
    now: datetime | None = None,
    fallback: str | None = None,
) -> str:
    """Convierte una fecha ISO-8601 / RFC-2822 / YYYY-MM-DD al día civil YYYY-MM-DD en Europe/Madrid."""
    default_day = fallback if fallback is not None else get_spain_dates(now)[0]
    if not raw_date:
        return default_day

    cleaned = str(raw_date).strip()
    if not cleaned:
        return default_day
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", cleaned):
        return cleaned

    spain_tz = get_spain_tz()
    iso_candidate = cleaned.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is not None:
            dt = dt.astimezone(spain_tz)
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        pass

    try:
        dt = email.utils.parsedate_to_datetime(cleaned)
        if dt is not None:
            if dt.tzinfo is not None:
                dt = dt.astimezone(spain_tz)
            return dt.strftime("%Y-%m-%d")
    except (TypeError, ValueError):
        pass

    match = re.search(r"(\d{4}-\d{2}-\d{2})", cleaned)
    if match:
        return match.group(1)

    return default_day


def parse_publication_date(raw_date: str | None) -> str:
    """Convierte fechas RSS (RFC 2822) o Atom (ISO-8601) a formato YYYY-MM-DD en hora de España."""
    return to_spain_date_str(raw_date)


def detect_old_republication(
    entry: dict[str, Any],
    *,
    reference_date: str | None = None,
) -> tuple[bool, str]:
    """Detecta republicaciones viejas con fecha nueva en RSS/Atom.

    Descarta entradas cuya URL o texto contenga años anteriores (`2015..target_year-1`,
    p. ej. `2015..2025` cuando `spain_yesterday` es `2026`) o frases explícitas de
    republicación (`originally published`, `republished`, `publicado originalmente`,
    `actualizado de 2024`, `from the archive`, `re-run`), registrando `republicacion_vieja`.
    """
    ref_day = reference_date or get_spain_dates()[1]
    try:
        ref_date_obj = datetime.strptime(str(ref_day)[:10], "%Y-%m-%d").date()
        target_year = ref_date_obj.year
    except ValueError:
        ref_date_obj = datetime.now(timezone.utc).date()
        target_year = ref_date_obj.year

    # Cruce de año nuevo (ej. 1–7 de enero de 2027): un artículo de finales de diciembre de 2026
    # con URL /2026/12/... NO es una republicación vieja.
    allow_prev_year = False
    pub_raw = str(entry.get("published_at") or "")[:10]
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", pub_raw):
        try:
            pub_date_obj = datetime.strptime(pub_raw, "%Y-%m-%d").date()
            if pub_date_obj.year == target_year - 1 and 0 <= (ref_date_obj - pub_date_obj).days <= 31:
                allow_prev_year = True
        except ValueError:
            allow_prev_year = False
    min_fresh_year = target_year - 1 if allow_prev_year else target_year

    url_str = str(entry.get("canonical_url") or entry.get("source_url") or "").strip()
    title = str(entry.get("raw_title") or entry.get("headline") or "").strip()
    excerpt = str(entry.get("excerpt") or "").strip()
    combined_text = f"{title} {excerpt}".strip()

    if REPUBLICATION_PHRASE_RE.search(combined_text):
        return True, "republicacion_vieja"

    # 1) Año antiguo en la ruta/slug de la URL (ej. /2023/05/post o -2024/)
    if url_str:
        parsed_url = urllib.parse.urlsplit(url_str)
        url_check_part = f"{parsed_url.path} {parsed_url.query}"
        for yr_match in re.finditer(r"(?<![0-9])(20\d{2})(?![0-9])", url_check_part):
            yr = int(yr_match.group(1))
            if 2015 <= yr < min_fresh_year:
                return True, "republicacion_vieja"

    # 2) Año antiguo en titular o en texto (excluyendo códigos legislativos tipo "UE 2024/1689")
    cleaned_title = REGULATION_YEAR_RE.sub(" ", title)
    for yr_match in re.finditer(r"(?<![0-9])(20\d{2})(?![0-9])", cleaned_title):
        yr = int(yr_match.group(1))
        if 2015 <= yr < min_fresh_year:
            return True, "republicacion_vieja"

    cleaned_excerpt = REGULATION_YEAR_RE.sub(" ", excerpt)
    for yr_match in re.finditer(
        r"(?:\b(?:en|de|desde|in|from|since|copyright|©|updated|actualizado|published|publicado)\s+|\(|\[|\b\d{1,2}[/-]\d{1,2}[/-])(20\d{2})(?![0-9])"
        r"|(?<![0-9])(20\d{2})-\d{2}-\d{2}",
        cleaned_excerpt,
        flags=re.IGNORECASE,
    ):
        yr_str = yr_match.group(1) or yr_match.group(2)
        if yr_str:
            yr = int(yr_str)
            if 2015 <= yr < min_fresh_year:
                return True, "republicacion_vieja"

    return False, ""


def is_disallowed_in_curiosities(entry: dict[str, Any]) -> tuple[bool, str]:
    """Filtro estricto anti-noticia para Curiosidades:
    rechaza actualidad política, elecciones, hackeos/CVEs/vulnerabilidades/brechas,
    resultados deportivos, cotizaciones bursátiles, comunicados de producto de última hora y rumores.
    """
    if not isinstance(entry, dict):
        return True, "curiosidad_invalida"
    title = str(entry.get("raw_title") or entry.get("headline") or "").strip()
    beats = entry.get("summary_beats")
    beats_text = " ".join(str(b) for b in beats if b) if isinstance(beats, list) else ""
    excerpt = str(entry.get("excerpt") or beats_text or entry.get("takeaway") or "").strip()
    combined = f"{title} {excerpt}".strip()
    domain_tags_raw = entry.get("domain_tags")
    domain_tags = (
        [str(t).strip().lower() for t in domain_tags_raw if str(t).strip()]
        if isinstance(domain_tags_raw, list)
        else []
    )
    category = normalize_category(str(entry.get("category") or "ia"))
    pol_obj = entry.get("politics") if isinstance(entry.get("politics"), dict) else {}
    politics_type = str(entry.get("politics_type") or pol_obj.get("type") or "").strip().lower()

    if (
        any(t in ("cybersecurity", "hacks", "security", "ciberseguridad") for t in domain_tags)
        or IMP_CYBER_RE.search(combined)
        or CURIOSITY_ANTI_CYBER_RE.search(combined)
    ):
        return True, "curiosidad_rechazada_ciberseguridad"
    if CURIOSITY_ANTI_POLITICS_CURRENT_RE.search(combined):
        return True, "curiosidad_rechazada_politica_actualidad"
    if category == "politica" and politics_type == "elecciones":
        return True, "curiosidad_rechazada_elecciones"
    if CURIOSITY_ANTI_SPORTS_SCORES_RE.search(combined):
        return True, "curiosidad_rechazada_deporte_resultado"
    if CURIOSITY_ANTI_MARKETS_RE.search(combined):
        return True, "curiosidad_rechazada_cotizacion"
    if EPHEMERAL_BREAKING_RE.search(combined) or CURIOSITY_ANTI_BREAKING_PRODUCT_RE.search(combined):
        return True, "curiosidad_rechazada_comunicado_ultima_hora"
    if UNVERIFIED_RUMOR_RE.search(combined) or IMP_SOCIAL_RUMOR_RE.search(combined):
        return True, "curiosidad_rechazada_rumor"
    return False, ""


def is_evergreen_curiosity_candidate(
    entry: dict[str, Any],
    source: dict[str, Any] | None = None,
) -> bool:
    """Determina si una entrada corresponde a una curiosidad verificada (Tier 1-2,
    enlace oficial/del medio visible, filtro estricto anti-noticia y divulgación atemporal).
    """
    if not isinstance(entry, dict):
        return False
    src_url = normalize_url(str(entry.get("canonical_url") or entry.get("source_url") or ""))
    src_name = str(entry.get("source_name") or ((source or {}).get("name") if isinstance(source, dict) else "") or "").strip()
    if not src_url or not src_name:
        return False

    # Exige fuente fiable Tier 1 o Tier 2 (sin relleno Tier 3 ni redes sociales como prueba única)
    if infer_source_tier(entry, source) > 2:
        return False

    disallowed, _reason = is_disallowed_in_curiosities(entry)
    if disallowed:
        return False

    content_kind = str(
        entry.get("content_kind") or ((source or {}).get("content_kind") if isinstance(source, dict) else None) or "news"
    ).strip().lower()
    title = str(entry.get("raw_title") or entry.get("headline") or "").strip()
    excerpt = str(entry.get("excerpt") or "").strip()
    combined = f"{title} {excerpt}".strip()
    category = normalize_category(str(entry.get("category") or ((source or {}).get("category") if isinstance(source, dict) else None) or "ia"))

    if content_kind == "evergreen":
        if category == "politica":
            return bool(EVERGREEN_CURIOSITY_CUE_RE.search(combined))
        return True
    if content_kind == "both":
        return bool(EVERGREEN_CURIOSITY_CUE_RE.search(combined))
    source_id = str(entry.get("source_id") or ((source or {}).get("id") if isinstance(source, dict) else "") or "").strip().lower()
    if content_kind == "news" and source_id in CURIOSITY_ELIGIBLE_EXPLAINER_SOURCE_IDS:
        return bool(EVERGREEN_CURIOSITY_CUE_RE.search(title))
    return False


def importance_tier_from_score(score: int | float) -> str:
    """Devuelve 'major' (>= 78), 'high' (>= 60) o 'normal' (< 60)."""
    val = int(round(float(score)))
    if val >= IMPORTANCE_MAJOR_THRESHOLD:
        return "major"
    if val >= IMPORTANCE_HIGH_THRESHOLD:
        return "high"
    return "normal"


def infer_source_tier(entry: dict[str, Any], source: dict[str, Any] | None = None) -> int:
    """Determina el tier de fiabilidad de la fuente (1=primaria/agencia/referencia, 2=especializada, 3=secundaria)."""
    raw_tier = (source or {}).get("source_tier") if isinstance(source, dict) else None
    if raw_tier is None:
        raw_tier = entry.get("source_tier")
    if raw_tier in (1, 2, 3, "1", "2", "3"):
        return int(raw_tier)

    url_lower = str(
        entry.get("canonical_url")
        or entry.get("source_url")
        or ((source or {}).get("site_url") if isinstance(source, dict) else "")
        or ((source or {}).get("rss_url") if isinstance(source, dict) else "")
        or ""
    ).lower()
    name_lower = str(
        entry.get("source_name")
        or ((source or {}).get("name") if isinstance(source, dict) else "")
        or ""
    ).lower()

    if any(dom in url_lower for dom in TIER1_SOURCE_DOMAINS) or any(nm in name_lower for nm in TIER1_SOURCE_NAMES):
        return 1
    if any(dom in url_lower for dom in TIER2_SOURCE_DOMAINS) or any(nm in name_lower for nm in TIER2_SOURCE_NAMES):
        return 2
    return 3


def compute_editorial_importance(
    entry: dict[str, Any],
    source: dict[str, Any] | None = None,
    *,
    reference_now: datetime | None = None,
) -> dict[str, Any]:
    """Motor determinista de Importancia Real en 5 ejes (0..100):
    1) Impacto (0..28)
    2) Novedad (0..22)
    3) Alcance (0..18)
    4) Urgencia (0..12)
    5) Fiabilidad de fuente (0..20)
    Penaliza notas menores (UI, eventos locales, podcasts, patch rc/alpha/nightly) y rumores.
    """
    title = str(entry.get("raw_title") or entry.get("headline") or "").strip()
    beats = entry.get("summary_beats")
    beats_text = " ".join(str(b) for b in beats if b) if isinstance(beats, list) else ""
    excerpt = str(entry.get("excerpt") or beats_text or entry.get("takeaway") or "").strip()
    domain_tags_raw = (source or {}).get("domain_tags") if isinstance(source, dict) else entry.get("domain_tags")
    domain_tags = (
        [str(t).strip().lower() for t in domain_tags_raw if str(t).strip()]
        if isinstance(domain_tags_raw, list)
        else []
    )
    combined = f"{title} {excerpt}".strip()
    category = normalize_category(str(entry.get("category") or (source or {}).get("category") or "ia"))
    source_tier = infer_source_tier(entry, source)

    cyber_hits = IMP_CYBER_RE.findall(combined)
    ai_hits = IMP_AI_MODEL_RE.findall(combined)
    clinical_ai_hits = IMP_CLINICAL_AI_RE.findall(combined)
    science_hits = IMP_SCIENCE_CLINICAL_RE.findall(combined)
    war_hits = IMP_WAR_GEOPOLITICS_RE.findall(combined)
    inst_hits = IMP_INSTITUTIONAL_RE.findall(combined)
    minor_ui_hit = bool(IMP_MINOR_UI_RE.search(title) or IMP_MINOR_UI_RE.search(combined[:220]))
    minor_patch_hit = bool(IMP_MINOR_PATCH_RE.search(title))
    has_cyber_tag = any(t in ("cybersecurity", "hacks", "security", "ciberseguridad") for t in domain_tags)

    has_major_signal = bool(cyber_hits or war_hits or clinical_ai_hits or len(science_hits) >= 2 or len(inst_hits) >= 2)
    has_security_in_patch = bool(cyber_hits or IMP_URGENCY_CRITICAL_RE.search(combined))

    # 1) Impacto (0..28)
    impact = 6
    primary_reason = "Actualidad contrastada"
    if cyber_hits:
        impact = min(28, 22 + min(6, len(cyber_hits) * 2) + (3 if ai_hits else 0))
        if ai_hits or re.search(r"(source\s+code|fuga\s+de\s+c[oó]digo|robo\s+de\s+c[oó]digo)", combined, re.I):
            primary_reason = "Hackeo / fuga de código IA de alto impacto" if ai_hits else "Hackeo / fuga de código de alto impacto"
        else:
            primary_reason = "Vulnerabilidad crítica / ciberincidente grave"
    elif war_hits:
        impact = min(28, 24 + min(4, len(war_hits) * 2))
        primary_reason = "Conflicto armado / crisis política mayor"
    elif clinical_ai_hits:
        impact = min(28, 23 + min(5, len(ai_hits) + len(science_hits) * 2))
        primary_reason = "Avance IA clínica con fuente primaria" if source_tier == 1 else "Avance IA clínica relevante"
    elif science_hits:
        impact = min(26, 17 + min(9, len(science_hits) * 3) + (2 if source_tier == 1 else 0))
        primary_reason = "Hallazgo científico / clínico con fuente primaria" if source_tier == 1 else "Hallazgo científico relevante"
    elif ai_hits and not (minor_patch_hit and not has_security_in_patch):
        impact = min(26, 16 + min(8, len(ai_hits) * 2) + (3 if re.search(r"\b(launch|lanza|release|open[- ]weights|model|modelo|agent|agente|benchmark|breakthrough|api)\b", combined, re.I) else 0))
        primary_reason = "Avance mayor de IA con fuente oficial" if source_tier == 1 else "Novedad relevante de IA y tecnología"
    elif inst_hits:
        impact = min(25, 16 + min(8, len(inst_hits) * 3) + (2 if category == "politica" else 0))
        primary_reason = "Decisión institucional clave"
    else:
        fact_hits = len(FACT_CUE_RE.findall(combined))
        impact = min(16, 6 + min(8, fact_hits * 2))
        if has_cyber_tag and re.search(r"\b(attack|vuln|flaw|patch|breach|malware|ataque|alerta)\b", combined, re.I):
            impact = max(impact, 18)
            primary_reason = "Alerta de ciberseguridad verificada"

    if minor_ui_hit and not has_major_signal:
        impact = max(0, impact - 14)
        primary_reason = "Nota menor o boletín de alcance limitado"
    if minor_patch_hit and not has_security_in_patch:
        impact = max(0, impact - 16)
        primary_reason = "Versión preliminar o parche menor sin cambio mayor"

    # 2) Novedad (0..22)
    novelty_hits = IMP_NOVELTY_STRONG_RE.findall(combined)
    novelty = 6
    if novelty_hits:
        novelty += 10 + min(6, (len(novelty_hits) - 1) * 3)
    if re.search(r"\b(first[- ]ever|primer[ao]?\s+|breakthrough|zero[- ]?day|fuga\s+de\s+c[oó]digo|source\s+code\s+leak|open[- ]weights|peer[- ]reviewed)\b", combined, re.I):
        novelty = min(22, novelty + 4)
    if (minor_ui_hit or minor_patch_hit) and not has_security_in_patch:
        novelty = min(novelty, 7)
    if war_hits:
        novelty = max(novelty, 16)
    novelty = max(0, min(22, novelty))

    # 3) Alcance (0..18)
    reach_hits = IMP_REACH_HIGH_RE.findall(combined)
    unique_reach = len({m.lower() for m in reach_hits})
    reach = 4 + min(14, unique_reach * 4)
    if cyber_hits or war_hits or clinical_ai_hits or (ai_hits and source_tier == 1):
        reach = max(reach, 13)
    if (minor_ui_hit or minor_patch_hit) and not has_security_in_patch:
        reach = min(reach, 6)
    reach = max(0, min(18, reach))

    # 4) Urgencia (0..12)
    urgency_hits = IMP_URGENCY_CRITICAL_RE.findall(combined)
    urgency = min(9, len(urgency_hits) * 5)
    pub_str = str(entry.get("published_at") or "")[:10]
    spain_today, _spain_yesterday = get_spain_dates(reference_now)
    age_days: int | None = None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", pub_str):
        try:
            d_today = datetime.strptime(spain_today, "%Y-%m-%d").date()
            d_pub = datetime.strptime(pub_str, "%Y-%m-%d").date()
            age_days = max(0, (d_today - d_pub).days)
        except ValueError:
            age_days = None
    if age_days is not None:
        if age_days <= 1:
            urgency += 5
        elif age_days <= 7:
            urgency += 3
        elif age_days <= 30:
            urgency += 1
    else:
        urgency += 2
    if (cyber_hits or war_hits) and urgency < 8:
        urgency = max(urgency, 8)
    if (minor_ui_hit or minor_patch_hit) and not has_security_in_patch:
        urgency = min(urgency, 3)
    urgency = max(0, min(12, urgency))

    # 5) Fiabilidad de fuente (0..20)
    reliability = 20 if source_tier == 1 else (14 if source_tier == 2 else 8)
    penalty = 0
    if len(excerpt) < 24 and not beats_text:
        reliability = max(0, reliability - 8)
    if IMP_SOCIAL_RUMOR_RE.search(combined) and entry.get("politics_type") != "fact_check":
        penalty += 30
        primary_reason = "Rumor o fuente no verificada (penalizado)"
    if minor_ui_hit and not has_major_signal:
        penalty += 12
    if minor_patch_hit and not has_security_in_patch:
        penalty += 14

    raw_total = impact + novelty + reach + urgency + reliability - penalty
    score = max(0, min(100, int(round(raw_total))))
    tier = importance_tier_from_score(score)

    return {
        "importance_score": score,
        "importance_tier": tier,
        "importance_reason": primary_reason[:110],
        "source_tier": source_tier,
        "breakdown": {
            "impact": impact,
            "novelty": novelty,
            "reach": reach,
            "urgency": urgency,
            "reliability": reliability,
            "penalty": penalty,
        },
    }


def is_breakthrough_candidate(entry: dict[str, Any], source: dict[str, Any] | None = None) -> bool:
    """Detecta candidatos reales para el hueco protegido «nuevo de verdad»:
    hackeos grandes, IA, ciencia, salud e inventos verificables con fuente primaria o fiable.
    """
    if entry.get("category") == "politica":
        return False
    title = str(entry.get("raw_title") or entry.get("headline") or "").strip()
    excerpt = str(entry.get("excerpt") or "").strip()
    combined = f"{title} {excerpt}".strip()
    if not combined or BREAKTHROUGH_EXCLUDE_RE.search(title):
        return False
    if IMP_MINOR_PATCH_RE.search(title) and not IMP_CYBER_RE.search(combined):
        return False

    url_lower = str(entry.get("canonical_url") or entry.get("source_url") or "").lower()
    source_lower = str(entry.get("source_name") or "").lower()
    src_tier = infer_source_tier(entry, source)
    trusted_primary = (
        bool(entry.get("breakthrough_source"))
        or src_tier == 1
        or any(dom in url_lower for dom in BREAKTHROUGH_SOURCE_DOMAINS)
        or any(name in source_lower for name in BREAKTHROUGH_SOURCE_NAMES)
    )
    if not trusted_primary:
        return False
    return bool(BREAKTHROUGH_CUE_RE.search(combined) or IMP_CYBER_RE.search(combined) or IMP_CLINICAL_AI_RE.search(combined))


def build_voice_script(headline: str, summary_beats: list[str], takeaway: str) -> str:
    """Genera un guion breve y fluido en español listo para leer en voz alta (<= 480 chars)."""
    parts = [headline.strip(), *[b.strip() for b in summary_beats if b.strip()], takeaway.strip()]
    joined = " ".join(p for p in parts if p)
    if len(joined) <= 480:
        return joined
    return joined[:477].rsplit(" ", 1)[0].strip() + "..."


def build_default_image_prompt(headline: str, category: str) -> str:
    """Prompt editorial estilo Swipe por defecto cuando una pieza no trae `image_prompt`."""
    label = CATEGORY_LABELS.get(category, "IA y tecnología")
    return (
        f'Editorial visual illustration for "{headline}" ({label}), '
        "dark atmospheric studio lighting, sleek editorial digital art, subtle electric cyan "
        "and category accent rim lighting, high detail, centered focal subject, no text, no letters, no watermark"
    )


def resolve_ai_image_descriptor(
    item_id: str,
    *,
    image_prompt: str,
    image_alt: str,
    interaction_type: str,
    hotspots: list[dict[str, Any]],
    compare: dict[str, str] | None,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
    existing_status: str = "",
) -> tuple[str, str, dict[str, Any]]:
    """Resuelve `image_url`, `image_status` y objeto `image` bajo el modelo IA único de Swipe."""
    local_jpg = generated_dir / f"{item_id}.jpg"
    local_webp = generated_dir / f"{item_id}.webp"
    if local_jpg.exists():
        image_url = f"/assets/generated/{item_id}.jpg"
        image_status = "ready"
    elif local_webp.exists():
        image_url = f"/assets/generated/{item_id}.webp"
        image_status = "ready"
    else:
        image_url = f"/api/image/{urllib.parse.quote(item_id, safe='')}"
        image_status = existing_status if existing_status in VALID_IMAGE_STATUSES else "pending"

    image_obj = {
        "url": image_url,
        "thumb_url": image_url,
        "alt": image_alt,
        "credit": AI_IMAGE_CREDIT,
        "status": image_status,
        "interaction_type": interaction_type,
        "hotspots": hotspots,
        "compare": compare,
    }
    return image_url, image_status, image_obj


# ---------------------------------------------------------------------------
# Parseo de feeds RSS y Atom
# ---------------------------------------------------------------------------


def _local_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1].lower()
    return tag.lower()


def _find_child_text(element: ET.Element, candidate_names: tuple[str, ...]) -> str:
    for name in candidate_names:
        for child in element:
            if _local_name(child.tag) == name:
                text = "".join(child.itertext()).strip()
                if text:
                    return text
    return ""


def _extract_atom_link(entry: ET.Element) -> str:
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
    category = normalize_category(str(source.get("category") or "ia"))
    content_kind = str(source.get("content_kind") or "news").strip().lower()
    if content_kind not in ("news", "evergreen", "both"):
        content_kind = "news"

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
            domain_tags = source.get("domain_tags") if isinstance(source.get("domain_tags"), list) else []
            item_category = classify_entry_category(title, summary, category, domain_tags=domain_tags)
            entries.append(
                {
                    "raw_title": title,
                    "title_hash": compute_title_hash(title),
                    "source_url": link.strip(),
                    "canonical_url": canonical,
                    "excerpt": summary,
                    "published_at": parse_publication_date(pub_raw),
                    "has_pub_date": bool(pub_raw.strip()),
                    "source_id": str(source.get("id") or "").strip(),
                    "source_name": source_name,
                    "category": item_category,
                    "category_label": CATEGORY_LABELS[item_category],
                    "content_kind": content_kind,
                    "breakthrough_source": bool(source.get("breakthrough_source", False)),
                    "source_tier": source.get("source_tier"),
                    "domain_tags": domain_tags,
                    "language": str(source.get("language") or "en").lower(),
                    "bias": str(source.get("bias") or "").strip().lower(),
                    "politics_type": str(source.get("politics_type") or "").strip().lower(),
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
            domain_tags = source.get("domain_tags") if isinstance(source.get("domain_tags"), list) else []
            item_category = classify_entry_category(title, summary, category, domain_tags=domain_tags)
            entries.append(
                {
                    "raw_title": title,
                    "title_hash": compute_title_hash(title),
                    "source_url": link.strip(),
                    "canonical_url": canonical,
                    "excerpt": summary,
                    "published_at": parse_publication_date(pub_raw),
                    "has_pub_date": bool(pub_raw.strip()),
                    "source_id": str(source.get("id") or "").strip(),
                    "source_name": source_name,
                    "category": item_category,
                    "category_label": CATEGORY_LABELS[item_category],
                    "content_kind": content_kind,
                    "breakthrough_source": bool(source.get("breakthrough_source", False)),
                    "source_tier": source.get("source_tier"),
                    "domain_tags": domain_tags,
                    "language": str(source.get("language") or "en").lower(),
                    "bias": str(source.get("bias") or "").strip().lower(),
                    "politics_type": str(source.get("politics_type") or "").strip().lower(),
                }
            )

    return entries


# ---------------------------------------------------------------------------
# Metadatos interactivos y `reveal` (quiz / fact)
# ---------------------------------------------------------------------------


def sanitize_visual_metadata(
    raw_obj: dict[str, Any],
    fallback_alt: str = "",
    headline: str = "",
    category: str = "ia",
) -> dict[str, Any]:
    """Limpia `image_prompt`, `image_alt`, `interaction_type`, `hotspots` y `compare`."""
    image_prompt = str(raw_obj.get("image_prompt") or "").strip()[:750]
    if not image_prompt and headline:
        image_prompt = build_default_image_prompt(headline, category)

    image_alt = str(raw_obj.get("image_alt") or fallback_alt or headline).strip()[:120]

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
    raw_compare = raw_obj.get("compare") or raw_obj.get("compare_data")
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
        "image_prompt": image_prompt,
        "image_alt": image_alt,
        "interaction_type": interaction_type,
        "hotspots": hotspots,
        "compare": compare,
    }


def sanitize_reveal(raw_reveal: Any) -> dict[str, Any] | None:
    """Valida y limpia el bloque interactivo `reveal` (`quiz` o `fact`)."""
    if not isinstance(raw_reveal, dict):
        return None
    r_type = str(raw_reveal.get("type") or "fact").strip().lower()
    if r_type not in ("quiz", "fact"):
        r_type = "fact"
    prompt = str(raw_reveal.get("prompt") or "").strip()[:140]
    answer = str(raw_reveal.get("answer") or "").strip()[:220]
    if not prompt or not answer:
        return None

    options: list[str] = []
    raw_opts = raw_reveal.get("options")
    if isinstance(raw_opts, list):
        options = [str(opt).strip()[:64] for opt in raw_opts if str(opt).strip()][:3]

    if r_type == "quiz" and len(options) >= 2:
        try:
            correct_index = int(raw_reveal.get("correct_index", 0))
        except (TypeError, ValueError):
            correct_index = 0
        if not (0 <= correct_index < len(options)):
            correct_index = 0
        return {
            "type": "quiz",
            "prompt": prompt,
            "options": options,
            "correct_index": correct_index,
            "answer": answer,
        }

    return {
        "type": "fact",
        "prompt": prompt,
        "options": [],
        "correct_index": 0,
        "answer": answer,
    }


def _is_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool)


def _validate_story_object(obj: Any, template: str) -> tuple[bool, str]:
    """Valida que un objeto de escena 3D contenga datos reales para su plantilla."""
    if not isinstance(obj, dict):
        return False, "objeto no es dict"

    kind = str(obj.get("kind") or "").strip().lower()
    obj_id = str(obj.get("id") or "").strip()
    label = str(obj.get("label") or "").strip()
    if not obj_id or not label:
        return False, "objeto sin id o label"

    if template == "globo":
        if kind == "marker":
            lat = obj.get("lat")
            lon = obj.get("lon")
            if not (_is_number(lat) and -90 <= lat <= 90 and _is_number(lon) and -180 <= lon <= 180):
                return False, f"marker '{obj_id}' con coordenadas inválidas"
            if not str(obj.get("value") or "").strip() or not str(obj.get("detail") or "").strip():
                return False, f"marker '{obj_id}' sin value o detail"
            return True, ""
        if kind == "arc":
            if not (
                str(obj.get("from_id") or "").strip()
                and str(obj.get("to_id") or "").strip()
                and str(obj.get("detail") or "").strip()
            ):
                return False, f"arc '{obj_id}' incompleto"
            return True, ""
        return False, f"kind '{kind}' inválido para plantilla globo"

    if template == "grafica":
        if kind == "bar":
            val = obj.get("value")
            max_val = obj.get("max_value")
            if not (_is_number(val) and _is_number(max_val) and max_val > 0):
                return False, f"bar '{obj_id}' sin value/max_value numéricos válidos"
            if not str(obj.get("display_value") or "").strip() or not str(obj.get("detail") or "").strip():
                return False, f"bar '{obj_id}' sin display_value o detail"
            return True, ""
        if kind == "point":
            if not (_is_number(obj.get("value")) and str(obj.get("detail") or "").strip()):
                return False, f"point '{obj_id}' incompleto"
            return True, ""
        return False, f"kind '{kind}' inválido para plantilla grafica"

    if template == "red":
        if kind == "node":
            pos = obj.get("pos")
            if not (isinstance(pos, list) and len(pos) == 3 and all(_is_number(c) for c in pos)):
                return False, f"node '{obj_id}' sin pos [x,y,z] numérico"
            if not str(obj.get("value") or "").strip() or not str(obj.get("detail") or "").strip():
                return False, f"node '{obj_id}' sin value o detail"
            return True, ""
        if kind == "edge":
            if not (str(obj.get("from_id") or "").strip() and str(obj.get("to_id") or "").strip()):
                return False, f"edge '{obj_id}' sin from_id/to_id"
            return True, ""
        return False, f"kind '{kind}' inválido para plantilla red"

    if template in ("comparativa", "linea-tiempo", "orbita", "objeto"):
        if not str(obj.get("detail") or "").strip():
            return False, f"objeto '{obj_id}' sin detail"
        return True, ""

    return False, f"plantilla no soportada: {template}"


def _is_blue_or_cyan_hex(hex_color: str) -> bool:
    """Devuelve True si el color #RRGGBB cae en rango azul/cian prohibido en paleta Instagram."""
    if not STORY_HEX_COLOR_RE.match(hex_color):
        return False
    r = int(hex_color[1:3], 16) / 255.0
    g = int(hex_color[3:5], 16) / 255.0
    b = int(hex_color[5:7], 16) / 255.0
    h, s, _v = colorsys.rgb_to_hsv(r, g, b)
    deg = h * 360.0
    return s > 0.2 and 175.0 <= deg <= 265.0


def validate_story(story: Any) -> tuple[bool, list[str]]:
    """Valida el contrato estricto de historia 3D actuada `story` v2 (personajes Cora & Naro)."""
    errors: list[str] = []
    if not isinstance(story, dict):
        return False, ["story debe ser un objeto JSON"]

    if story.get("version") != 2:
        errors.append(f"story.version debe ser 2 (recibido: {story.get('version')})")

    if story.get("format") != "acted-3d":
        errors.append(f"story.format debe ser 'acted-3d' (recibido: {story.get('format')})")

    scene = str(story.get("scene") or "").strip().lower()
    if scene not in VALID_STORY_V2_SCENES:
        errors.append(f"story.scene inválido: {story.get('scene')}")

    total_duration = story.get("total_duration")
    if not (_is_number(total_duration) and 18 <= total_duration <= 65):
        errors.append(f"story.total_duration debe estar entre 18 y 65 s: {total_duration}")

    speakers = story.get("speakers")
    if not isinstance(speakers, dict):
        errors.append("story.speakers debe ser un objeto con cora y naro")
    else:
        for sp_key in ("cora", "naro"):
            sp = speakers.get(sp_key)
            if not isinstance(sp, dict):
                errors.append(f"story.speakers.{sp_key} es obligatorio")
                continue
            if not str(sp.get("name") or "").strip() or not str(sp.get("voice") or "").strip():
                errors.append(f"story.speakers.{sp_key} requiere name y voice")
            col = str(sp.get("color") or "").strip()
            if not STORY_HEX_COLOR_RE.match(col) or _is_blue_or_cyan_hex(col):
                errors.append(f"story.speakers.{sp_key}.color debe ser hex cálido válido (sin azules): {col}")

    shots = story.get("shots")
    if not isinstance(shots, list) or not (5 <= len(shots) <= 14):
        errors.append("story.shots debe tener entre 5 y 14 planos")
        return False, errors

    primary_kinds = {
        "globo": "marker",
        "grafica": "bar",
        "red": "node",
        "comparativa": "item",
        "linea-tiempo": "item",
        "orbita": "item",
        "objeto": "item",
    }
    seen_shot_ids: set[str] = set()
    sum_duration = 0.0

    for idx, shot in enumerate(shots):
        prefix = f"shots[{idx}]"
        if not isinstance(shot, dict):
            errors.append(f"{prefix} debe ser un objeto")
            continue

        shot_id = str(shot.get("id") or "").strip()
        if not shot_id or shot_id in seen_shot_ids:
            errors.append(f"{prefix}.id obligatorio y único")
        else:
            seen_shot_ids.add(shot_id)

        if shot.get("role") not in VALID_STORY_V2_ROLES:
            errors.append(f"{prefix}.role inválido: {shot.get('role')}")

        dur = shot.get("duration")
        if not (_is_number(dur) and 1.8 <= dur <= 10.0):
            errors.append(f"{prefix}.duration debe estar entre 1.8 y 10 s: {dur}")
        else:
            sum_duration += float(dur)

        if str(shot.get("scene") or "").strip().lower() not in VALID_STORY_V2_SCENES:
            errors.append(f"{prefix}.scene inválido: {shot.get('scene')}")

        if str(shot.get("speaker") or "").strip().lower() not in VALID_STORY_V2_SPEAKERS:
            errors.append(f"{prefix}.speaker debe ser 'cora' o 'naro'")

        dialogue = str(shot.get("dialogue") or "").strip()
        words = dialogue.split()
        if not dialogue or not (3 <= len(words) <= 22):
            errors.append(f"{prefix}.dialogue debe tener entre 3 y 22 palabras (tiene {len(words)})")

        sfx_val = str(shot.get("sfx") or "").strip().lower()
        if sfx_val not in VALID_STORY_V2_SFX:
            errors.append(f"{prefix}.sfx inválido: {sfx_val}")

        if str(shot.get("camera_shot") or "").strip().lower() not in VALID_STORY_V2_CAMERAS:
            errors.append(f"{prefix}.camera_shot inválido: {shot.get('camera_shot')}")

        chars = shot.get("characters")
        if not isinstance(chars, dict):
            errors.append(f"{prefix}.characters es obligatorio")
        else:
            for actor in ("cora", "naro"):
                st = chars.get(actor)
                if not isinstance(st, dict):
                    errors.append(f"{prefix}.characters.{actor} es obligatorio")
                    continue
                pos = st.get("pos")
                if not (isinstance(pos, list) and len(pos) == 3 and all(_is_number(c) for c in pos)):
                    errors.append(f"{prefix}.characters.{actor}.pos debe ser [x,y,z] numérico")
                if st.get("facing") not in VALID_STORY_V2_FACINGS:
                    errors.append(f"{prefix}.characters.{actor}.facing inválido")
                if st.get("expression") not in VALID_STORY_V2_EXPRESSIONS:
                    errors.append(f"{prefix}.characters.{actor}.expression inválido")
                if st.get("gesture") not in VALID_STORY_V2_GESTURES:
                    errors.append(f"{prefix}.characters.{actor}.gesture inválido")

        prop = shot.get("prop")
        if not isinstance(prop, dict):
            errors.append(f"{prefix}.prop es obligatorio")
        else:
            prop_type = str(prop.get("type") or "").strip().lower()
            if prop_type not in VALID_STORY_TEMPLATES:
                errors.append(f"{prefix}.prop.type inválido: {prop.get('type')}")
            if not str(prop.get("focus_id") or "").strip():
                errors.append(f"{prefix}.prop.focus_id es obligatorio")
            prop_data = prop.get("data")
            if not isinstance(prop_data, list) or not prop_data:
                errors.append(f"{prefix}.prop.data debe ser una lista no vacía con datos reales")
            else:
                primary_count = 0
                for obj in prop_data:
                    ok_obj, obj_err = _validate_story_object(obj, prop_type)
                    if not ok_obj:
                        errors.append(f"{prefix}.prop: {obj_err}")
                    elif (
                        obj.get("kind") in (primary_kinds.get(prop_type), "point")
                        or prop_type in ("comparativa", "linea-tiempo", "orbita", "objeto")
                    ):
                        primary_count += 1
                    col = str(obj.get("color") or "").strip()
                    if col and _is_blue_or_cyan_hex(col):
                        errors.append(f"{prefix}.prop: color azul/cian prohibido {col}")
                if primary_count == 0:
                    errors.append(f"{prefix}.prop.data requiere al menos un dato primario")

        comic_fx = shot.get("comic_fx")
        if comic_fx is not None:
            if not isinstance(comic_fx, dict):
                errors.append(f"{prefix}.comic_fx debe ser objeto o null")
            else:
                if not str(comic_fx.get("text") or "").strip():
                    errors.append(f"{prefix}.comic_fx.text es obligatorio")
                if comic_fx.get("target") not in VALID_STORY_V2_SPEAKERS:
                    errors.append(f"{prefix}.comic_fx.target debe ser cora o naro")
                fx_col = str(comic_fx.get("color") or "").strip()
                if not STORY_HEX_COLOR_RE.match(fx_col) or _is_blue_or_cyan_hex(fx_col):
                    errors.append(f"{prefix}.comic_fx.color debe ser hex cálido válido: {fx_col}")

    if not (18.0 <= sum_duration <= 65.0):
        errors.append(f"La suma de duraciones de planos ({sum_duration:.1f}s) debe estar entre 18 y 65 s")

    # Comprobación global anti-azules en cualquier hex de story
    for hx in set(re.findall(r"#[0-9a-fA-F]{6}", json.dumps(story))):
        if _is_blue_or_cyan_hex(hx):
            errors.append(f"Color azul/cian prohibido encontrado en story: {hx}")

    return (len(errors) == 0, errors)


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
    if isinstance(raw, list):
        return [item for item in raw if isinstance(item, dict)]
    if isinstance(raw, dict) and isinstance(raw.get("items"), list):
        return [item for item in raw["items"] if isinstance(item, dict)]
    return []


def hydrate_existing_item(
    item: dict[str, Any],
    *,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
) -> dict[str, Any] | None:
    """Normaliza una pieza heredada (v1/v2/v3) al contrato Swipe v3 (16 categorías + imagen IA)."""
    canonical = normalize_url(str(item.get("canonical_url") or item.get("source_url") or ""))
    headline = str(item.get("headline") or "").strip()
    if not canonical or not headline:
        return None

    beats = item.get("summary_beats")
    clean_beats = [str(b).strip() for b in beats if str(b).strip()] if isinstance(beats, list) else []
    category = classify_entry_category(
        headline,
        " ".join(clean_beats),
        str(item.get("category") or "ia"),
    )
    kind = str(item.get("kind") or "news").strip().lower()
    if kind not in VALID_KINDS:
        kind = "news"
    takeaway = str(item.get("takeaway") or "").strip()
    voice_script = str(item.get("voice_script") or "").strip() or build_voice_script(headline, clean_beats, takeaway)

    tags = item.get("tags")
    clean_tags = _sanitize_tags(tags, category)

    item_id = str(item.get("id") or build_item_id(canonical, headline)).strip()
    visual = sanitize_visual_metadata(item, fallback_alt=headline, headline=headline, category=category)
    reveal = sanitize_reveal(item.get("reveal") or item.get("reveal_data"))

    raw_story = item.get("story") or item.get("story_data")
    if isinstance(raw_story, str) and raw_story.strip():
        try:
            raw_story = json.loads(raw_story)
        except json.JSONDecodeError:
            raw_story = None
    validated_story = None
    if isinstance(raw_story, dict):
        story_ok, story_errors = validate_story(raw_story)
        if story_ok:
            validated_story = raw_story
        else:
            logger.warning("Story descartada en '%s': %s", item_id, "; ".join(story_errors))

    image_url, image_status, image_obj = resolve_ai_image_descriptor(
        item_id,
        image_prompt=visual["image_prompt"],
        image_alt=visual["image_alt"],
        interaction_type=visual["interaction_type"],
        hotspots=visual["hotspots"],
        compare=visual["compare"],
        generated_dir=generated_dir,
        existing_status=str(item.get("image_status") or ""),
    )

    politics_obj = None
    politics_type = None
    if category == "politica":
        raw_pol = item.get("politics") or item.get("politics_data")
        if isinstance(raw_pol, str) and raw_pol.strip():
            try:
                raw_pol = json.loads(raw_pol)
            except json.JSONDecodeError:
                raw_pol = None
        politics_obj = sanitize_politics_metadata(
            raw_pol,
            source_name=str(item.get("source_name") or "Fuente verificada").strip(),
            source_url=str(item.get("source_url") or canonical).strip(),
            fallback_type=str(item.get("politics_type") or ""),
            headline=headline,
        )
        politics_type = politics_obj["type"]

    created_at_str = str(
        item.get("created_at") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    )
    published_at_str = parse_publication_date(str(item.get("published_at") or ""))
    ingested_at_str = to_spain_date_str(
        str(item.get("ingested_at") or created_at_str),
        fallback=published_at_str,
    )
    imp = compute_editorial_importance(
        {
            "headline": headline,
            "summary_beats": clean_beats,
            "takeaway": takeaway,
            "category": category,
            "source_name": str(item.get("source_name") or "Fuente verificada").strip(),
            "canonical_url": canonical,
            "published_at": published_at_str,
            "source_tier": item.get("source_tier"),
            "politics_type": politics_type or "",
        }
    )
    raw_imp_score = item.get("importance_score")
    importance_score = (
        max(0, min(100, int(round(float(raw_imp_score)))))
        if isinstance(raw_imp_score, (int, float)) and not isinstance(raw_imp_score, bool)
        else imp["importance_score"]
    )
    importance_tier = str(item.get("importance_tier") or "").strip().lower()
    if importance_tier not in ("major", "high", "normal"):
        importance_tier = importance_tier_from_score(importance_score)
    importance_reason = str(item.get("importance_reason") or imp["importance_reason"]).strip()[:110]

    return {
        "id": item_id,
        "canonical_url": canonical,
        "title_hash": str(item.get("title_hash") or compute_title_hash(headline)).strip(),
        "kind": kind,
        "content_type": "curiosidad" if kind == "evergreen" else "noticia",
        "is_breakthrough": False if kind == "evergreen" else bool(item.get("is_breakthrough", False)),
        "importance_score": importance_score,
        "importance_tier": importance_tier,
        "importance_reason": importance_reason,
        "category": category,
        "category_label": CATEGORY_LABELS[category],
        "politics_type": politics_type,
        "politics": politics_obj,
        "headline": headline,
        "summary_beats": clean_beats,
        "takeaway": takeaway,
        "voice_script": voice_script,
        "source_name": str(item.get("source_name") or "Fuente verificada").strip(),
        "source_url": str(item.get("source_url") or canonical).strip(),
        "published_at": published_at_str,
        "ingested_at": ingested_at_str,
        "tags": clean_tags,
        "image_url": image_url,
        "image_prompt": visual["image_prompt"],
        "image_alt": visual["image_alt"],
        "image_status": image_status,
        "interaction_type": visual["interaction_type"],
        "hotspots": visual["hotspots"],
        "compare": visual["compare"],
        "reveal": reveal,
        "story": validated_story,
        "image": image_obj,
        "created_at": created_at_str,
    }


def _write_json_atomic(target_path: Path, payload: Any) -> None:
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


def _load_items_from_blocks(
    index_path: Path,
    blocks_dir: Path,
    *,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
) -> list[dict[str, Any]]:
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
                hydrated = hydrate_existing_item(item, generated_dir=generated_dir)
                if hydrated and hydrated["canonical_url"] not in seen_urls:
                    seen_urls.add(hydrated["canonical_url"])
                    items.append(hydrated)
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer bloque %s: %s", block_file, exc)

    if items:
        logger.info("Cargadas %d piezas históricas desde %d bloques", len(items), len(block_files))
    return items


def load_all_existing_items(
    *,
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    feed_path: Path = DEFAULT_FEED_PATH,
    seed_paths: tuple[Path | None, ...] = (DEFAULT_SEED_PART1_PATH, DEFAULT_SEED_PART2_PATH, DEFAULT_SEED_PATH),
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
) -> list[dict[str, Any]]:
    """Carga TODO el historial existente (bloques -> respaldo feed -> seeds v3/v2)."""
    block_items = _load_items_from_blocks(index_path, blocks_dir, generated_dir=generated_dir)
    if block_items:
        return block_items

    by_url: dict[str, dict[str, Any]] = {}
    for candidate in (feed_path, *seed_paths):
        if candidate is None or not candidate.exists():
            continue
        try:
            raw = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer %s: %s", candidate, exc)
            continue
        for raw_item in _extract_items_list(raw):
            hydrated = hydrate_existing_item(raw_item, generated_dir=generated_dir)
            if hydrated and hydrated["canonical_url"] not in by_url:
                by_url[hydrated["canonical_url"]] = hydrated
        if candidate == feed_path and by_url:
            break

    items = list(by_url.values())
    items.sort(
        key=lambda x: (str(x.get("published_at") or ""), str(x.get("created_at") or ""), str(x.get("id") or "")),
        reverse=True,
    )
    return items


def save_feed_atomic(feed_path: Path, items: list[dict[str, Any]]) -> None:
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

        _write_json_atomic(
            block_file,
            {
                "block_id": block_id,
                "count": len(chunk),
                "items": chunk,
            },
        )

        dates = [str(it.get("published_at") or "") for it in chunk if it.get("published_at")]
        newest_date = max(dates) if dates else ""
        oldest_date = min(dates) if dates else ""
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

    for existing_block in blocks_dir.glob("block-*.json"):
        if existing_block.name not in written_filenames:
            try:
                existing_block.unlink()
            except OSError:
                pass

    news_dates = [it["published_at"] for it in ordered if it.get("kind") == "news" and it.get("published_at")]
    latest_date = max(news_dates) if news_dates else (ordered[0]["published_at"] if ordered else "")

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


def write_status_and_step_summary(
    status_path: Path,
    status_payload: dict[str, Any],
    *,
    dry_run: bool = False,
) -> None:
    """Guarda `data/status.json` y escribe un resumen Markdown claro en `$GITHUB_STEP_SUMMARY`."""
    if not dry_run:
        _write_json_atomic(status_path, status_payload)

    summary_file = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if summary_file:
        news_by_cat = status_payload.get("news_by_category") or {}
        cur_by_cat = status_payload.get("curiosities_by_category") or {}
        news_cat_str = ", ".join(f"`{k}`: {v}" for k, v in sorted(news_by_cat.items())) or "Ninguna"
        cur_cat_str = ", ".join(f"`{k}`: {v}" for k, v in sorted(cur_by_cat.items())) or "Ninguna"
        md_lines = [
            "## Swipe — Resumen del Pipeline Diario",
            "",
            "| Métrica | Valor |",
            "| --- | --- |",
            f"| Estado | `{status_payload['status']}` |",
            f"| Disparador | `{status_payload['trigger']}` |",
            f"| Fecha (UTC) | `{status_payload['timestamp']}` |",
            f"| Calendario España (hoy / ayer) | `{status_payload.get('spain_today', '')}` / `{status_payload.get('spain_yesterday', '')}` |",
            f"| Noticias relevantes añadidas | **{status_payload.get('news_added_count', status_payload['added_count'])}** / máx {status_payload.get('max_new', DEFAULT_MAX_NEW_ITEMS)} ({news_cat_str}) |",
            f"| Hueco «nuevo de verdad» (interno, sin etiqueta visible) | **{status_payload.get('breakthroughs_added_count', 0)}** |",
            f"| Reintento Diarias (`< {MIN_DIARIAS_ITEMS}`) | **{'sí' if status_payload.get('diarias_retry_triggered') else 'no'}** (+{status_payload.get('diarias_retry_added_count', 0)}, ventana {status_payload.get('diarias_retry_window_days', 0)} días) |",
            f"| Alerta Gmail (`{ALERT_EMAIL_TO}`) | `{status_payload.get('alert_status', 'not_needed')}` |",
            f"| Curiosidades verificadas añadidas (cupo separado 1/campo, máx 17/día) | **{status_payload.get('curiosities_added_count', 0)}** ({cur_cat_str}) |",
            f"| Total añadidas hoy | **{status_payload['added_count']}** |",
            f"| Descartadas por duplicado | **{status_payload.get('duplicates_skipped', 0)}** |",
            f"| Descartadas por republicación vieja | **{status_payload.get('republications_rejected', 0)}** |",
            f"| Descartadas por fecha distinta de ayer | **{status_payload.get('wrong_date_skipped', 0)}** |",
            f"| Descartadas por utilidad / relleno | **{status_payload.get('utility_rejected', 0)}** |",
            f"| Motivos de descarte | {status_payload.get('utility_reject_summary') or 'Ninguno'} |",
            f"| Total en archivo histórico | **{status_payload['total_items']}** ({status_payload['blocks_count']} bloques) |",
            f"| Fuentes RSS leídas / fallidas | {status_payload['sources_loaded']} / {status_payload['failed_sources']} |",
            f"| Diagnóstico / Errores | {status_payload['error_summary'] or 'Sin errores'} |",
            "",
        ]
        try:
            with open(summary_file, "a", encoding="utf-8") as fh:
                fh.write("\n".join(md_lines) + "\n")
        except OSError as exc:
            logger.warning("No se pudo escribir en GITHUB_STEP_SUMMARY: %s", exc)


# ---------------------------------------------------------------------------
# Validación de esquema de salida
# ---------------------------------------------------------------------------


def _sanitize_tags(tags: Any, category: str) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    if isinstance(tags, list):
        for raw_tag in tags:
            cleaned = normalize_title(str(raw_tag).lstrip("#")).replace(" ", "-")
            cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")[:28]
            if cleaned and VISIBLE_BREAKTHROUGH_LABEL_RE.match(cleaned):
                continue
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                result.append(cleaned)
            if len(result) >= 5:
                break
    if not result:
        result.append(category)
    return result


def validate_news_item(item: dict[str, Any]) -> tuple[bool, list[str]]:
    """Valida que una pieza generada cumpla el contrato de Swipe v3."""
    errors: list[str] = []
    required_str_fields = (
        "id",
        "canonical_url",
        "title_hash",
        "category",
        "category_label",
        "headline",
        "takeaway",
        "voice_script",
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

    if item.get("kind") not in VALID_KINDS:
        errors.append(f"kind inválido: {item.get('kind')}")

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

    image_url = str(item.get("image_url") or "")
    if not (image_url.startswith("/api/image/") or image_url.startswith("/assets/generated/")):
        errors.append(f"image_url debe apuntar a /api/image/ o /assets/generated/: {image_url}")

    if item.get("image_status") not in VALID_IMAGE_STATUSES:
        errors.append(f"image_status inválido: {item.get('image_status')}")

    image = item.get("image")
    if not isinstance(image, dict) or image.get("credit") != AI_IMAGE_CREDIT:
        errors.append("image debe contener el crédito editorial de IA de Swipe")

    if item.get("story") is not None:
        story_ok, story_errors = validate_story(item["story"])
        if not story_ok:
            errors.extend(f"story: {err}" for err in story_errors)

    if item.get("category") == "politica":
        politics = item.get("politics")
        if not isinstance(politics, dict):
            errors.append("Las piezas de categoria 'politica' requieren el objeto 'politics'")
        else:
            p_type = politics.get("type")
            if p_type not in VALID_POLITICS_TYPES:
                errors.append(f"politics.type inválido: {p_type}")
            if item.get("politics_type") != p_type:
                errors.append("politics_type debe coincidir con politics.type")
            perspectives = politics.get("perspectives")
            if not isinstance(perspectives, list) or len(perspectives) < 2:
                errors.append("politics.perspectives debe incluir al menos 2 versiones contrastadas")
            fc = politics.get("fact_check")
            if not isinstance(fc, dict) or fc.get("status") not in VALID_FACT_CHECK_STATUSES:
                errors.append("politics.fact_check inválido")
            if not str(politics.get("ground_news_url") or "").startswith("https://"):
                errors.append("politics.ground_news_url debe ser una URL https válida")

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
# Red: descarga RSS/Atom, llamada REST a Gemini con fallback y corte rápido
# ---------------------------------------------------------------------------


class GeminiFatalError(RuntimeError):
    """Error de autenticación (401/403) o agotamiento de cuota/modelos en Gemini."""

    def __init__(self, message: str, *, immediate_abort: bool = False) -> None:
        super().__init__(message)
        self.immediate_abort = immediate_abort


def fetch_url_bytes(url: str, timeout: int = DEFAULT_TIMEOUT_SECONDS) -> bytes:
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
    chain: list[str] = []
    if preferred_model and preferred_model.strip():
        chain.append(preferred_model.strip())
    for fallback_model in GEMINI_FALLBACK_MODELS:
        if fallback_model not in chain:
            chain.append(fallback_model)
    return chain


def _extract_safe_http_error(exc: urllib.error.HTTPError) -> str:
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
    summary = re.sub(r"(key|token|apikey)=[^&\s]+", r"\1=REDACTED", summary, flags=re.IGNORECASE)
    return summary[:180]


def _extract_json_object(text: str) -> dict[str, Any]:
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
    """Construye el prompt editorial v3 en español (resumen + voz + imagen IA + reveal)."""
    is_politics = entry.get("category") == "politica"
    is_breakthrough = bool(entry.get("is_breakthrough"))
    is_evergreen = entry.get("target_kind") == "evergreen"
    kind_instruction = (
        "Redacta esta pieza como un hallazgo verificable «NUEVO DE VERDAD» (estudio científico, invento o descubrimiento real) usando SOLO los datos de la fuente.\n"
        if is_breakthrough
        else (
            "Redacta esta pieza como una CURIOSIDAD verificada de divulgación atemporal (ciencia, historia, psicología, economía, instituciones explicadas, fenómenos o mecanismos contrastables) usando SOLO los datos de la fuente Tier 1-2.\n"
            "NUNCA la redactes como noticia de última hora ni metas actualidad política, elecciones, hackeos, CVE, marcadores deportivos, cotizaciones ni comunicados de producto.\n"
            if is_evergreen
            else "Resume fielmente la siguiente noticia publicada usando SOLO la información proporcionada "
            "(no inventes cifras, fechas, URLs ni afirmaciones que no estén en el texto).\n"
        )
    )
    breakthrough_block = ""
    if is_breakthrough:
        breakthrough_block = (
            "\nREGLAS OBLIGATORIAS «NUEVO DE VERDAD» (CERO HUMO NI DATOS INVENTADOS):\n"
            "- 1) Gancho claro: qué se ha descubierto, demostrado, hackeado o inventado exactamente según la fuente primaria.\n"
            "- 2) Mecanismo explicado por capas: explica paso a paso cómo funciona, de lo más intuitivo al detalle clave.\n"
            "- 3) Comparación con lo conocido: qué mejora o cambia frente al método/tecnología/conocimiento previo.\n"
            "- 4) Límites claros obligatorios: indica explícitamente fase preliminar, tamaño de muestra o alcance real "
            "(ej. 'probado solo en ratones, aún no en humanos' o 'parche disponible pero alcance aún bajo investigación').\n"
            "- NUNCA exageres promesas ni inventes cifras que no estén en la fuente.\n"
        )
    politics_block = ""
    if is_politics:
        src_bias = POLITICS_BIAS_LABELS.get(str(entry.get("bias") or ""), "No especificado")
        suggested_type = normalize_politics_type(entry.get("politics_type"), fallback="espana")
        politics_block = (
            "\nREGLAS ESTRICTAS PARA POLÍTICA (NEUTRALIDAD Y CONTRASTE OBLIGATORIO):\n"
            "- Redacta de forma estrictamente neutral, equilibrada y atribuida (ej.: 'Según medios de centro-izquierda…, mientras que medios de centro-derecha destacan…').\n"
            "- Presenta ambas versiones contrastadas (enfoque izquierda y enfoque derecha, y centro si aplica), indicando el sesgo de cada medio sin tomar partido.\n"
            "- Incluye un bloque `fact_check` con un dato verificable neutral y el enlace a Ground News (https://ground.news/).\n"
            f"- Sesgo editorial conocido de la fuente principal: {src_bias}. Subtipo sugerido: {suggested_type}.\n"
            '- Añade la clave obligatoria "politics" con esta estructura exacta:\n'
            '  {"type":"espana"|"internacional"|"economia_politica"|"elecciones"|"instituciones"|"fact_check",'
            '"type_label":"España","ground_news_url":"https://ground.news/",'
            '"bias_distribution":{"left":35,"center":30,"right":35},'
            '"perspectives":[{"side":"izquierda","side_label":"Enfoque izquierda","outlet":"...","bias_label":"Izquierda / Centro-izquierda","framing":"...","url":"https://..."},'
            '{"side":"derecha","side_label":"Enfoque derecha","outlet":"...","bias_label":"Derecha / Centro-derecha","framing":"...","url":"https://..."}],'
            '"fact_check":{"status":"Verificado"|"En contexto"|"Disputado","summary":"...","source_name":"Maldita.es / Newtral / Ground News","url":"https://..."},'
            '"sources":[{"name":"...","bias":"izquierda"|"centro"|"derecha"|"fact_check"|"agregador","bias_label":"...","url":"https://..."}]}\n'
        )
    return (
        "Eres editor senior de Swipe, una app de noticias breves y conocimiento útil en español de España (es-ES).\n"
    "Escribe siempre en español de España (es-ES, léxico y expresiones naturales de España, sin latinoamericanismos).\n"
        + kind_instruction
        + "\n"
        f"Categoría: {entry['category_label']} ({entry['category']})\n"
        f"Fuente oficial: {entry['source_name']}\n"
        f"Titular original: {entry['raw_title']}\n"
        f"Extracto original: {entry['excerpt'] or '(sin extracto adicional)'}\n\n"
        "Devuelve EXCLUSIVAMENTE un JSON con estas claves exactas:\n"
        '- "headline": titular gancho claro y veraz en español (máximo 75 caracteres, sin comillas innecesarias).\n'
        '- "summary_beats": array de 3 o 4 frases cortas en español (máx 140 caracteres cada una).\n'
        '- "takeaway": 1 frase accionable que empiece por "Quédate con esto: ".\n'
        '- "voice_script": guion breve y fluido en español listo para leer en voz alta (máx 450 caracteres).\n'
        '- "tags": array de 3 a 5 etiquetas cortas en minúsculas sin #.\n'
        '- "image_prompt": prompt en inglés describiendo una escena editorial única para esta noticia exacta, '
        'estilo Swipe: "dark atmospheric studio lighting, sleek editorial digital art, subtle electric cyan '
        'and category accent rim lighting, high detail, centered focal subject, no text, no letters, no watermark".\n'
        '- "image_alt": descripción breve y accesible en español de la escena sugerida (máx 110 caracteres).\n'
        '- "interaction_type": elige "hotspots", "compare" (si hay antes/después) o "parallax".\n'
        '- "hotspots": si interaction_type es "hotspots", array de 2 o 3 puntos '
        '{"x": 20..80, "y": 20..80, "label": "Etiqueta", "detail": "Explicación corta"}; si no, [].\n'
        '- "compare": si interaction_type es "compare", objeto '
        '{"before_label": "Antes", "after_label": "Ahora", "before_note": "...", "after_note": "..."}; si no, null.\n'
        '- "reveal": objeto {"type": "quiz"|"fact", "prompt": "Mini-pregunta o dato oculto", '
        '"options": ["Opción A", "Opción B"], "correct_index": 0, "answer": "Explicación verificada en 1 frase"}.'
        + breakthrough_block
        + politics_block
    )


def summarize_with_gemini(
    entry: dict[str, Any],
    api_key: str,
    model: str = DEFAULT_GEMINI_MODEL,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
    retry_delay: float = 2.0,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
) -> dict[str, Any] | None:
    """Llama a la API REST de Google Gemini con respaldo secuencial de modelos.

    Lanza `GeminiFatalError` ante HTTP 401/403 (clave inválida) o cuando todos los modelos
    de la cadena devuelven HTTP 404/429 para permitir corte rápido sin malgastar minutos.
    """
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
                    "summary_beats": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "takeaway": {"type": "STRING"},
                    "voice_script": {"type": "STRING"},
                    "tags": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "image_prompt": {"type": "STRING"},
                    "image_alt": {"type": "STRING"},
                    "interaction_type": {"type": "STRING", "enum": ["hotspots", "compare", "parallax"]},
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
                    "reveal": {
                        "type": "OBJECT",
                        "nullable": True,
                        "properties": {
                            "type": {"type": "STRING", "enum": ["quiz", "fact"]},
                            "prompt": {"type": "STRING"},
                            "options": {"type": "ARRAY", "items": {"type": "STRING"}},
                            "correct_index": {"type": "INTEGER"},
                            "answer": {"type": "STRING"},
                        },
                        "required": ["type", "prompt", "answer"],
                    },
                },
                "required": [
                    "headline",
                    "summary_beats",
                    "takeaway",
                    "voice_script",
                    "tags",
                    "image_prompt",
                    "image_alt",
                    "interaction_type",
                    "hotspots",
                ],
            },
        },
    }
    if entry.get("category") == "politica":
        body["generationConfig"]["responseSchema"]["properties"]["politics"] = {
            "type": "OBJECT",
            "nullable": True,
            "properties": {
                "type": {"type": "STRING", "enum": sorted(VALID_POLITICS_TYPES)},
                "type_label": {"type": "STRING"},
                "ground_news_url": {"type": "STRING"},
                "bias_distribution": {
                    "type": "OBJECT",
                    "properties": {
                        "left": {"type": "INTEGER"},
                        "center": {"type": "INTEGER"},
                        "right": {"type": "INTEGER"},
                    },
                },
                "perspectives": {
                    "type": "ARRAY",
                    "items": {
                        "type": "OBJECT",
                        "properties": {
                            "side": {"type": "STRING"},
                            "side_label": {"type": "STRING"},
                            "outlet": {"type": "STRING"},
                            "bias_label": {"type": "STRING"},
                            "framing": {"type": "STRING"},
                            "url": {"type": "STRING"},
                        },
                    },
                },
                "fact_check": {
                    "type": "OBJECT",
                    "properties": {
                        "status": {"type": "STRING"},
                        "summary": {"type": "STRING"},
                        "source_name": {"type": "STRING"},
                        "url": {"type": "STRING"},
                    },
                },
                "sources": {
                    "type": "ARRAY",
                    "items": {
                        "type": "OBJECT",
                        "properties": {
                            "name": {"type": "STRING"},
                            "bias": {"type": "STRING"},
                            "bias_label": {"type": "STRING"},
                            "url": {"type": "STRING"},
                        },
                    },
                },
            },
        }
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    last_quota_or_not_found = ""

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
                return assemble_news_item(entry, summary_obj, generated_dir=generated_dir)
            except urllib.error.HTTPError as exc:
                safe_reason = _extract_safe_http_error(exc)
                if exc.code in (401, 403):
                    msg = f"Gemini autenticación fallida (HTTP {exc.code}): {safe_reason}"
                    logger.error(msg)
                    raise GeminiFatalError(msg, immediate_abort=True) from exc
                if exc.code in (404, 429):
                    last_quota_or_not_found = f"HTTP {exc.code} en {candidate_model}: {safe_reason}"
                    if has_next_model:
                        logger.warning(
                            "Gemini '%s' devolvió HTTP %d (%s); cambiando a respaldo '%s'",
                            candidate_model,
                            exc.code,
                            safe_reason,
                            model_chain[candidate_idx + 1],
                        )
                        break
                    logger.error("Sin cuota o modelos disponibles en Gemini (%s)", last_quota_or_not_found)
                    raise GeminiFatalError(last_quota_or_not_found) from exc
                if exc.code in (500, 503) and attempt == 0:
                    logger.warning("Gemini '%s' devolvió HTTP %d (%s); reintentando...", candidate_model, exc.code, safe_reason)
                    if retry_delay > 0:
                        time.sleep(retry_delay)
                    continue
                if exc.code in (500, 503) and has_next_model:
                    break
                logger.warning("Error HTTP de Gemini (%d) con '%s': %s", exc.code, candidate_model, safe_reason)
                return None
            except (urllib.error.URLError, TimeoutError, ValueError, KeyError, json.JSONDecodeError) as exc:
                logger.warning("Error al resumir con Gemini '%s' ('%s'): %s", candidate_model, entry["raw_title"], exc)
                return None

    return None


def assemble_news_item(
    entry: dict[str, Any],
    summary_obj: dict[str, Any],
    *,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
    target_kind: str | None = None,
    ingested_at: str | None = None,
) -> dict[str, Any] | None:
    """Combina la entrada RSS/Atom con el JSON de Gemini al contrato completo de Swipe v3."""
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

    voice_script = str(summary_obj.get("voice_script") or "").strip() or build_voice_script(headline, beats, takeaway)
    if len(voice_script) > 480:
        voice_script = voice_script[:477].rsplit(" ", 1)[0].strip() + "..."

    raw_excerpt = str(entry.get("excerpt") or "").strip()
    domain_tags = entry.get("domain_tags") if isinstance(entry.get("domain_tags"), list) else []
    category = classify_entry_category(
        headline or entry["raw_title"],
        raw_excerpt or " ".join(beats),
        str(entry.get("category") or "ia"),
        domain_tags=domain_tags,
    )
    resolved_kind = str(target_kind or entry.get("target_kind") or "news").strip().lower()
    if resolved_kind not in VALID_KINDS:
        resolved_kind = "news"

    canonical_url = entry["canonical_url"]
    tags = _sanitize_tags(summary_obj.get("tags"), category)
    item_id = build_item_id(canonical_url, headline or entry["raw_title"])
    visual = sanitize_visual_metadata(
        summary_obj,
        fallback_alt=headline or entry["raw_title"],
        headline=headline or entry["raw_title"],
        category=category,
    )
    reveal = sanitize_reveal(summary_obj.get("reveal"))

    image_url, image_status, image_obj = resolve_ai_image_descriptor(
        item_id,
        image_prompt=visual["image_prompt"],
        image_alt=visual["image_alt"],
        interaction_type=visual["interaction_type"],
        hotspots=visual["hotspots"],
        compare=visual["compare"],
        generated_dir=generated_dir,
    )

    politics_obj = None
    politics_type = None
    if category == "politica":
        politics_obj = sanitize_politics_metadata(
            summary_obj.get("politics"),
            source_name=entry["source_name"],
            source_url=canonical_url,
            source_bias=str(entry.get("bias") or ""),
            fallback_type=str(entry.get("politics_type") or ""),
            headline=headline or entry["raw_title"],
        )
        politics_type = politics_obj["type"]

    created_at_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    resolved_ingested_at = ingested_at or entry.get("ingested_at") or to_spain_date_str(created_at_iso)
    imp = compute_editorial_importance(entry)
    raw_entry_score = entry.get("importance_score")
    importance_score = (
        max(0, min(100, int(round(float(raw_entry_score)))))
        if isinstance(raw_entry_score, (int, float)) and not isinstance(raw_entry_score, bool)
        else imp["importance_score"]
    )
    importance_tier = str(entry.get("importance_tier") or "").strip().lower()
    if importance_tier not in ("major", "high", "normal"):
        importance_tier = importance_tier_from_score(importance_score)
    importance_reason = str(entry.get("importance_reason") or imp["importance_reason"]).strip()[:110]

    item = {
        "id": item_id,
        "canonical_url": canonical_url,
        "title_hash": entry.get("title_hash") or compute_title_hash(entry["raw_title"]),
        "kind": resolved_kind,
        "content_type": "curiosidad" if resolved_kind == "evergreen" else "noticia",
        "is_breakthrough": False if resolved_kind == "evergreen" else bool(entry.get("is_breakthrough", False)),
        "importance_score": importance_score,
        "importance_tier": importance_tier,
        "importance_reason": importance_reason,
        "category": category,
        "category_label": CATEGORY_LABELS[category],
        "politics_type": politics_type,
        "politics": politics_obj,
        "headline": headline,
        "summary_beats": beats,
        "takeaway": takeaway,
        "voice_script": voice_script,
        "source_name": entry["source_name"],
        "source_url": canonical_url,
        "published_at": entry["published_at"],
        "ingested_at": resolved_ingested_at,
        "tags": tags,
        "image_url": image_url,
        "image_prompt": visual["image_prompt"],
        "image_alt": visual["image_alt"],
        "image_status": image_status,
        "interaction_type": visual["interaction_type"],
        "hotspots": visual["hotspots"],
        "compare": visual["compare"],
        "reveal": reveal,
        "story": summary_obj.get("story") if isinstance(summary_obj.get("story"), dict) and validate_story(summary_obj.get("story"))[0] else None,
        "image": image_obj,
        "created_at": created_at_iso,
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
            return rows
    except Exception as exc:
        logger.warning("No se pudo consultar histórico en Supabase: %s", exc)
    return []


def upsert_to_supabase(
    items: list[dict[str, Any]],
    supabase_url: str,
    service_role_key: str,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
) -> bool:
    if not items:
        return True

    base = supabase_url.rstrip("/")
    endpoint = f"{base}/rest/v1/news_items?on_conflict=canonical_url"
    rows = [
        {
            "id": item["id"],
            "canonical_url": item["canonical_url"],
            "title_hash": item["title_hash"],
            "kind": item.get("kind", "news"),
            "category": item["category"],
            "category_label": item["category_label"],
            "headline": item["headline"],
            "summary_beats": item["summary_beats"],
            "takeaway": item["takeaway"],
            "voice_script": item.get("voice_script"),
            "source_name": item["source_name"],
            "source_url": item["source_url"],
            "published_at": item["published_at"],
            "tags": item["tags"],
            "image": item.get("image"),
            "image_prompt": item.get("image_prompt"),
            "reveal": item.get("reveal"),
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
      <description>Ejemplo local de prueba sin red para validar parseo, 16 categorias e imagen IA en Swipe v3.</description>
      <pubDate>Sun, 20 Dec 2026 06:25:00 GMT</pubDate>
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
            "Este modo dry-run valida normalización de URLs, 16 categorías e imagen IA sin usar red.",
        ],
        "takeaway": "Quédate con esto: el pipeline v3 de Swipe genera texto, voz e ilustración IA única.",
        "voice_script": (
            f"{entry['raw_title'][:75]}. {entry['source_name']} publica una novedad relevante en "
            f"{entry['category_label']}. Quédate con esto: Swipe está listo para ejecutarse cada día."
        ),
        "tags": [entry["category"], "dry-run", "swipe"],
        "image_prompt": build_default_image_prompt(entry["raw_title"][:75], entry["category"]),
        "image_alt": f"Ilustración editorial sobre {entry['category_label']}",
        "interaction_type": "parallax",
        "hotspots": [],
        "compare": None,
        "reveal": {
            "type": "fact",
            "prompt": "¿Cómo se genera la imagen de cada tarjeta?",
            "options": [],
            "correct_index": 0,
            "answer": "Cada tarjeta tiene un prompt editorial único procesado bajo demanda en Cloudflare Workers AI.",
        },
    }
    return assemble_news_item(entry, summary_obj)


# ---------------------------------------------------------------------------
# Combinación permanente sin borrado y orquestación principal
# ---------------------------------------------------------------------------


def deduplicate_batch(
    items: list[dict[str, Any]],
    *,
    similarity_threshold: float = DEFAULT_TITLE_SIMILARITY_THRESHOLD,
) -> list[dict[str, Any]]:
    """Elimina duplicados estrictos dentro de un mismo lote (URL canónica, hash o similitud de titular)."""
    unique: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    seen_hashes: set[str] = set()
    seen_titles: list[str] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        canonical = normalize_url(str(item.get("canonical_url") or item.get("source_url") or ""))
        title = str(item.get("headline") or item.get("raw_title") or "").strip()
        title_hash = str(item.get("title_hash") or (compute_title_hash(title) if title else "")).strip()
        if canonical and canonical in seen_urls:
            continue
        if title_hash and title_hash in seen_hashes:
            continue
        if title and any(are_titles_similar(title, prev, threshold=similarity_threshold) for prev in seen_titles):
            continue
        if canonical:
            seen_urls.add(canonical)
        if title_hash:
            seen_hashes.add(title_hash)
        if title:
            seen_titles.append(title)
        unique.append(item)
    return unique


def send_gmail_alert(
    subject: str,
    body: str,
    *,
    recipient: str = ALERT_EMAIL_TO,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Envía alerta por SMTP SSL de Gmail (0 €/mes, sin tarjeta) cuando existen secretos;
    si no están configurados, emite un log explícito y devuelve `skipped_no_smtp_secret`.
    """
    to_addr = (recipient or os.environ.get("ALERT_EMAIL_TO", "") or ALERT_EMAIL_TO).strip()
    smtp_user = (
        os.environ.get("GMAIL_ALERT_USER", "").strip()
        or os.environ.get("ALERT_EMAIL_FROM", "").strip()
    )
    smtp_pass = (
        os.environ.get("GMAIL_APP_PASSWORD", "").strip()
        or os.environ.get("SMTP_PASSWORD", "").strip()
    )
    if dry_run:
        return {"status": "dry_run_skipped", "recipient": to_addr, "reason": "Modo --dry-run activo."}
    if not smtp_user or not smtp_pass:
        logger.warning(
            "Alerta Diarias para %s NO enviada por SMTP (faltan GMAIL_ALERT_USER / GMAIL_APP_PASSWORD). "
            "Asunto: %s | Causa: %s",
            to_addr,
            subject,
            body.replace("\n", " ")[:400],
        )
        return {
            "status": "skipped_no_smtp_secret",
            "recipient": to_addr,
            "reason": "Configura GMAIL_ALERT_USER y GMAIL_APP_PASSWORD (App Password de Gmail, 0 €/mes).",
        }

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = smtp_user
    msg["To"] = to_addr
    msg.set_content(body)
    try:
        context = ssl.create_default_context()
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=15, context=context) as server:
            server.login(smtp_user, smtp_pass)
            server.send_message(msg)
        logger.info("Alerta Gmail enviada correctamente a %s: %s", to_addr, subject)
        return {"status": "sent", "recipient": to_addr, "reason": ""}
    except Exception as exc:
        logger.error("Error enviando alerta Gmail a %s: %s", to_addr, exc)
        return {"status": "error", "recipient": to_addr, "reason": str(exc)[:200]}


def merge_archive(
    new_items: list[dict[str, Any]],
    existing_items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Combina nuevas piezas con TODO el historial previo sin eliminar piezas antiguas."""
    merged: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    seen_hashes: set[str] = set()

    for item in [*new_items, *existing_items]:
        canonical = normalize_url(str(item.get("canonical_url") or ""))
        title_hash = str(item.get("title_hash") or "").strip()
        if not canonical or canonical in seen_urls:
            continue
        if title_hash and title_hash in seen_hashes:
            continue
        seen_urls.add(canonical)
        if title_hash:
            seen_hashes.add(title_hash)
        merged.append(item)

    merged.sort(
        key=lambda x: (str(x.get("published_at") or ""), str(x.get("created_at") or ""), str(x.get("id") or "")),
        reverse=True,
    )
    return merged


def rebuild_archive_from_seeds(
    *,
    seed_paths: tuple[Path, ...] = (DEFAULT_SEED_PART1_PATH, DEFAULT_SEED_PART2_PATH, DEFAULT_SEED_PATH),
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    feed_path: Path = DEFAULT_FEED_PATH,
    status_path: Path = DEFAULT_STATUS_PATH,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
    page_size: int = DEFAULT_PAGE_SIZE,
    feed_mirror_limit: int = DEFAULT_FEED_MIRROR_LIMIT,
) -> dict[str, Any]:
    """Reconstruye `data/index.json`, `data/blocks/*.json` y `data/feed.json` desde seeds,
    preservando cualquier pieza adicional ya añadida por el robot en `data/blocks/*.json`.
    """
    by_url: dict[str, dict[str, Any]] = {}
    # 1) Cargar primero piezas actuales de los bloques (preserva noticias añadidas por el robot)
    for existing_item in _load_items_from_blocks(index_path, blocks_dir, generated_dir=generated_dir):
        by_url[existing_item["canonical_url"]] = existing_item

    # 2) Aplicar/actualizar con las piezas de seed (p. ej. historias 3D v2)
    for seed_file in seed_paths:
        if not seed_file.exists():
            continue
        raw = json.loads(seed_file.read_text(encoding="utf-8"))
        for raw_item in _extract_items_list(raw):
            hydrated = hydrate_existing_item(raw_item, generated_dir=generated_dir)
            if hydrated:
                by_url[hydrated["canonical_url"]] = hydrated

    items = merge_archive(list(by_url.values()), [])
    index_payload = save_archive_blocks(
        items,
        index_path=index_path,
        blocks_dir=blocks_dir,
        feed_path=feed_path,
        page_size=page_size,
        feed_mirror_limit=feed_mirror_limit,
    )
    status_payload = {
        "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "status": "ok",
        "trigger": "rebuild-archive",
        "added_count": len(items),
        "total_items": len(items),
        "blocks_count": len(index_payload["blocks"]),
        "sources_loaded": 0,
        "failed_sources": 0,
        "error_summary": "",
    }
    write_status_and_step_summary(status_path, status_payload, dry_run=False)
    return status_payload


def evaluate_entry_utility(entry: dict[str, Any]) -> tuple[bool, str]:
    """Filtro determinista de utilidad antes de resumir: evita relleno, publicidad,
    clickbait, rumores sin fuente y titulares vacíos."""
    title = str(entry.get("raw_title") or "").strip()
    excerpt = str(entry.get("excerpt") or "").strip()
    combined = f"{title} {excerpt}".strip()

    if len(title) < 16 or len(title.split()) < 3:
        return False, "titular_sin_contenido"
    if not str(entry.get("canonical_url") or "").strip():
        return False, "sin_fuente_enlazada"
    if len(excerpt) < 24 and len(title) < 38 and not FACT_CUE_RE.search(title):
        return False, "extracto_vacio_sin_datos"
    if AD_PROMO_RE.search(combined):
        return False, "publicidad_o_promo"
    if CLICKBAIT_RE.search(title):
        return False, "clickbait"
    letters = [ch for ch in title if ch.isalpha()]
    if len(letters) >= 18 and (sum(1 for ch in letters if ch.isupper()) / len(letters)) > 0.7:
        return False, "titular_gritado_clickbait"
    if title.count("!") >= 2:
        return False, "exceso_exclamaciones_clickbait"
    if (UNVERIFIED_RUMOR_RE.search(combined) or IMP_SOCIAL_RUMOR_RE.search(combined)) and entry.get("politics_type") != "fact_check":
        return False, "rumor_sin_fuente"
    return True, ""


def score_entry_utility(entry: dict[str, Any]) -> int:
    """Devuelve la puntuación de importancia real (0..100) combinando los 5 ejes editoriales."""
    raw_imp = entry.get("importance_score")
    if isinstance(raw_imp, (int, float)) and not isinstance(raw_imp, bool):
        return max(0, min(100, int(round(float(raw_imp)))))
    return compute_editorial_importance(entry)["importance_score"]


def select_balanced_candidates(
    candidates: list[dict[str, Any]],
    max_count: int,
    *,
    breakthrough_slots: int = DEFAULT_BREAKTHROUGH_RESERVED_SLOTS,
    spain_yesterday: str = "",
) -> list[dict[str, Any]]:
    """Selección por Importancia Real sin relleno:
    1) Reserva hasta `breakthrough_slots` (por defecto 4) huecos protegidos «nuevo de verdad»
       (hackeos grandes, IA, ciencia, salud e inventos con fuente primaria).
    2) Prioriza candidatas `major` (`importance_score >= 78`) globalmente aunque rompan el reparto por campos.
    3) Reparte el resto hasta `max_count` por importancia real (`high` >= 60 primero, luego `normal`),
       cediendo huecos vacíos al hecho más importante disponible.
    """
    if not candidates or max_count <= 0:
        return []

    enriched_candidates: list[dict[str, Any]] = []
    for entry in candidates:
        if "importance_score" not in entry or not isinstance(entry.get("importance_score"), (int, float)):
            imp = compute_editorial_importance(entry)
            entry = {
                **entry,
                "importance_score": imp["importance_score"],
                "importance_tier": imp["importance_tier"],
                "importance_reason": imp["importance_reason"],
            }
        enriched_candidates.append(entry)

    selected: list[dict[str, Any]] = []
    selected_keys: set[str] = set()
    selected_hashes: set[str] = set()
    selected_titles: list[str] = []

    def _entry_key(e: dict[str, Any]) -> str:
        return normalize_url(str(e.get("canonical_url") or e.get("source_url") or "")) or str(e.get("raw_title") or id(e))

    def _try_add(e: dict[str, Any]) -> bool:
        ek = _entry_key(e)
        if ek in selected_keys:
            return False
        title = str(e.get("raw_title") or e.get("headline") or "").strip()
        th = str(e.get("title_hash") or (compute_title_hash(title) if title else "")).strip()
        if th and th in selected_hashes:
            return False
        if title and any(are_titles_similar(title, prev) for prev in selected_titles):
            return False
        selected.append(e)
        selected_keys.add(ek)
        if th:
            selected_hashes.add(th)
        if title:
            selected_titles.append(title)
        return True

    # 1) Hueco protegido «nuevo de verdad» (prioriza ayer primero, luego mayor importancia real)
    reserved_limit = min(max(0, breakthrough_slots), max_count)
    if reserved_limit > 0:
        bt_pool = [e for e in enriched_candidates if e.get("is_breakthrough")]
        bt_pool.sort(
            key=lambda e: (
                0 if (spain_yesterday and e.get("published_at") == spain_yesterday) else 1,
                -score_entry_utility(e),
                str(e.get("published_at") or ""),
            )
        )
        for entry in bt_pool:
            if len(selected) >= reserved_limit:
                break
            _try_add(entry)

    # 2) Desplazamiento global para hechos `major` (`importance_score >= 78`), incluso si rompen reparto por campos
    if len(selected) < max_count:
        major_pool = [
            e for e in enriched_candidates
            if _entry_key(e) not in selected_keys and score_entry_utility(e) >= IMPORTANCE_MAJOR_THRESHOLD
        ]
        major_pool.sort(
            key=lambda e: (
                -score_entry_utility(e),
                0 if (spain_yesterday and e.get("published_at") == spain_yesterday) else 1,
                str(e.get("published_at") or ""),
            )
        )
        for entry in major_pool:
            if len(selected) >= max_count:
                break
            _try_add(entry)

    # 3) Resto de huecos repartidos por tier de importancia (`high` primero, luego `normal`) entre campos con valor;
    # si un campo no tiene noticias relevantes, sus huecos pasan automáticamente a otros campos con noticias.
    def _fill_round_robin(pool: list[dict[str, Any]]) -> None:
        if not pool or len(selected) >= max_count:
            return
        buckets: dict[str, list[dict[str, Any]]] = {}
        for entry in pool:
            cat = str(entry.get("category") or "ia")
            key = f"politica:{entry.get('politics_type') or 'espana'}" if cat == "politica" else cat
            buckets.setdefault(key, []).append(entry)
        for key in buckets:
            buckets[key].sort(key=lambda e: (-score_entry_utility(e), str(e.get("published_at") or "")))

        bucket_keys = sorted(
            buckets.keys(),
            key=lambda k: (-score_entry_utility(buckets[k][0]), 0 if k.startswith("politica:") else 1, k),
        )
        round_idx = 0
        while len(selected) < max_count:
            added_in_round = False
            for key in bucket_keys:
                items = buckets[key]
                if round_idx < len(items):
                    if _try_add(items[round_idx]):
                        added_in_round = True
                        if len(selected) >= max_count:
                            break
            if not added_in_round:
                break
            round_idx += 1

    remaining_high = [
        e for e in enriched_candidates
        if _entry_key(e) not in selected_keys and score_entry_utility(e) >= IMPORTANCE_HIGH_THRESHOLD
    ]
    _fill_round_robin(remaining_high)

    remaining_normal = [
        e for e in enriched_candidates
        if _entry_key(e) not in selected_keys
    ]
    _fill_round_robin(remaining_normal)

    return selected


def select_curiosity_candidates_by_category(
    candidates: list[dict[str, Any]],
    *,
    existing_today_by_cat: dict[str, int],
    max_per_cat: int = DEFAULT_MAX_CURIOSITIES_PER_CAT,
    max_total: int = DEFAULT_MAX_CURIOSITIES_DAILY,
    candidates_per_slot: int = 2,
) -> list[dict[str, Any]]:
    """Selecciona candidatas verificadas para el cupo SEPARADO de curiosidades
    respetando 1 por campo y máximo `max_total` (17/día), priorizando Tier 1 sobre Tier 2.
    """
    if not candidates or max_per_cat <= 0 or max_total <= 0:
        return []
    already_total = sum(existing_today_by_cat.values())
    remaining_global_slots = max(0, max_total - already_total)
    if remaining_global_slots <= 0:
        return []

    by_cat: dict[str, list[dict[str, Any]]] = {}
    for entry in candidates:
        if not is_evergreen_curiosity_candidate(entry):
            continue
        cat = normalize_category(str(entry.get("category") or "ia"))
        if existing_today_by_cat.get(cat, 0) >= max_per_cat:
            continue
        by_cat.setdefault(cat, []).append(entry)

    selected: list[dict[str, Any]] = []
    slots_allocated = 0
    for cat in sorted(by_cat.keys(), key=lambda c: (0 if c == "curiosidades" else 1, c)):
        if slots_allocated >= remaining_global_slots:
            break
        remaining_cat = max(0, max_per_cat - existing_today_by_cat.get(cat, 0))
        take_slots = min(remaining_cat, remaining_global_slots - slots_allocated)
        if take_slots <= 0:
            continue
        ordered_cat = sorted(
            by_cat[cat],
            key=lambda e: (infer_source_tier(e), -score_entry_utility(e), str(e.get("canonical_url") or "")),
        )
        selected.extend(ordered_cat[: take_slots * max(1, candidates_per_slot)])
        slots_allocated += take_slots
    return selected


def run_pipeline(
    *,
    sources_path: Path = DEFAULT_SOURCES_PATH,
    feed_path: Path = DEFAULT_FEED_PATH,
    seed_paths: tuple[Path | None, ...] = (DEFAULT_SEED_PART1_PATH, DEFAULT_SEED_PART2_PATH, DEFAULT_SEED_PATH),
    index_path: Path = DEFAULT_INDEX_PATH,
    blocks_dir: Path = DEFAULT_BLOCKS_DIR,
    status_path: Path = DEFAULT_STATUS_PATH,
    generated_dir: Path = DEFAULT_GENERATED_IMAGES_DIR,
    page_size: int = DEFAULT_PAGE_SIZE,
    feed_mirror_limit: int = DEFAULT_FEED_MIRROR_LIMIT,
    max_new: int = DEFAULT_MAX_NEW_ITEMS,
    max_curiosities_per_cat: int = DEFAULT_MAX_CURIOSITIES_PER_CAT,
    breakthrough_slots: int = DEFAULT_BREAKTHROUGH_RESERVED_SLOTS,
    max_per_source: int = DEFAULT_MAX_PER_SOURCE,
    timeout: int = DEFAULT_TIMEOUT_SECONDS,
    dry_run: bool = False,
    reference_now: datetime | None = None,
    fetch_fn: Callable[[str, int], bytes] = fetch_url_bytes,
    summarize_fn: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
    request_delay: float | None = None,
) -> dict[str, Any]:
    """Ejecuta el pipeline diario v4 de Swipe: hasta 20 noticias relevantes de ayer sin curiosidades
    de relleno, con hueco protegido «nuevo de verdad» (2–3 descubrimientos/estudios verificables;
    si se publicaron hace 2–30 días conservan su fecha original real para Semanales/Mensuales).
    """
    spain_today, spain_yesterday = get_spain_dates(reference_now)
    spain_retry_window_start = (
        datetime.strptime(spain_today, "%Y-%m-%d") - timedelta(days=DIARIAS_RETRY_WINDOW_DAYS)
    ).strftime("%Y-%m-%d")
    spain_month_start = (
        datetime.strptime(spain_today, "%Y-%m-%d") - timedelta(days=DEFAULT_BREAKTHROUGH_LOOKBACK_DAYS)
    ).strftime("%Y-%m-%d")

    existing_items = load_all_existing_items(
        index_path=index_path,
        blocks_dir=blocks_dir,
        feed_path=feed_path,
        seed_paths=seed_paths,
        generated_dir=generated_dir,
    )
    dedup_index = DeduplicationIndex(existing_items)

    # Control estricto de cupo diario de curiosidades ya ingresadas hoy (hora España) por campo
    existing_curiosities_today_by_cat: dict[str, int] = {}
    for prev in existing_items:
        if prev.get("kind") == "evergreen":
            prev_ingested = str(
                prev.get("ingested_at")
                or to_spain_date_str(str(prev.get("created_at") or ""), now=reference_now, fallback="")
            )[:10]
            if prev_ingested == spain_today:
                cat = normalize_category(str(prev.get("category") or "ia"))
                existing_curiosities_today_by_cat[cat] = existing_curiosities_today_by_cat.get(cat, 0) + 1

    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    supabase_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    has_supabase = bool(supabase_url and supabase_key and not dry_run)

    if has_supabase:
        for row in fetch_existing_supabase_index(supabase_url, supabase_key, timeout=timeout):
            dedup_index.add(
                canonical_url=str(row.get("canonical_url") or ""),
                title=str(row.get("headline") or ""),
                title_hash=str(row.get("title_hash") or ""),
            )

    sources = load_sources(sources_path)
    raw_news_candidates: list[dict[str, Any]] = []
    raw_retry_candidates: list[dict[str, Any]] = []
    raw_curiosity_candidates: list[dict[str, Any]] = []
    failed_sources = 0
    duplicates_skipped = 0
    republications_rejected = 0
    wrong_date_skipped = 0
    utility_rejected = 0
    utility_reject_reasons: dict[str, int] = {}
    error_notes: list[str] = []

    def _record_reject(reason: str, *, is_repub: bool = False) -> None:
        nonlocal republications_rejected, utility_rejected
        if is_repub:
            republications_rejected += 1
        utility_rejected += 1
        utility_reject_reasons[reason] = utility_reject_reasons.get(reason, 0) + 1

    if dry_run:
        logger.info("Modo --dry-run activo: sin llamadas de red ni claves API.")
        sample_source = (
            sources[0]
            if sources
            else {"id": "dry-run-ia", "name": "Google AI Blog (Demo)", "category": "ia", "language": "es", "content_kind": "news"}
        )
        for entry in parse_feed_xml(DRY_RUN_RSS_FIXTURE, sample_source):
            entry["published_at"] = spain_yesterday
            entry["has_pub_date"] = True
            entry["target_kind"] = "news"
            entry["ingested_at"] = spain_today
            if dedup_index.is_duplicate(entry["canonical_url"], entry["raw_title"], entry["title_hash"]):
                duplicates_skipped += 1
                continue
            is_repub, repub_reason = detect_old_republication(entry, reference_date=spain_yesterday)
            if is_repub:
                _record_reject(repub_reason, is_repub=True)
                continue
            ok_util, reject_reason = evaluate_entry_utility(entry)
            if not ok_util:
                _record_reject(reject_reason)
                continue
            raw_news_candidates.append(entry)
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

            added_news_for_source = 0
            added_cur_for_source = 0
            source_content_kind = str(source.get("content_kind") or "news").strip().lower()

            for entry in parsed_entries:
                if added_news_for_source >= max_per_source and added_cur_for_source >= 1:
                    break
                if dedup_index.is_duplicate(entry["canonical_url"], entry["raw_title"], entry["title_hash"]):
                    duplicates_skipped += 1
                    continue

                if source_content_kind != "evergreen":
                    is_repub, repub_reason = detect_old_republication(entry, reference_date=spain_yesterday)
                    if is_repub:
                        _record_reject(repub_reason, is_repub=True)
                        logger.info("Candidata descartada (%s): %s", repub_reason, entry.get("raw_title", "")[:80])
                        continue

                ok_util, reject_reason = evaluate_entry_utility(entry)
                if not ok_util:
                    _record_reject(reject_reason)
                    logger.info("Candidata descartada (%s): %s", reject_reason, entry.get("raw_title", "")[:80])
                    continue

                # Puntuación determinista de Importancia Real (5 ejes) y detección «nuevo de verdad»
                imp = compute_editorial_importance(entry, source, reference_now=reference_now)
                entry["importance_score"] = imp["importance_score"]
                entry["importance_tier"] = imp["importance_tier"]
                entry["importance_reason"] = imp["importance_reason"]
                entry["source_tier"] = imp["source_tier"]

                is_bt = is_breakthrough_candidate(entry, source)
                is_major = imp["importance_score"] >= IMPORTANCE_MAJOR_THRESHOLD
                pub_day = str(entry.get("published_at") or "")
                has_pub = bool(entry.get("has_pub_date", True))

                # Ignorar eventos futuros (ej. webinars/virtual events con pubDate > hoy en España)
                if source_content_kind != "evergreen" and has_pub and pub_day > spain_today:
                    wrong_date_skipped += 1
                    continue

                # Criterio principal (Diarias): SOLO published_at == spain_yesterday y fuente no-evergreen
                is_yesterday_news = (
                    source_content_kind != "evergreen"
                    and has_pub
                    and pub_day == spain_yesterday
                )
                if is_yesterday_news and added_news_for_source < max_per_source:
                    entry["target_kind"] = "news"
                    entry["is_breakthrough"] = is_bt
                    entry["ingested_at"] = spain_today
                    raw_news_candidates.append(entry)
                    dedup_index.add(entry["canonical_url"], entry["raw_title"], entry["title_hash"])
                    added_news_for_source += 1
                    continue

                # Ventana de recuperación (2–30 días) para «nuevo de verdad» o hechos `major` (>= 78):
                # entra con su `published_at` original REAL (NUNCA disfrazada de ayer) para Semanales/Mensuales
                is_recent_major_or_bt = (
                    (is_bt or is_major)
                    and source_content_kind != "evergreen"
                    and has_pub
                    and spain_month_start <= pub_day < spain_yesterday
                )
                if is_recent_major_or_bt and added_news_for_source < max_per_source:
                    entry["target_kind"] = "news"
                    entry["is_breakthrough"] = bool(is_bt)
                    entry["ingested_at"] = spain_today
                    raw_news_candidates.append(entry)
                    dedup_index.add(entry["canonical_url"], entry["raw_title"], entry["title_hash"])
                    added_news_for_source += 1
                    continue

                # Cupo SEPARADO de Curiosidades verificadas (1/campo, máx 17/día, Tier 1-2, filtro estricto anti-noticia)
                cat = normalize_category(str(entry.get("category") or "ia"))
                if (
                    max_curiosities_per_cat > 0
                    and added_cur_for_source < 1
                    and existing_curiosities_today_by_cat.get(cat, 0) < max_curiosities_per_cat
                ):
                    if source_content_kind == "evergreen":
                        disallowed_cur, cur_reject_reason = is_disallowed_in_curiosities(entry)
                        if disallowed_cur:
                            _record_reject(cur_reject_reason)
                            continue
                        if infer_source_tier(entry, source) > 2:
                            _record_reject("curiosidad_rechazada_fuente_tier3")
                            continue
                    if is_evergreen_curiosity_candidate(entry, source):
                        entry["target_kind"] = "evergreen"
                        entry["is_breakthrough"] = False
                        entry["ingested_at"] = spain_today
                        raw_curiosity_candidates.append(entry)
                        dedup_index.add(entry["canonical_url"], entry["raw_title"], entry["title_hash"])
                        added_cur_for_source += 1
                        continue

                # Guardar candidatas de ventana de 2–3 días para reintento si Diarias queda < 10 piezas únicas
                # (conservando SIEMPRE su fecha original real `published_at`).
                is_retry_window_news = (
                    source_content_kind != "evergreen"
                    and has_pub
                    and spain_retry_window_start <= pub_day < spain_yesterday
                )
                if is_retry_window_news and added_news_for_source < max_per_source:
                    retry_entry = dict(entry)
                    retry_entry["target_kind"] = "news"
                    retry_entry["is_breakthrough"] = bool(is_bt)
                    retry_entry["ingested_at"] = spain_today
                    raw_retry_candidates.append(retry_entry)

                # No cumplió fecha de ayer para noticias ni calificó como descubrimiento verificable reciente
                if source_content_kind != "evergreen" and (not has_pub or pub_day != spain_yesterday):
                    wrong_date_skipped += 1

    # Equilibra hasta 20 noticias relevantes reservando 2–3 huecos protegidos «nuevo de verdad»
    news_candidates = (
        select_balanced_candidates(
            raw_news_candidates,
            max_new * 2,
            breakthrough_slots=breakthrough_slots,
            spain_yesterday=spain_yesterday,
        )
        if max_new > 0
        else []
    )
    curiosity_candidates = (
        select_curiosity_candidates_by_category(
            raw_curiosity_candidates,
            existing_today_by_cat=existing_curiosities_today_by_cat,
            max_per_cat=max_curiosities_per_cat,
        )
        if max_curiosities_per_cat > 0
        else []
    )

    missing_api_key = False
    if summarize_fn is None:
        if dry_run:
            summarize_fn = mock_summarize_for_dry_run
        else:
            api_key = os.environ.get("GEMINI_API_KEY", "").strip()
            model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
            if not api_key:
                missing_api_key = True
                msg = "Variable GEMINI_API_KEY no definida; se conserva el archivo previo."
                logger.warning(msg)
                error_notes.append(msg)

            def _default_gemini_summarizer(entry: dict[str, Any]) -> dict[str, Any] | None:
                return summarize_with_gemini(
                    entry,
                    api_key=api_key,
                    model=model,
                    timeout=timeout,
                    generated_dir=generated_dir,
                )

            summarize_fn = _default_gemini_summarizer

    if request_delay is None:
        if dry_run:
            request_delay = 0.0
        else:
            try:
                request_delay = float(os.environ.get("GEMINI_REQUEST_DELAY", DEFAULT_GEMINI_DELAY_SECONDS))
            except ValueError:
                request_delay = DEFAULT_GEMINI_DELAY_SECONDS

    new_news_items: list[dict[str, Any]] = []
    new_curiosity_items: list[dict[str, Any]] = []
    news_by_category: dict[str, int] = {}
    curiosities_by_category: dict[str, int] = {}
    breakthroughs_added_count = 0
    consecutive_fatal = 0
    fast_aborted = False
    gemini_calls_made = 0

    def _summarize_entry(entry: dict[str, Any], forced_kind: str) -> dict[str, Any] | None:
        nonlocal consecutive_fatal, fast_aborted, duplicates_skipped, gemini_calls_made
        if gemini_calls_made > 0 and request_delay > 0:
            time.sleep(request_delay)
        gemini_calls_made += 1
        try:
            item = summarize_fn(entry)
        except GeminiFatalError as fatal_exc:
            consecutive_fatal = MAX_CONSECUTIVE_GEMINI_FATAL if fatal_exc.immediate_abort else consecutive_fatal + 1
            error_notes.append(str(fatal_exc))
            if consecutive_fatal >= MAX_CONSECUTIVE_GEMINI_FATAL:
                fast_aborted = True
                logger.error(
                    "Corte rápido activado tras %d fallos fatales consecutivos de Gemini: %s",
                    consecutive_fatal,
                    fatal_exc,
                )
            return None

        if item is None:
            return None

        consecutive_fatal = 0
        item["kind"] = forced_kind
        item["content_type"] = "curiosidad" if forced_kind == "evergreen" else "noticia"
        if forced_kind == "evergreen":
            item["is_breakthrough"] = False
            disallowed_post, post_reason = is_disallowed_in_curiosities(item)
            if disallowed_post:
                _record_reject(post_reason)
                logger.info("Omitida curiosidad tras resumen (%s): %s", post_reason, item["headline"])
                return None
        item["ingested_at"] = spain_today
        all_prior = [*existing_items, *new_news_items, *new_curiosity_items]
        if any(are_titles_similar(item["headline"], prev["headline"]) for prev in all_prior):
            duplicates_skipped += 1
            logger.info("Omitida pieza por titular resumido muy similar: %s", item["headline"])
            return None
        return item

    diarias_retry_triggered = False
    diarias_retry_added_count = 0
    diarias_root_cause = ""
    alert_result: dict[str, Any] = {"status": "not_needed", "recipient": ALERT_EMAIL_TO, "reason": ""}

    if not missing_api_key:
        # Hasta max_new (20) noticias relevantes con hueco protegido interno «nuevo de verdad»
        for entry in news_candidates:
            if fast_aborted or len(new_news_items) >= max_new:
                break
            item = _summarize_entry(entry, "news")
            if item is not None:
                item["is_breakthrough"] = bool(entry.get("is_breakthrough", False))
                new_news_items.append(item)
                cat = item["category"]
                news_by_category[cat] = news_by_category.get(cat, 0) + 1
                if item["is_breakthrough"]:
                    breakthroughs_added_count += 1

        # Si Diarias (`published_at == spain_yesterday`) queda por debajo de 10 únicas, reintentar con
        # ventana de 2–3 días preservando la fecha original real (NUNCA rellenar con repetidas ni Curiosidades).
        yesterday_unique_news = deduplicate_batch(
            [
                it for it in [*new_news_items, *existing_items]
                if it.get("kind") == "news" and str(it.get("published_at") or "")[:10] == spain_yesterday
            ]
        )
        if not dry_run and not fast_aborted and len(yesterday_unique_news) < MIN_DIARIAS_ITEMS:
            diarias_retry_triggered = True
            needed = min(max(0, max_new - len(new_news_items)), MIN_DIARIAS_ITEMS - len(yesterday_unique_news))
            if needed > 0 and raw_retry_candidates:
                selected_retry = select_balanced_candidates(
                    raw_retry_candidates,
                    needed * 2,
                    breakthrough_slots=0,
                    spain_yesterday=spain_yesterday,
                )
                for entry in selected_retry:
                    if fast_aborted or diarias_retry_added_count >= needed or len(new_news_items) >= max_new:
                        break
                    if dedup_index.is_duplicate(entry["canonical_url"], entry["raw_title"], entry["title_hash"]):
                        continue
                    # Preserve original published_at strictly
                    original_pub = str(entry.get("published_at") or "")[:10]
                    item = _summarize_entry(entry, "news")
                    if item is not None:
                        if original_pub:
                            item["published_at"] = original_pub
                        item["is_breakthrough"] = bool(entry.get("is_breakthrough", False))
                        new_news_items.append(item)
                        dedup_index.add(item["canonical_url"], item["headline"], item["title_hash"])
                        cat = item["category"]
                        news_by_category[cat] = news_by_category.get(cat, 0) + 1
                        diarias_retry_added_count += 1
                        if item["is_breakthrough"]:
                            breakthroughs_added_count += 1

            cause_parts = [
                f"Solo {len(yesterday_unique_news)} noticias únicas de ayer ({spain_yesterday}) < mínimo {MIN_DIARIAS_ITEMS}.",
                f"Fuentes: {len(sources)} cargadas, {failed_sources} fallidas.",
                f"Descartes: wrong_date={wrong_date_skipped}, duplicados={duplicates_skipped}, republicaciones={republications_rejected}, utilidad={utility_rejected}.",
                f"Reintento ventana {DIARIAS_RETRY_WINDOW_DAYS} días ({spain_retry_window_start}..{spain_yesterday}): +{diarias_retry_added_count} piezas (conservando fecha original).",
            ]
            if fast_aborted:
                cause_parts.append("Corte rápido de Gemini activado.")
            diarias_root_cause = " ".join(cause_parts)
            alert_result = send_gmail_alert(
                subject=f"[Swipe] Alerta Diarias < {MIN_DIARIAS_ITEMS} ({spain_yesterday}: {len(yesterday_unique_news)} únicas)",
                body=(
                    f"Fecha España: {spain_today} (ayer: {spain_yesterday})\n"
                    f"Causa exacta:\n{diarias_root_cause}\n\n"
                    f"Errores registrados: {' | '.join(dict.fromkeys(error_notes)) or 'Ninguno'}\n"
                ),
                recipient=ALERT_EMAIL_TO,
                dry_run=dry_run,
            )

        # Cupo SEPARADO de Curiosidades verificadas (1/campo, máx 17/día; NUNCA resta de las 20 noticias)
        existing_curiosities_today_total = sum(existing_curiosities_today_by_cat.values())
        max_curiosities_daily = min(
            DEFAULT_MAX_CURIOSITIES_DAILY,
            max(0, max_curiosities_per_cat) * len(CATEGORY_LABELS),
        )
        for entry in curiosity_candidates:
            if fast_aborted or max_curiosities_per_cat <= 0:
                break
            if existing_curiosities_today_total + len(new_curiosity_items) >= max_curiosities_daily:
                break
            cat = normalize_category(str(entry.get("category") or "ia"))
            already_today = existing_curiosities_today_by_cat.get(cat, 0) + curiosities_by_category.get(cat, 0)
            if already_today >= max_curiosities_per_cat:
                continue
            item = _summarize_entry(entry, "evergreen")
            if item is not None:
                new_curiosity_items.append(item)
                item_cat = item["category"]
                curiosities_by_category[item_cat] = curiosities_by_category.get(item_cat, 0) + 1

    new_news_items = deduplicate_batch(new_news_items)
    new_curiosity_items = deduplicate_batch(new_curiosity_items)
    new_items = [*new_news_items, *new_curiosity_items]
    merged_items = merge_archive(new_items, existing_items)
    blocks_count = math.ceil(len(merged_items) / page_size) if merged_items else 0
    supabase_synced = False
    wrote_feed = False

    if not dry_run:
        if has_supabase and new_items:
            supabase_synced = upsert_to_supabase(new_items, supabase_url, supabase_key, timeout=timeout)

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
                "Archivo histórico actualizado: %d noticias + %d curiosidades nuevas, %d totales en %d bloques.",
                len(new_news_items),
                len(new_curiosity_items),
                len(merged_items),
                blocks_count,
            )
        else:
            logger.info("Sin nuevas piezas válidas hoy; se conserva intacto el archivo previo (%d piezas).", len(existing_items))

    if failed_sources > 0:
        error_notes.append(f"{failed_sources}/{len(sources)} fuentes RSS fallaron")

    if dry_run:
        run_status = "dry_run"
    elif missing_api_key:
        run_status = "skipped_no_key"
    elif fast_aborted and not new_items:
        run_status = "error"
    elif fast_aborted or (failed_sources > 0 and failed_sources == len(sources) and len(sources) > 0):
        run_status = "partial" if new_items else "error"
    else:
        run_status = "ok"

    reject_summary = ", ".join(
        f"{k}={v}" for k, v in sorted(utility_reject_reasons.items(), key=lambda pair: (-pair[1], pair[0]))
    )[:220]
    trigger_name = os.environ.get("GITHUB_EVENT_NAME") or ("dry-run" if dry_run else "local")
    status_payload = {
        "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "status": run_status,
        "trigger": trigger_name,
        "spain_today": spain_today,
        "spain_yesterday": spain_yesterday,
        "max_new": max_new,
        "max_curiosities_per_cat": max_curiosities_per_cat,
        "breakthrough_slots": breakthrough_slots,
        "added_count": len(new_items),
        "news_added_count": len(new_news_items),
        "breakthroughs_added_count": breakthroughs_added_count,
        "news_by_category": news_by_category,
        "curiosities_added_count": len(new_curiosity_items),
        "curiosities_by_category": curiosities_by_category,
        "duplicates_skipped": duplicates_skipped,
        "republications_rejected": republications_rejected,
        "wrong_date_skipped": wrong_date_skipped,
        "utility_rejected": utility_rejected,
        "utility_reject_summary": reject_summary,
        "total_items": len(merged_items),
        "blocks_count": blocks_count,
        "sources_loaded": len(sources),
        "failed_sources": failed_sources,
        "fast_aborted": fast_aborted,
        "diarias_retry_triggered": diarias_retry_triggered,
        "diarias_retry_added_count": diarias_retry_added_count,
        "diarias_retry_window_days": DIARIAS_RETRY_WINDOW_DAYS if diarias_retry_triggered else 0,
        "diarias_root_cause": diarias_root_cause,
        "alert_status": alert_result.get("status", "not_needed"),
        "alert_recipient": alert_result.get("recipient", ALERT_EMAIL_TO),
        "error_summary": " | ".join(dict.fromkeys(error_notes))[:320],
    }
    write_status_and_step_summary(status_path, status_payload, dry_run=dry_run)

    return {
        "dry_run": dry_run,
        "status": run_status,
        "spain_today": spain_today,
        "spain_yesterday": spain_yesterday,
        "max_new": max_new,
        "max_curiosities_per_cat": max_curiosities_per_cat,
        "sources_loaded": len(sources),
        "failed_sources": failed_sources,
        "candidates": len(news_candidates) + len(curiosity_candidates),
        "news_candidates": len(news_candidates),
        "curiosity_candidates": len(curiosity_candidates),
        "duplicates_skipped": duplicates_skipped,
        "republications_rejected": republications_rejected,
        "wrong_date_skipped": wrong_date_skipped,
        "utility_rejected": utility_rejected,
        "utility_reject_reasons": utility_reject_reasons,
        "new_items_count": len(new_items),
        "news_added_count": len(new_news_items),
        "breakthroughs_added_count": breakthroughs_added_count,
        "news_by_category": news_by_category,
        "curiosities_added_count": len(new_curiosity_items),
        "curiosities_by_category": curiosities_by_category,
        "diarias_retry_triggered": diarias_retry_triggered,
        "diarias_retry_added_count": diarias_retry_added_count,
        "diarias_root_cause": diarias_root_cause,
        "alert_status": alert_result.get("status", "not_needed"),
        "total_items_count": len(merged_items),
        "blocks_count": blocks_count,
        "wrote_feed": wrote_feed,
        "fast_aborted": fast_aborted,
        "supabase_synced": supabase_synced,
        "error_summary": status_payload["error_summary"],
        "new_items": new_items,
    }


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Pipeline diario v3 de Swipe: RSS/Atom, 17 categorías, bloques permanentes e imagen IA."
    )
    parser.add_argument("--dry-run", action="store_true", help="Ejecuta pruebas offline sin red ni claves API.")
    parser.add_argument(
        "--rebuild-archive",
        action="store_true",
        help="Reconstruye data/index.json, data/blocks/ y data/feed.json desde seed-part1.json y seed-part2.json.",
    )
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES_PATH, help="Ruta a config/sources.json")
    parser.add_argument("--feed", type=Path, default=DEFAULT_FEED_PATH, help="Ruta a data/feed.json")
    parser.add_argument("--index", type=Path, default=DEFAULT_INDEX_PATH, help="Ruta a data/index.json")
    parser.add_argument("--blocks-dir", type=Path, default=DEFAULT_BLOCKS_DIR, help="Directorio data/blocks/")
    parser.add_argument("--status", type=Path, default=DEFAULT_STATUS_PATH, help="Ruta a data/status.json")
    parser.add_argument("--page-size", type=int, default=DEFAULT_PAGE_SIZE, help="Piezas por bloque (por defecto 10)")
    parser.add_argument("--max-new", type=int, default=DEFAULT_MAX_NEW_ITEMS, help="Máximo de noticias nuevas de ayer (por defecto 20)")
    parser.add_argument(
        "--max-curiosities-per-cat",
        type=int,
        default=DEFAULT_MAX_CURIOSITIES_PER_CAT,
        help="Máximo de curiosidades verificadas por campo y día en cupo separado (por defecto 1, máx 17/día)",
    )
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

    if args.rebuild_archive:
        summary = rebuild_archive_from_seeds(
            index_path=args.index,
            blocks_dir=args.blocks_dir,
            feed_path=args.feed,
            status_path=args.status,
            page_size=args.page_size,
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    result = run_pipeline(
        sources_path=args.sources,
        feed_path=args.feed,
        index_path=args.index,
        blocks_dir=args.blocks_dir,
        status_path=args.status,
        page_size=args.page_size,
        max_new=args.max_new,
        max_curiosities_per_cat=args.max_curiosities_per_cat,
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
