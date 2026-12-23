# Punto de guardado de Swipe — `swipe-bueno-2026-12-23`

Este archivo documenta el estado estable de **Swipe v7.9** antes de probar nuevas mejoras. Si algo se rompe en cambios posteriores, sigue los pasos de la sección 5 para volver exactamente a este estado.

---

## 1. Identificación del punto de guardado

- **Etiqueta Git (tag):** `swipe-bueno-2026-12-23`
- **Commit exacto de la app:** `b56a2eee33e22762ea4cdb262fb4651ad63a15b0` (`b56a2ee`)
- **Versión de la app:** `v7.9` (Service Worker `swipe-shell-v18`, assets `?v=7.9`)
- **Web pública:** https://swipe.lu-cor-ira.workers.dev
- **Repositorio GitHub:** https://github.com/luisinno/swipe (rama `main`)
- **Base de datos Cloudflare D1:** `swipe-db`
  - Binding: `DB`
  - `database_id`: `c73e660c-704e-466e-ba6c-ecd50d3407f3`
- **Fecha de captura:** `23/12/2026` (~`22:20 CET` / `2026-12-23T21:20:00Z`)
- **Coste mensual:** `0 €/mes` (sin tarjeta)

---

## 2. Estado exacto de D1 en este punto

- **Total de piezas:** `91` (`latest_article_date: 2026-12-23`)
- **Modo Vídeo (gráficas animadas 2D):** `91 / 91` (`video_diagrams_ready: 91`)
- **Modo Texto + Flashcards:** `91 / 91` (`text_flashcards_ready: 91`)
- **Ambos modos completos:** `91 / 91` (`both_modes_ready: 91`, `pending_conversion: 0`)
- **Imágenes IA en D1:** `85` listas, `6` pendientes
- **Piezas muestra verificadas (`revision: 7`):**
  1. `ia-gemini-helium-antigravity`
  2. `hubble-ayuda-a-descifrar-el-interior-de-haumea-fe800b1f`
  3. `dunesday-avengers-doomsday-dune-3-taquilla`
  4. `ia-en-juegos-de-guerra-modelos-de-lenguaje-como--079ee172`

---

## 3. Funciones activas en este punto

- **Doble modo instantáneo:** Modo Vídeo (gráficas animadas 2D, motor 3D desactivado) y Modo Texto con flashcards + sección **Repaso** (repetición espaciada local).
- **6 voces naturales Gemini TTS en español:** `Kore`, `Puck`, `Aoede`, `Charon`, `Sulafat`, `Fenrir`, en rotación fija por pieza y caché D1. Solo suena tras el primer toque y se pausa al instante al bloquear o cambiar de app.
- **Feed limpio en iPhone (`390×844`):** `0 px` de hueco bajo la barra inferior en Inicio y Chat, aislamiento de tarjetas sin solapes al deslizar, precarga de 2 piezas siguientes y auto-actualización de Service Worker (`SKIP_WAITING`).
- **16 temas y algoritmo propio:** onboarding de campos y modo, pesos 0–100, paginación por cursor de 10 en 10.
- **Chat estilo Instagram + Asistente Swipe (IA):** cuentas, 1-a-1, grupos, compartir piezas, bloqueo/reporte, y asistente fijado con streaming SSE (`gemini-3.5-flash-lite`, `20/día` con cuenta, `5/día` sin cuenta, reinicio `01:00` hora de España).
- **Robot diario en Cloudflare:** crons automáticos a las `07:25` y `18:25` hora de España (plan: hasta 10 generales + 5 solo IA sin relleno).
- **Diseño:** estilo Instagram limpio sin azules, logo coral/naranja, modo claro principal y modo oscuro opcional.

---

## 4. Copia de seguridad de la base de datos D1 (`swipe-db`)

Archivos guardados dentro del repositorio (la carpeta `d1/` está en `.assetsignore`, por lo que **no** se sirve públicamente como archivo de la web):

- `d1/backups/swipe-db-2026-12-23.sql` — Script SQL restaurable en Cloudflare D1 (sin `BEGIN`/`COMMIT`, compatible con `wrangler d1 execute`).
- `d1/backups/swipe-db-2026-12-23.json` — Copia legible completa en JSON con metadatos, `status` y las 91 piezas.

### Qué incluye esta copia
- El **100 % de las 91 piezas** (`articles`: textos, fuentes, `explainer_data`, `study_data`, `voice_name`, metadatos).
- El historial reciente de ejecuciones del robot (`pipeline_runs`).

### Qué NO incluye (por seguridad y privacidad en repo público)
- Tablas privadas de usuarios, sesiones y mensajes de chat (`chat_users`, `chat_sessions`, `chat_messages`, `ai_assistant_messages`, etc.).
- Blobs binarios regenerables (`story_audio`, `article_images`).
- Ninguna clave ni secreto (`GEMINI_API_KEY` sigue guardada solo como secreto en Cloudflare/GitHub).

### Cómo tener además copia/restauración COMPLETA (incluyendo chat, cuentas y binarios)
1. **D1 Time Travel (sin instalar nada):** en Cloudflare Dashboard → *Storage & Databases* → *D1 SQL Database* → `swipe-db` → *Time Travel*, puedes restaurar el estado exacto al instante **`2026-12-23T21:20:00Z`**.
2. **Exportación local completa (fuera de Git):**
   ```bash
   npx wrangler d1 export swipe-db --remote --output=swipe-db-full-2026-12-23.sql
   ```
   *(Guárdalo fuera del repositorio público porque contiene datos privados de cuentas/chat.)*

---

## 5. Pasos exactos para volver a este punto si algo se rompe

### Paso 1 — Volver el código a `swipe-bueno-2026-12-23` (sin borrar historial)
```bash
git fetch --tags
git checkout main
git checkout swipe-bueno-2026-12-23 -- .
git commit -m "revert: volver al punto de guardado swipe-bueno-2026-12-23 (v7.9)"
git push origin main
```
Al subir a `main`, Cloudflare Workers redespliega automáticamente la app en **1–2 minutos**.

### Paso 2 — Restaurar la base de datos D1 (solo si también se dañaron los datos)
- **Opción A — BD completa (incluye chat, cuentas y audios/imágenes):**
  - Desde Cloudflare Dashboard → `swipe-db` → *Time Travel* → restaurar a `2026-12-23T21:20:00Z`.
  - O desde terminal:
    ```bash
    npx wrangler d1 time-travel restore swipe-db --timestamp=2026-12-23T21:20:00Z
    ```
- **Opción B — Restaurar las 91 piezas desde el SQL de este repo:**
  ```bash
  npx wrangler d1 execute swipe-db --remote --file=d1/backups/swipe-db-2026-12-23.sql
  ```
  *(También puedes copiar/importar el archivo en Cloudflare Dashboard → `swipe-db` → `Console`.)*

### Paso 3 — Refrescar Swipe en el iPhone
Cierra Swipe del selector de apps y ábrela de nuevo una vez para que el Service Worker cargue la versión restaurada.
