# Punto de guardado de Swipe — «app fin 1.0» (`app-fin-1.0`)

Este archivo documenta el estado estable **«app fin 1.0»** de **Swipe v8.8** ya desplegado y verificado en producción. Si algo se rompe en cambios posteriores, sigue los pasos de la sección 5 para volver exactamente a este estado.

> **Aviso crítico antes de restaurar:** volver atrás es **siempre solo código primero**. Restaura la base de datos D1 **únicamente si los datos se rompieron**, porque restaurar D1 borra las cuentas de usuario, sesiones y mensajes de chat creados después de esta copia.

---

## 1. Identificación del punto de guardado

- **Nombre:** `app fin 1.0`
- **Etiqueta Git (tag):** `app-fin-1.0`
- **Commit exacto de la app:** `0f8c07a9a0a6573eb9cdb80c6773a86b5e9d6cf6` (`0f8c07a`)
- **Versión de la app:** `v8.8`
- **Versión de caché / Service Worker:** `swipe-shell-v31`, `swipe-data-v31`, `swipe-audio-v31` (assets `?v=9.2`)
- **Web pública:** https://swipe.lu-cor-ira.workers.dev
- **Repositorio GitHub:** https://github.com/luisinno/swipe (rama `main`)
- **Base de datos Cloudflare D1:** `swipe-db`
  - Binding: `DB`
  - `database_id`: `c73e660c-704e-466e-ba6c-ecd50d3407f3`
- **Fecha de captura:** `25/12/2026, 19:59 CET` (`2026-12-25T18:59:36Z`)
- **Coste mensual:** `0 €/mes` (sin tarjeta)

---

## 2. Estado exacto de D1 en este punto

