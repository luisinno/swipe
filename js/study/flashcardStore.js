/* ==========================================================================
   Swipe v7 — Local Spaced-Repetition Flashcard Store (`flashcardStore.js`)
   - 100 % local in device `localStorage` (NO account, NO personal data!)
   - Simple spaced repetition schedule:
     * "Repasar" -> due immediately today (interval = 0 days)
     * "La sé"   -> progresses 0 -> 1 day (mañana) -> 3 days (en 3 días) -> mastered
       and immediately removes the card from today's due Review queue!
   - Also manages "Guardar flashcards" saved decks per article
   ========================================================================== */

const STORAGE_KEY = 'swipe_flashcards_srs_v1';
const DAY_MS = 86_400_000;

function readState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { cards: {}, savedDecks: {} };
    const parsed = JSON.parse(raw);
    return {
      cards: parsed?.cards && typeof parsed.cards === 'object' ? parsed.cards : {},
      savedDecks: parsed?.savedDecks && typeof parsed.savedDecks === 'object' ? parsed.savedDecks : {}
    };
  } catch {
    return { cards: {}, savedDecks: {} };
  }
}

function writeState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore restricted storage mode errors
  }
}

export function cardKey(itemId, fcId) {
  return `${itemId}::${fcId}`;
}

export function createFlashcardStore({ onChange } = {}) {
  let data = readState();
  const notify = () => {
    writeState(data);
    if (typeof onChange === 'function') onChange(getStats());
  };

  function getCardState(itemId, fcId) {
    return data.cards[cardKey(itemId, fcId)] || null;
  }

  function markReview(item, fc) {
    if (!item?.id || !fc?.id) return null;
    const key = cardKey(item.id, fc.id);
    const now = Date.now();
    const entry = {
      key,
      itemId: item.id,
      fcId: fc.id,
      headline: item.headline || '',
      category: item.category || 'ia',
      categoryLabel: item.category_label || item.category || '',
      tag: fc.tag || 'Clave',
      front: fc.front || '',
      back: fc.back || '',
      status: 'review',
      intervalDays: 0,
      dueAt: now,
      updatedAt: now
    };
    data.cards[key] = entry;
    notify();
    return entry;
  }

  function markKnown(item, fc) {
    if (!item?.id || !fc?.id) return null;
    const key = cardKey(item.id, fc.id);
    const prev = data.cards[key];
    const now = Date.now();

    // Simple spaced repetition: today(0) -> mañana(1d) -> en 3 días(3d) -> dominada
    let nextInterval = 1;
    let nextStatus = 'scheduled';
    if (!prev || prev.status === 'review' || prev.intervalDays === 0) {
      nextInterval = 1;
      nextStatus = 'known';
    } else if (prev.intervalDays === 1) {
      nextInterval = 3;
      nextStatus = 'known';
    } else {
      nextInterval = 7;
      nextStatus = 'mastered';
    }

    const entry = {
      key,
      itemId: item.id,
      fcId: fc.id,
      headline: item.headline || prev?.headline || '',
      category: item.category || prev?.category || 'ia',
      categoryLabel: item.category_label || prev?.categoryLabel || '',
      tag: fc.tag || prev?.tag || 'Clave',
      front: fc.front || prev?.front || '',
      back: fc.back || prev?.back || '',
      status: nextStatus,
      intervalDays: nextInterval,
      dueAt: now + nextInterval * DAY_MS,
      updatedAt: now
    };
    data.cards[key] = entry;
    notify();
    return entry;
  }

  function isDeckSaved(itemId) {
    return Boolean(data.savedDecks[itemId]);
  }

  function toggleSaveDeck(item, flashcards) {
    if (!item?.id) return false;
    if (data.savedDecks[item.id]) {
      delete data.savedDecks[item.id];
      notify();
      return false;
    }
    const cards = Array.isArray(flashcards) ? flashcards : [];
    data.savedDecks[item.id] = {
      itemId: item.id,
      headline: item.headline || '',
      category: item.category || 'ia',
      categoryLabel: item.category_label || '',
      sourceName: item.source_name || '',
      sourceUrl: item.source_url || '',
      savedAt: Date.now(),
      flashcards: cards.map((fc) => ({
        id: fc.id,
        tag: fc.tag || 'Clave',
        front: fc.front,
        back: fc.back
      }))
    };
    notify();
    return true;
  }

  function getDueCards(now = Date.now()) {
    return Object.values(data.cards)
      .filter((c) => c && (c.status === 'review' || (c.status !== 'mastered' && c.dueAt <= now)))
      .sort((a, b) => (a.status === 'review' ? -1 : 1) - (b.status === 'review' ? -1 : 1) || a.dueAt - b.dueAt);
  }

  function getUpcomingCards(now = Date.now()) {
    return Object.values(data.cards)
      .filter((c) => c && c.status !== 'review' && c.dueAt > now)
      .sort((a, b) => a.dueAt - b.dueAt);
  }

  function getSavedDecks() {
    return Object.values(data.savedDecks).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }

  function getStats() {
    const now = Date.now();
    const due = getDueCards(now);
    const upcoming = getUpcomingCards(now);
    const savedDecks = getSavedDecks();
    return {
      dueCount: due.length,
      upcomingCount: upcoming.length,
      savedDecksCount: savedDecks.length,
      totalTracked: Object.keys(data.cards).length
    };
  }

  function formatNextIntervalLabel(intervalDays) {
    if (intervalDays <= 0) return 'Hoy';
    if (intervalDays === 1) return 'Mañana';
    if (intervalDays === 3) return 'En 3 días';
    return 'Dominada';
  }

  return {
    getCardState,
    markReview,
    markKnown,
    isDeckSaved,
    toggleSaveDeck,
    getDueCards,
    getUpcomingCards,
    getSavedDecks,
    getStats,
    formatNextIntervalLabel
  };
}
