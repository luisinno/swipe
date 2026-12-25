# Punto de guardado de Swipe — «versión 1.0 final» (`app-fin-1.0-final`)

Este archivo documenta el estado estable **«versión 1.0 final»** de **Swipe v9.0** ya desplegado y verificado en producción. Si algo se rompe en fases siguientes, sigue los pasos de la sección 5 para volver exactamente a este estado.

> **Aviso crítico antes de restaurar:** volver atrás es **siempre solo código primero**. Restaura la base de datos D1 **únicamente si los datos se rompieron**, porque restaurar D1 borra las cuentas de usuario, sesiones, recomendaciones y mensajes de chat creados después de esta copia.

---

## 1. Identificación del punto de guardado

- **Nombre:** `versión 1.0 final`
- **Etiqueta Git (tag):** `app-fin-1.0-final`
- **Commit exacto de la app:** `76e8c6bec37b02823b90f5e9b9db8411ebb96911` (`76e8c6b`)
- **Versión de la app:** `v9.0`
- **Versión de caché / Service Worker:** `swipe-shell-v33`, `swipe-data-v33`, `swipe-audio-v33` (assets `?v=9.4`)
- **Web pública:** https://swipe.lu-cor-ira.workers.dev
- **Repositorio GitHub:** https://github.com/luisinno/swipe (rama `main`)
- **Base de datos Cloudflare D1:** `swipe-db`
  - Binding: `DB`
  - `database_id`: `c73e660c-704e-466e-ba6c-ecd50d3407f3`
- **Fecha de captura:** `26/12/2026, 00:27 CET` (`2026-12-25T23:27:53Z`)
- **Coste mensual:** `0 €/mes` (sin tarjeta)

---

## 2. Estado exacto de D1 en este punto

- **Total de piezas:** `105` (última fecha editorial: `2026-12-25`)
- **Formato Tekia continuo (`tekia-short`):** `105 / 105` verificadas por JSON (nota: el contador rápido SQL `tekia_ready` en `/api/status` muestra `98` por falsos positivos de la subcadena `"contexto"` en texto descriptivo)
- **Modo Vídeo (gráficas animadas 2D):** `105 / 105`
- **Modo Texto + Flashcards:** `105 / 105`
- **Ambos modos completos:** `105 / 105`
- **Fotos reales verificadas de Wikipedia/Wikimedia (`photo_v: 3` vía `/api/real-photo`):** `55 / 105`
- **Audios completos Gemini cacheados:** `25` (`full_audio_workers_ai: 0`, `0` peticiones `audio/mpeg`)
- **Audios pendientes en cola prioritaria Gemini:** `64` en cola prioritaria (reinicio diario gratuito `~08:59–09:00 CET`)
- **Saludos de voz Gemini precargados en Ajustes:** `18 / 18` (`6` voces × `3` saludos)
- **Ejecuciones del robot registradas:** `10` (`pipeline_runs` en la respuesta de estado)

---

## 3. Funciones activas en este punto

- **Solo voz Gemini natural (`0 €/mes`):** eliminados por completo Workers AI/Aura-2, ElevenLabs y `window.speechSynthesis` en artículos y en los 18 saludos de Ajustes. Sin respaldo robótico ni mezclas de voz; aviso fino superior si se agota la cuota diaria.
- **Imágenes y logos reales verificados (`photo_v: 3`):** proxy seguro `GET /api/real-photo` con lista blanca de hosts (Wikimedia, NASA, Britannica, ScienceDaily, Hugging Face, GitHub, Google; `403` para cualquier otro dominio). **55 piezas** con foto real y crédito (`Foto: …`); las demás usan gráficas/logos sin cuadros grises vacíos. Las piezas nuevas del robot nacen ya buscando foto real RSS/Wikipedia.
- **Modo claro y modo oscuro completos:** tema claro (`#faf8f5`) y oscuro (`#111011`) en vídeos Tekia, subtítulos, «Más simple», modo Texto/flashcards y Chat, además del aviso «En pausa» reposicionado (`top + 74px`) sin solapar el aviso superior.
- **Instalación PWA guiada por sistema:** sección **«Instalar Swipe»** en Ajustes que detecta iPhone/iPad, Mac, Windows y Android, muestra solo sus pasos y avisa si ya está instalada (`manifest.webmanifest` completo).
- **Recomendaciones en Ajustes:** botón **«Enviar una recomendación»** al final de Ajustes, guardado en D1 con fecha y visible en bandeja privada de dueño (hook opcional `RECOMMENDATION_WEBHOOK_URL` preparado para futuro reenvío por correo).
- **Ecosistema completo:** doble modo Vídeo/Texto + flashcards + Repaso, feed aleatorio ponderado, 6 voces fijas o en rotación, Chat estilo Instagram + Asistente Swipe IA, cuentas con código de recuperación (`hash` en D1) y robot automático `07:25` y `18:25` hora de España (`0 €/mes` sin tarjeta).

