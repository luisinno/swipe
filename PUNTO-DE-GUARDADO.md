# Punto de guardado de Swipe — `swipe1.0lanzamiento`

Este archivo documenta el estado estable **`swipe1.0lanzamiento`** de **Swipe v10.1** ya desplegado y verificado en producción. Si algo se rompe en cambios posteriores, sigue los pasos de la sección 5 para volver exactamente a este estado.

> **Aviso crítico antes de restaurar:** para volver a este punto se **redespliega el código primero**. Restaura la base de datos D1 **únicamente si los datos se rompieron**, porque restaurar D1 borra las cuentas de usuario, sesiones, comentarios, reportes, recomendaciones y mensajes de chat creados después de esta copia.

---

## 1. Identificación del punto de guardado

- **Nombre:** `swipe1.0lanzamiento`
- **Etiqueta Git (tag):** `swipe1.0lanzamiento`
- **Commit exacto de la app:** `0db8660ab5ca973da7911f1972c8218c523826b7` (`0db8660`)
- **Versión de la app:** `v10.1`
- **Versión de caché / Service Worker:** `swipe-shell-v35`, `swipe-data-v35`, `swipe-audio-v35` (assets `?v=10.1`)
- **Web pública:** https://swipe.lu-cor-ira.workers.dev
- **Repositorio GitHub:** https://github.com/luisinno/swipe (rama `main`)
- **Base de datos Cloudflare D1:** `swipe-db`
  - Binding: `DB`
  - `database_id`: `c73e660c-704e-466e-ba6c-ecd50d3407f3`
- **Fecha de captura:** `26/12/2026, 17:30 CET` (`2026-12-26T16:30:42Z`)
- **Coste mensual:** `0 €/mes` (sin tarjeta)

---

## 2. Estado exacto de D1 en este punto

- **Total de piezas:** `108` (última fecha editorial: `2026-12-25`, incluyendo 3 piezas nuevas generadas automáticamente por el robot desde `app-fin-1.0-final`)
- **Formato Tekia continuo (`tekia-short`):** `108 / 108` verificadas por JSON (nota: el contador rápido SQL `tekia_ready` en `/api/status` muestra `101` por falsos positivos de la subcadena `"contexto"` en texto descriptivo)
- **Modo Vídeo (gráficas animadas 2D):** `108 / 108`
- **Modo Texto + Flashcards:** `108 / 108`
- **Ambos modos completos:** `108 / 108`
- **Fotos reales verificadas de Wikipedia/Wikimedia (`photo_v: 3` vía `/api/real-photo`):** `56 / 108`
- **Audios completos Gemini cacheados:** `63` (`full_audio_workers_ai: 0`, `0` peticiones `audio/mpeg`)
- **Audios pendientes en cola prioritaria Gemini:** `44` en cola prioritaria (reinicio diario gratuito `~08:59–09:00 CET`)
- **Saludos de voz Gemini precargados en Ajustes:** `18 / 18` (`6` voces × `3` saludos)
- **Ejecuciones del robot registradas:** `10` (`pipeline_runs` en la respuesta de estado)

---

## 3. Qué incluye `swipe1.0lanzamiento`

- **«Elegir feed» con porcentajes al 100 % (`v10.1`):** 16 deslizadores fijos en Ajustes (y sincronizados en Mi algoritmo) que siempre suman exactamente **100 %**, botones rápidos `100 %` / `0 %`, guardado inmediato y recarga sin refrescar. Los campos al `0 %` quedan estrictamente excluidos; los elegidos salen mezclados al azar en proporción a su porcentaje.
- **Scroll infinito por vueltas reales:** al acabar una vuelta del feed elegido se genera automáticamente otra vuelta aleatoria con los mismos campos, sin pantalla de fin.
- **Comentarios estilo Instagram (`v10.0`):** botón **Comentar** con contador, orden por Recientes/Destacados, avatares/iniciales, me gusta, respuestas en hilo, borrar lo propio, reportar y bloquear. Lectura libre sin cuenta e invitación discreta para comentar.
- **IA en comentarios y por pieza:** menciones **`@ia`** en el hilo y pestaña privada **«Preguntar a la IA ✦»** que conoce la noticia, la fuente verificada y los comentarios recientes (`Más simple`, `Resumir comentarios`, `Preguntas de estudio`, `🔊 En audio`).
- **Multimedia completa en comentarios y en el chat (usuarios e IA):** imágenes comprimidas (`<= 450 KB`), vídeos cortos (`<= 750 KB / 10 s`), audios de voz grabados en el momento (`<= 500 KB / 30 s`), 8 GIFs animados propios (`assets/gifs/`), 8 stickers SVG (`assets/stickers/`), emojis y enlaces `https://` con vista previa segura + visor a pantalla completa (lightbox).
- **Seguridad y moderación:** filtro de enlaces peligrosos/ejecutables (`.exe`, `.svg`, `javascript:`, `localhost`), aviso de privacidad en vivo (correo, teléfono, contraseña/clave) y bandeja privada de **Reportes de comentarios (solo dueño)** en Ajustes.
- **Solo voz Gemini natural (`v9.0`):** sin respaldo robótico de Workers AI, ElevenLabs ni `speechSynthesis` (`63` piezas con voz Gemini cacheada + `18/18` saludos en Ajustes).
- **Fotos y logos reales verificados (`photo_v: 3`):** proxy seguro `GET /api/real-photo` con lista blanca de hosts (`56 / 108` piezas con foto real y crédito `Foto: …`).
- **Base estable completa:** modo claro (`#faf8f5`) y modo oscuro (`#111011`) en toda la app (incluidos vídeos Tekia, comentarios y chat), sección **«Instalar Swipe»** por sistema operativo (iOS/iPadOS/macOS/Windows/Android), botón de **Recomendaciones** en Ajustes (D1 + bandeja privada de dueño; hook opcional `RECOMMENDATION_WEBHOOK_URL` para futuro correo), Chat directo/grupos + Asistente Swipe IA, cuentas con código de recuperación (`hash` en D1), doble modo Vídeo/Texto + flashcards + Repaso y robot automático `07:25` y `18:25` hora de España (`0 €/mes` sin tarjeta).

