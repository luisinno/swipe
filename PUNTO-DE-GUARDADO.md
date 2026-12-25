# Punto de guardado de Swipe — `swipe-bueno-2026-12-25`

Este archivo documenta el estado estable actual de **Swipe v8.3.4** en producción. Si algo se rompe en cambios posteriores, sigue los pasos de la sección 5 para volver exactamente a este estado.

> **Aviso crítico antes de restaurar:** volver atrás es **siempre solo código primero**. Restaura la base de datos D1 **únicamente si los datos se rompieron**, porque restaurar D1 borra las cuentas de usuario, sesiones y mensajes de chat creados después de esta copia.

---

## 1. Identificación del punto de guardado

- **Etiqueta Git (tag):** `swipe-bueno-2026-12-25`
- **Commit exacto de la app:** `f8fb4002964901a7cb0824cfb741a598a3a80573` (`f8fb400`)
- **Versión de la app:** `v8.3.4`
- **Versión de caché / Service Worker:** `swipe-shell-v22`, `swipe-data-v22`, `swipe-audio-v22` (assets `?v=8.3`)
- **Web pública:** https://swipe.lu-cor-ira.workers.dev
- **Repositorio GitHub:** https://github.com/luisinno/swipe (rama `main`)
- **Base de datos Cloudflare D1:** `swipe-db`
  - Binding: `DB`
  - `database_id`: `c73e660c-704e-466e-ba6c-ecd50d3407f3`
- **Fecha de captura:** `25/12/2026` (`13:05 CET` / `2026-12-25T12:05:18Z`)
- **Coste mensual:** `0 €/mes` (sin tarjeta)

---

## 2. Estado exacto de D1 en este punto

- **Total de piezas:** `102` (`latest_article_date: 2026-12-24`)
- **Modo Vídeo (gráficas animadas 2D):** `102 / 102`
- **Modo Texto + Flashcards:** `102 / 102`
- **Ambos modos completos:** `102 / 102` (`both_modes_ready: 102`, `pending_conversion: 0`)
- **Audios completos cacheados:** `33` (`16` Gemini TTS + `17` respaldo voz única Workers AI; `69` sin audio tras regenerar textos recientes)
- **Audios mezclados (2 proveedores en la misma pieza):** `0`
- **Saludos de voz precargados en Ajustes:** `18 / 18` (`6` voces × `3` saludos)
- **Ejecuciones del robot registradas:** `10` (`pipeline_runs`)
- **Piezas recientes verificadas:** `23` piezas (21–24 dic) regeneradas en español llano y sin recortes ni guiones 3D antiguos, incluyendo **Google Antigravity CLI 1.6.4** (priorizando límites de subagentes a 5 niveles y seguridad/plugins) y **1.6.3** (`/diff` en sesiones remotas).

---

## 3. Funciones activas en este punto

- **Noticias de IA y presupuesto de `subrequests`:** `21` fuentes en carril IA (`70` totales, `9` feeds oficiales nuevos de changelogs/releases incluyendo `google-antigravity-cli` y `google-gemini-blog` fijados), lectura de `releases.atom` sin límite REST de GitHub, extracción por puntuación (prioriza límites, subagentes, permisos, hooks, cuotas, modelos y precios frente a ajustes menores de UI) y `subrequests=5/50` en ejecución del robot.
- **Explicaciones en español llano:** `gemini-3.5-flash-lite` primero, sin recortes a mitad de frase, sin siglas inventadas, sin confundir *Swipe* con el producto de la noticia y sin reutilizar guiones 3D antiguos (`story: null` al regenerar).
- **Feed aleatorio estilo TikTok:** orden aleatorio ponderado por «Mi algoritmo» y novedad (`seed`, `seen`, `last_first`) sin repetir la misma primera pieza al recargar.
- **Voz fija estricta y 6 saludos cacheados:** `Kore`, `Puck`, `Aoede`, `Charon`, `Sulafat`, `Fenrir` con `strict_voice=1` (nunca mezcla voces ni cambia en silencio si falta cuota) y `18/18` saludos precargados en Blob URL al abrir Ajustes.
- **Recuperación de contraseña con código (sin correo):** código único `SWP-XXXX-XXXX-XXXX` mostrado una vez al registrarse/iniciar sesión sin confirmar, guardado **solo como hash** en D1 (`recovery_code_hash`, `recovery_code_confirmed`), botón «Ya lo he guardado», quema y rotación al recuperar, revocación de sesiones anteriores y mensajes anti-enumeración. Formulario de correo oculto en la UI (código Brevo intacto).
- **Doble modo, Chat, Asistente IA y diseño:** Vídeo 2D / Texto + flashcards + Repaso, Chat estilo Instagram + Asistente Swipe fijado, robot automático `07:25` y `18:25` hora de España, `0 px` de hueco en `390×844` y coste `0 €/mes`.