---

## 4. Copia de seguridad de la base de datos D1 (`swipe-db`)

Archivos guardados dentro del repositorio (la carpeta `d1/` está en `.assetsignore`, por lo que **no** se sirve públicamente en la web):

- `d1/backups/swipe-db-app-fin-1.0-final.sql` — Script SQL validado en SQLite (`105` piezas, `105/105` doble modo y Tekia, `55` fotos reales, `10` ejecuciones, sin `BEGIN`/`COMMIT`, compatible con `wrangler d1 execute`, **`1.270.594` bytes**).
- `d1/backups/swipe-db-app-fin-1.0-final.json` — Copia legible en JSON con metadatos, instantánea de `/api/status`, ejecuciones recientes y las `105` piezas (**`1.395.220` bytes**).

### Validación de integridad, privacidad y seguridad
- **Comprobado en SQLite en memoria:** `tables=['articles', 'pipeline_runs', 'sqlite_sequence']`, `articles=105`, `dual_mode=105`, `tekia_short=105`, `real_photos=55`, `pipeline_runs=10`.
- **Piezas clave comprobadas (10/10 presentes):** Asteroide Bennu, Piedra de Rosetta, Tardígrados, Haumea, Manuscrito Voynich, NGC 2264, Qubot (`github-disena-un-agente-de-datos-que-aprende-ent-a4b0cfc6`), Microduck, Google Antigravity CLI 1.6.4 y EE. UU. y China.
- **Escaneo de secretos y tablas privadas:** `0` coincidencias en ambos archivos (`AIza`, `sk-`, `ghp_`, `xkeysib-`, `Bearer`, `password_hash`, `recovery_code`, `chat_users`, `chat_messages`, `chat_sessions`, `recommendations` y blobs binarios excluidos).

---

## 5. Pasos exactos para volver a «versión 1.0 final» si algo se rompe

### Paso 1 — Volver **solo el código** a `app-fin-1.0-final` (recomendado)
```bash
git fetch --tags
git checkout main
git checkout app-fin-1.0-final -- .
git commit -m "revert: volver al punto de guardado app-fin-1.0-final (v9.0)"
git push origin main
```
Cloudflare Workers redespliega automáticamente en **1–2 minutos** sin tocar tus cuentas, sesiones, recomendaciones ni mensajes en D1.

### Paso 2 — Restaurar la base de datos D1 (**SOLO si los datos se rompieron**)
> **¡ATENCIÓN!** No ejecutes este paso por un fallo de diseño o de código: restaurar D1 **borra las cuentas de usuario, sesiones, recomendaciones y mensajes de chat posteriores** a la hora de la copia (`2026-12-25T23:27:53Z`).

- **Opción A — BD completa con D1 Time Travel (incluye chat, cuentas, recomendaciones y audios):**
  - Cloudflare Dashboard → *Storage & Databases* → *D1 SQL Database* → `swipe-db` → *Time Travel* → restaurar a `2026-12-25T23:27:53Z`.
  - O por CLI:
    ```bash
    npx wrangler d1 time-travel restore swipe-db --timestamp=2026-12-25T23:27:53Z
    ```
- **Opción B — Restaurar solo las 105 piezas editoriales desde el SQL de este repo (no toca chat, cuentas ni recomendaciones):**
  ```bash
  npx wrangler d1 execute swipe-db --remote --file=d1/backups/swipe-db-app-fin-1.0-final.sql
  ```

### Paso 3 — Refrescar Swipe en el iPhone
Cierra Swipe del selector de apps y ábrela de nuevo para que el Service Worker cargue `swipe-shell-v33`.

---

## 6. Puntos de guardado anteriores (histórico)

- **`app-fin-1.0`** — Commit `0f8c07a9a0a6573eb9cdb80c6773a86b5e9d6cf6` (`v8.8`, `swipe-shell-v31`, `105` piezas). Copia: `d1/backups/swipe-db-app-fin-1.0.{sql,json}`. Time Travel: `2026-12-25T18:59:36Z`.
- **`swipe-bueno-2026-12-25`** — Commit `f8fb4002964901a7cb0824cfb741a598a3a80573` (`v8.3.4`, `swipe-shell-v22`, `102` piezas). Copia: `d1/backups/swipe-db-2026-12-25.{sql,json}`. Time Travel: `2026-12-25T12:05:18Z`.
- **`swipe-bueno-2026-12-23`** — Commit `b56a2eee33e22762ea4cdb262fb4651ad63a15b0` (`v7.9`, `swipe-shell-v18`, `91` piezas). Copia: `d1/backups/swipe-db-2026-12-23.{sql,json}`. Time Travel: `2026-12-23T21:20:00Z`.