---

## 4. Copia de seguridad de la base de datos D1 (`swipe-db`)

Archivos guardados dentro del repositorio (la carpeta `d1/` está en `.assetsignore`, por lo que **no** se sirve públicamente en la web):

- `d1/backups/swipe-db-swipe1.0lanzamiento.sql` — Script SQL validado en SQLite (`108` piezas, `108/108` doble modo y Tekia, `56` fotos reales, `10` ejecuciones, sin `BEGIN`/`COMMIT`, compatible con `wrangler d1 execute`, **`1.310.336` bytes**).
- `d1/backups/swipe-db-swipe1.0lanzamiento.json` — Copia legible en JSON con metadatos, instantánea de `/api/status`, ejecuciones recientes y las `108` piezas (**`1.438.842` bytes**).

### Validación de integridad, privacidad y seguridad
- **Comprobado en SQLite en memoria:** `tables=['articles', 'pipeline_runs', 'sqlite_sequence']`, `articles=108`, `dual_mode=108`, `tekia_short=108`, `real_photos=56`, `pipeline_runs=10`.
- **Piezas clave comprobadas (10/10 presentes):** Asteroide Bennu, Piedra de Rosetta, Tardígrados, Haumea, Manuscrito Voynich, NGC 2264, Qubot, Microduck, Google Antigravity CLI 1.6.4 y EE. UU. y China (`missing_key_ids=[]`).
- **Escaneo de secretos y tablas privadas:** `0` coincidencias en ambos archivos (`AIza`, `sk-`, `ghp_`, `xkeysib-`, `Bearer`, `password_hash`, `recovery_code`, `chat_users`, `chat_messages`, `chat_sessions`, `article_comments`, `comment_reports`, `recommendations` y blobs binarios excluidos).

---

## 5. Pasos exactos para volver a `swipe1.0lanzamiento` si algo se rompe

### Paso 1 — Redesplegar **solo el código** primero (recomendado)
```bash
git fetch --tags
git checkout main
git checkout swipe1.0lanzamiento -- .
git commit -m "revert: volver al punto de guardado swipe1.0lanzamiento (v10.1)"
git push origin main
```
Cloudflare Workers redespliega automáticamente en **1–2 minutos** sin tocar tus cuentas, sesiones, comentarios, reportes, recomendaciones ni mensajes en D1.

### Paso 2 — Restaurar la base de datos D1 (**SOLO si se rompieron datos**)
> **¡ATENCIÓN!** No ejecutes este paso por un fallo de diseño o de código: restaurar D1 **borra las cuentas de usuario, sesiones, comentarios, reportes, recomendaciones y mensajes de chat posteriores** a la hora de la copia (`2026-12-26T16:30:42Z`).

- **Opción A — BD completa con D1 Time Travel (incluye chat, cuentas, comentarios, recomendaciones y audios):**
  - Cloudflare Dashboard → *Storage & Databases* → *D1 SQL Database* → `swipe-db` → *Time Travel* → restaurar a `2026-12-26T16:30:42Z`.
  - O por CLI:
    ```bash
    npx wrangler d1 time-travel restore swipe-db --timestamp=2026-12-26T16:30:42Z
    ```
- **Opción B — Restaurar solo las 108 piezas editoriales desde el SQL de este repo (no toca chat, cuentas, comentarios ni recomendaciones):**
  ```bash
  npx wrangler d1 execute swipe-db --remote --file=d1/backups/swipe-db-swipe1.0lanzamiento.sql
  ```

### Paso 3 — Refrescar Swipe en el iPhone
Cierra Swipe del selector de apps y ábrela de nuevo para que el Service Worker cargue `swipe-shell-v35`.

---

## 6. Puntos de guardado anteriores (histórico)

- **`app-fin-1.0-final`** — Commit `76e8c6bec37b02823b90f5e9b9db8411ebb96911` (`v9.0`, `swipe-shell-v33`, `105` piezas). Copia: `d1/backups/swipe-db-app-fin-1.0-final.{sql,json}`. Time Travel: `2026-12-25T23:27:53Z`.
- **`app-fin-1.0`** — Commit `0f8c07a9a0a6573eb9cdb80c6773a86b5e9d6cf6` (`v8.8`, `swipe-shell-v31`, `105` piezas). Copia: `d1/backups/swipe-db-app-fin-1.0.{sql,json}`. Time Travel: `2026-12-25T18:59:36Z`.
- **`swipe-bueno-2026-12-25`** — Commit `f8fb4002964901a7cb0824cfb741a598a3a80573` (`v8.3.4`, `swipe-shell-v22`, `102` piezas). Copia: `d1/backups/swipe-db-2026-12-25.{sql,json}`. Time Travel: `2026-12-25T12:05:18Z`.
- **`swipe-bueno-2026-12-23`** — Commit `b56a2eee33e22762ea4cdb262fb4651ad63a15b0` (`v7.9`, `swipe-shell-v18`, `91` piezas). Copia: `d1/backups/swipe-db-2026-12-23.{sql,json}`. Time Travel: `2026-12-23T21:20:00Z`.