- **Total de piezas:** `105`
- **Formato Tekia continuo (`tekia-short`):** `105 / 105` (`0` no-Tekia, `0` `pregunta-respuesta`, `0` `flujo`, `0` etiquetas `LA CLAVE / RESPUESTA / CONTEXTO / NOVEDAD`)
- **Modo Vídeo (gráficas animadas 2D):** `105 / 105`
- **Modo Texto + Flashcards:** `105 / 105`
- **Ambos modos completos:** `105 / 105`
- **Audios completos Gemini cacheados:** `23` (`full_audio_workers_ai: 0`, `mixed_audio_articles: 0`)
- **Audios pendientes en cola Gemini:** `82` (`priority_queue_count: 49`, Prioridad #0 en Qubot, Tardígrados, Piedra Rosetta 1 y 2, Microduck)
- **Saludos de voz precargados en Ajustes:** `18 / 18` (`6` voces × `3` saludos)
- **Ejecuciones del robot registradas:** `10` (`pipeline_runs` en la respuesta de estado)

---

## 3. Funciones activas en este punto

- **Formato Tekia en todo el feed (`105/105`) y en el robot diario (`rev=13`):** escena continua estable, arranque fluido desde el segundo 0, gráficas reales dibujadas cuando la voz lo dice (contadores, barras, antes/después sin cuadros grises vacíos, líneas de tiempo, mapas, redes con flechas sincronizadas al nodo destino), logos oficiales de `/assets/logos/` e imágenes reales `/api/image/:id` solo cuando están listas.
- **Sin superposiciones ni cortes:** márgenes limpios en `390×844` (`svgBottomGap` entre `38,95` y `75,48 px`), aviso fino superior de cuota en una sola línea, vuelta limpia desde «Más simple», sin puntos suspensivos en subtítulos ni diagramas.
- **Solo voz Gemini natural:** sin respaldo robótico de Workers AI, cola prioritaria por lo que el usuario abre primero (`audio_priority_at`) y aviso exacto de reinicio de cuota (`0` restantes hoy, reinicio automático `~08:59–09:00 CET`).
- **Ecosistema completo:** doble modo Vídeo/Texto + flashcards + Repaso, feed aleatorio ponderado, 6 voces fijas o en rotación con `18` saludos, Chat estilo Instagram + Asistente Swipe IA, cuentas con código de recuperación (`hash` en D1), robot automático `07:25` y `18:25` hora de España, `0 €/mes` sin tarjeta.

---

## 4. Copia de seguridad de la base de datos D1 (`swipe-db`)

Archivos guardados dentro del repositorio (la carpeta `d1/` está en `.assetsignore`, por lo que **no** se sirve públicamente en la web):

- `d1/backups/swipe-db-app-fin-1.0.sql` — Script SQL validado en SQLite (`105` piezas, `105/105` doble modo y Tekia, `10` ejecuciones, sin `BEGIN`/`COMMIT`, compatible con `wrangler d1 execute`, **`1.263.302` bytes**).
- `d1/backups/swipe-db-app-fin-1.0.json` — Copia legible en JSON con metadatos, instantánea de `/api/status`, ejecuciones recientes y las `105` piezas (**`1.903.012` bytes**).

### Validación de integridad, privacidad y seguridad
- **Comprobado en SQLite en memoria:** `tables=['articles', 'pipeline_runs', 'sqlite_sequence']`, `articles=105`, `dual_mode=105`, `tekia_short=105`, `pipeline_runs=10`.
- **Piezas clave comprobadas:** EE. UU. y China, Model Specializer, Asteroide Bennu, Qubot, Tardígrados, Piedra Rosetta (1 y 2), Microduck y Google Antigravity CLI 1.6.4 (`missing_key_ids=[]`).
- **Escaneo de secretos y tablas privadas:** `0` coincidencias (`AIza`, `sk-`, `ghp_`, `xkeysib-`, `Bearer`, tablas privadas de chat/cuentas, hashes de contraseñas/tokens/códigos y blobs binarios excluidos).

---

## 5. Pasos exactos para volver a «app fin 1.0» si algo se rompe

### Paso 1 — Volver **solo el código** a `app-fin-1.0` (recomendado)
```bash
git fetch --tags
git checkout main
git checkout app-fin-1.0 -- .
git commit -m "revert: volver al punto de guardado app-fin-1.0 (v8.8)"
git push origin main
```
Cloudflare Workers redespliega automáticamente en **1–2 minutos** sin tocar tus cuentas, sesiones ni mensajes en D1.

### Paso 2 — Restaurar la base de datos D1 (**SOLO si los datos se rompieron**)
> **¡ATENCIÓN!** No ejecutes este paso por un fallo de diseño o de código: restaurar D1 **borra las cuentas de usuario, sesiones y mensajes de chat posteriores** a la hora de la copia (`2026-12-25T18:59:36Z`).

- **Opción A — BD completa con D1 Time Travel (incluye chat, cuentas y binarios):**
  - Cloudflare Dashboard → *Storage & Databases* → *D1 SQL Database* → `swipe-db` → *Time Travel* → restaurar a `2026-12-25T18:59:36Z`.
  - O por CLI:
    ```bash
    npx wrangler d1 time-travel restore swipe-db --timestamp=2026-12-25T18:59:36Z
    ```
- **Opción B — Restaurar solo las 105 piezas editoriales desde el SQL de este repo (no toca chat/cuentas):**
  ```bash
  npx wrangler d1 execute swipe-db --remote --file=d1/backups/swipe-db-app-fin-1.0.sql
  ```

### Paso 3 — Refrescar Swipe en el iPhone
Cierra Swipe del selector de apps y ábrela de nuevo para que el Service Worker cargue `swipe-shell-v31`.

---

## 6. Puntos de guardado anteriores (histórico)

- **`swipe-bueno-2026-12-25`** — Commit `f8fb4002964901a7cb0824cfb741a598a3a80573` (`v8.3.4`, `swipe-shell-v22`, `102` piezas). Copia: `d1/backups/swipe-db-2026-12-25.{sql,json}`. Time Travel: `2026-12-25T12:05:18Z`.
- **`swipe-bueno-2026-12-23`** — Commit `b56a2eee33e22762ea4cdb262fb4651ad63a15b0` (`v7.9`, `swipe-shell-v18`, `91` piezas). Copia: `d1/backups/swipe-db-2026-12-23.{sql,json}`. Time Travel: `2026-12-23T21:20:00Z`.