---

## 4. Copia de seguridad de la base de datos D1 (`swipe-db`)

Archivos guardados dentro del repositorio (la carpeta `d1/` está en `.assetsignore`, por lo que **no** se sirve públicamente como archivo de la web):

- `d1/backups/swipe-db-2026-12-25.sql` — Script SQL validado en SQLite (`102` piezas, `10` ejecuciones, sin `BEGIN`/`COMMIT`, compatible con `wrangler d1 execute`, `1.098.057` bytes).
- `d1/backups/swipe-db-2026-12-25.json` — Copia legible completa en JSON con metadatos, `status` y las `102` piezas (`1.641.810` bytes).

### Validación de seguridad y privacidad
- **Comprobado en SQLite en memoria:** `articles=102`, `pipeline_runs=10`, `dual_mode=102`, incluye `actualizacion-de-swipe-1-6-4-mejoras-en-la-exper-23f475c5`.
- **Escaneo de secretos y privacidad:** `0` coincidencias (`AIza`, `sk-`, `ghp_`, `xkeysib-`, `Bearer`, `chat_users`, `password_hash`, `token_hash`, `recovery_code_hash`).
- **Excluido a propósito del repo público:** tablas privadas de cuentas/sesiones/chat y blobs binarios regenerables (`story_audio`, `article_images`).

---

## 5. Pasos exactos para volver a este punto si algo se rompe

### Paso 1 — Volver **solo el código** a `swipe-bueno-2026-12-25` (recomendado)
```bash
git fetch --tags
git checkout main
git checkout swipe-bueno-2026-12-25 -- .
git commit -m "revert: volver al punto de guardado swipe-bueno-2026-12-25 (v8.3.4)"
git push origin main
```
Cloudflare Workers redespliega automáticamente la app en **1–2 minutos** sin tocar tus cuentas, sesiones ni mensajes en D1.

### Paso 2 — Restaurar la base de datos D1 (**SOLO si los datos se rompieron**)
> **¡ATENCIÓN!** No ejecutes este paso por un fallo de diseño o de código: restaurar D1 **borra las cuentas de usuario, sesiones y mensajes de chat posteriores** a la hora de la copia (`2026-12-25T12:05:18Z`).

- **Opción A — BD completa con D1 Time Travel (incluye chat, cuentas y binarios):**
  - Cloudflare Dashboard → *Storage & Databases* → *D1 SQL Database* → `swipe-db` → *Time Travel* → restaurar a `2026-12-25T12:05:18Z`.
  - O por CLI:
    ```bash
    npx wrangler d1 time-travel restore swipe-db --timestamp=2026-12-25T12:05:18Z
    ```
- **Opción B — Restaurar solo las 102 piezas editoriales desde el SQL de este repo (no toca chat/cuentas):**
  ```bash
  npx wrangler d1 execute swipe-db --remote --file=d1/backups/swipe-db-2026-12-25.sql
  ```

### Paso 3 — Refrescar Swipe en el iPhone
Cierra Swipe del selector de apps y ábrela de nuevo para que el Service Worker cargue la versión restaurada.

---

## 6. Punto de guardado anterior (histórico)

- **Etiqueta:** `swipe-bueno-2026-12-23`
- **Commit de la app:** `b56a2eee33e22762ea4cdb262fb4651ad63a15b0` (`v7.9`, `swipe-shell-v18`, `91` piezas)
- **Copia SQL/JSON:** `d1/backups/swipe-db-2026-12-23.sql` y `d1/backups/swipe-db-2026-12-23.json`
- **Time Travel:** `2026-12-23T21:20:00Z`
