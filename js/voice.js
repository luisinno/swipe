/* ==========================================================================
   Swipe — Free Spanish Voiceover Engine (window.speechSynthesis)
   Optimized for iPhone Safari, Chrome, Edge, Opera and Firefox
   ========================================================================== */

const VOICE_PREF_KEY = 'swipe_voice_enabled_v1';

export class VoiceEngine {
  constructor() {
    this._supported =
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance === 'function';

    this._enabled = false;
    this._unlocked = false;
    this._voice = null;
    this._utteranceSeq = 0;
    this._currentUtterance = null;
    this._listeners = new Set();

    // Restore preference (on Safari/iOS still requires 1 tap to unlock)
    try {
      this._wantsEnabled = localStorage.getItem(VOICE_PREF_KEY) === 'true';
    } catch {
      this._wantsEnabled = false;
    }

    if (this._supported) {
      this._pickSpanishVoice();
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', () => {
          this._pickSpanishVoice();
        });
      } else {
        window.speechSynthesis.onvoiceschanged = () => {
          this._pickSpanishVoice();
        };
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this.stop();
        }
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.stop());
      window.addEventListener('beforeunload', () => this.stop());
    }
  }

  isSupported() {
    return this._supported;
  }

  isEnabled() {
    return this._supported && this._enabled;
  }

  isUnlocked() {
    return this._unlocked;
  }

  wantsEnabled() {
    return this._wantsEnabled;
  }

  getVoiceName() {
    return this._voice?.name || 'Español (es-ES)';
  }

  onChange(callback) {
    this._listeners.add(callback);
    return () => this._listeners.delete(callback);
  }

  _notify() {
    const state = {
      supported: this._supported,
      enabled: this.isEnabled(),
      unlocked: this._unlocked,
      voiceName: this.getVoiceName()
    };
    this._listeners.forEach((cb) => {
      try {
        cb(state);
      } catch {
        // Isolate listener failures
      }
    });
  }

  _pickSpanishVoice() {
    if (!this._supported) return null;
    let voices = [];
    try {
      voices = window.speechSynthesis.getVoices() || [];
    } catch {
      return null;
    }
    if (!voices.length) return null;

    const esVoices = voices.filter((v) =>
      String(v.lang || '').toLowerCase().startsWith('es')
    );
    if (!esVoices.length) return null;

    const scoreVoice = (voice) => {
      const lang = String(voice.lang || '').toLowerCase();
      const name = String(voice.name || '').toLowerCase();
      let score = 0;

      if (lang === 'es-es' || lang === 'es_es') score += 60;
      else if (lang.startsWith('es')) score += 30;

      if (name.includes('enhanced') || name.includes('premium') || name.includes('natural')) {
        score += 35;
      }
      if (
        name.includes('mónica') ||
        name.includes('monica') ||
        name.includes('jorge') ||
        name.includes('marisol') ||
        name.includes('elena') ||
        name.includes('elvira') ||
        name.includes('alvaro') ||
        name.includes('álvaro') ||
        name.includes('helena') ||
        name.includes('google español')
      ) {
        score += 25;
      }
      if (voice.localService) score += 10;
      return score;
    };

    esVoices.sort((a, b) => scoreVoice(b) - scoreVoice(a));
    this._voice = esVoices[0];
    return this._voice;
  }

  /**
   * Unlocks Safari/iOS Web Speech inside a user gesture and turns voice on.
   */
  unlockAndEnable() {
    if (!this._supported) return false;
    this._unlocked = true;
    this._enabled = true;
    this._wantsEnabled = true;

    try {
      localStorage.setItem(VOICE_PREF_KEY, 'true');
    } catch {
      // Ignore storage errors
    }

    this._pickSpanishVoice();

    // Swipe v9.0: Browser speechSynthesis is permanently disabled (100% Gemini-only voice).
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Safe ignore
    }

    this._notify();
    return true;
  }

  disable() {
    this._enabled = false;
    this._wantsEnabled = false;
    try {
      localStorage.setItem(VOICE_PREF_KEY, 'false');
    } catch {
      // Ignore
    }
    this.stop();
    this._notify();
  }

  toggle() {
    if (!this._supported) return false;
    if (this._enabled) {
      this.disable();
      return false;
    }
    this.unlockAndEnable();
    return true;
  }

  stop() {
    this._utteranceSeq += 1;
    this._currentUtterance = null;
    if (!this._supported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore browser quirks
    }
  }

  speak(_text, { onError } = {}) {
    // Swipe v9.0: Never speak with robotic browser speechSynthesis; Gemini WAV only.
    this.stop();
    if (typeof onError === 'function') onError();
    return false;
  }
}
