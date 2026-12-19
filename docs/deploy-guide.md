# Guía de despliegue de Swipe (0 €/mes, paso a paso para principiantes)

Esta guía te enseña a publicar **Swipe** en internet **sin pagar nada y sin tarjeta de crédito**, para que:
1. Puedas abrirla desde tu ordenador e instalarla en tu iPhone o Android como una app nativa (PWA).
2. Se actualice **sola todos los días a las 07:23 hora de España (invierno y verano)**, incluso con tu ordenador apagado, conservando el archivo histórico permanente por bloques (`data/index.json` + `data/blocks/`) e imágenes con licencia abierta de Wikimedia Commons.
3. Quede lista para activar cuentas de usuario, sincronización en la nube y, en el futuro, un plan de pago si decides convertirla en negocio.

---

## Cómo funciona la arquitectura gratuita (0 €/mes)

| Pieza | Servicio gratuito | Qué hace | ¿Pide tarjeta? |
| --- | --- | --- | --- |
| Código + Automatización diaria | **GitHub** (GitHub Actions) | Ejecuta `pipeline/fetch_and_summarize.py` cada mañana a las 07:23 hora España (CET/CEST) y actualiza `data/index.json`, `data/blocks/` y `data/feed.json`. | No |
| Resúmenes con IA | **Google AI Studio** (Gemini API gratuita) | Resume en español las noticias nuevas (`gemini-3.8-flash` con respaldo automático a `3.6-flash`, `3.5-flash-lite` y `2.5-flash`). | No |
| Imágenes editoriales legales | **Wikimedia Commons API** | Busca fotos con licencia abierta (`CC0`, `PD`, `CC BY / BY-SA`) con crédito y enlace sin API key. | No |
| Alojamiento web + HTTPS (PWA) | **Vercel** o **Cloudflare Pages** | Publica la web automáticamente cada vez que GitHub actualiza `data/feed.json`. | No |
| Cuentas y guardados en la nube *(opcional)* | **Supabase** (plan Free) | Guarda perfiles, preferencias del algoritmo y noticias guardadas con seguridad estricta (RLS). | No |

> **Nota importante:** Si solo quieres usar **Swipe** desde ya sin configurar base de datos, **Supabase es opcional**: el navegador guarda tus preferencias y noticias en `localStorage` y lee las noticias diarias desde `data/feed.json`. Cuando quieras cuentas multi-dispositivo, solo activas el Paso 3.

---

## Paso 1: Crear tus cuentas gratuitas

Crea estas cuentas gratuitas con tu correo (o con tu cuenta de Google):
1. **GitHub:** [https://github.com](https://github.com) — aquí vivirán el código y el robot diario.
2. **Google AI Studio:** [https://aistudio.google.com](https://aistudio.google.com) — para obtener tu clave gratuita de Gemini.
3. **Hosting gratuito (elige UNO):**
   - **Vercel:** [https://vercel.com](https://vercel.com) *(muy sencillo, usa directamente nuestro `vercel.json`)*.
   - **Cloudflare Pages:** [https://pages.cloudflare.com](https://pages.cloudflare.com) *(ancho de banda ilimitado en plan gratuito)*.
4. *(Opcional para cuentas)* **Supabase:** [https://supabase.com](https://supabase.com).

---

## Paso 2: Crear tu clave gratuita en Google AI Studio (`GEMINI_API_KEY`)

1. Entra en [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey) e inicia sesión con tu cuenta de Google.
2. Pulsa **Create API key** (Crear clave de API).
3. Elige crearla en un proyecto nuevo (o uno existente) y copia la clave que aparece.
4. **Regla de oro de seguridad:**
   - **NUNCA** pegues esa clave en `index.html`, `js/*`, ni la subas en un archivo `.env` a GitHub.
   - Solo la pondrás en los **Secretos de GitHub** (Paso 4) o en tu archivo `.env` local (que `.gitignore` protege automáticamente).

---

## Paso 3 (Opcional): Configurar Supabase para cuentas y sincronización

Haz este paso solo si quieres que los usuarios puedan crear cuenta e iniciar sesión para sincronizar sus guardados y algoritmo entre móvil y ordenador.

1. Entra en [https://supabase.com](https://supabase.com) y pulsa **New project**.
2. Ponle nombre (por ejemplo `swipe-app`), elige una contraseña fuerte para la base de datos y selecciona la región más cercana (por ejemplo `West EU`).
3. Cuando el proyecto termine de crearse:
   - Ve al menú izquierdo → **SQL Editor** → **New query**.
   - Abre el archivo [`supabase/schema.sql`](../supabase/schema.sql) de este proyecto, copia todo su contenido y pégalo en el editor.
   - Pulsa **Run**. Deberías ver *Success. No rows returned*.
4. Comprueba que la seguridad (RLS) está activa:
   - Ve a **Table Editor** en el menú izquierdo.
   - Verás 4 tablas (`profiles`, `news_items`, `user_preferences`, `user_interactions`) con el escudo **RLS enabled**.
   - `news_items` es solo lectura pública; los datos privados de cada persona solo puede verlos esa misma persona tras iniciar sesión.
5. Copia tus claves en **Project Settings → API**:
   - **Project URL** → es tu `SUPABASE_URL`.
   - **`anon` `public`** → es segura para el frontend (`PUBLIC_SUPABASE_ANON_KEY`) gracias a RLS.
   - **`service_role` `secret`** → **MÁXIMA SEGURIDAD**: solo se guarda en GitHub Secrets (`SUPABASE_SERVICE_ROLE_KEY`). Nunca la pongas en el navegador.

---

## Paso 4: Subir Swipe a GitHub y activar la actualización diaria automática

1. En GitHub, crea un repositorio nuevo (puede ser **Público** o **Privado**, por ejemplo `swipe`).
2. Sube todos los archivos de este proyecto a ese repositorio (comprueba que NO haya ningún archivo `.env` antes de subir).
3. Configura los **Secretos** para que el robot diario funcione con tu PC apagado:
   - Dentro de tu repositorio en GitHub, ve a **Settings** (arriba) → **Secrets and variables** → **Actions**.
   - Pulsa **New repository secret** y añade:
     - Nombre: `GEMINI_API_KEY` → Valor: tu clave de Google AI Studio.
     - *(Solo si hiciste el Paso 3)* Nombre: `SUPABASE_URL` → Valor: tu Project URL de Supabase.
     - *(Solo si hiciste el Paso 3)* Nombre: `SUPABASE_SERVICE_ROLE_KEY` → Valor: tu clave `service_role` de Supabase.
4. *(Opcional)* Si en el futuro quieres cambiar el modelo de Gemini sin tocar código, ve a la pestaña **Variables** (al lado de Secrets) y crea `GEMINI_MODEL` con valor `gemini-3.8-flash` (si un modelo devuelve 404/429, el pipeline salta automáticamente al siguiente respaldo).
5. **Prueba el robot ahora mismo:**
   - Ve a la pestaña **Actions** de tu repositorio.
   - Haz clic en **Swipe Daily Digest** en la columna izquierda.
   - Pulsa el botón **Run workflow** → **Run workflow**.
   - En ~1-2 minutos verás el tic verde y, si hubo noticias nuevas en las fuentes RSS, un commit automático actualizando `data/index.json`, `data/blocks/` y `data/feed.json`.
   - A partir de aquí, GitHub repetirá esto **todos los días a las 07:23 hora de España** (el workflow ajusta automáticamente CET en invierno y CEST en verano sin duplicar ejecuciones).

---

## Paso 5: Publicar la web gratis (Vercel o Cloudflare Pages)

### Opción A: Vercel (recomendada por rapidez)
1. Entra en [https://vercel.com](https://vercel.com) → **Add New… → Project**.
2. Conecta tu cuenta de GitHub y selecciona tu repositorio `swipe`.
3. En **Framework Preset**, deja **Other** (es una app web estática sin build complejo; `vercel.json` ya aplica todas las cabeceras de seguridad y caché de PWA).
4. Pulsa **Deploy**. En menos de 30 segundos tendrás una URL HTTPS del estilo `https://tu-swipe.vercel.app`.
5. Cada mañana, cuando GitHub Actions actualice `data/feed.json`, Vercel volverá a publicar automáticamente los nuevos contenidos.

### Opción B: Cloudflare Pages
1. Entra en [https://dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Selecciona tu repositorio `swipe`.
3. En **Build command**, déjalo vacío; en **Build output directory**, pon `/` (o `.`).
4. Pulsa **Save and Deploy**. Tendrás HTTPS automático en `https://tu-swipe.pages.dev`.

### Cómo instalar Swipe en tu iPhone (como app real)
1. Abre la URL de tu app en **Safari** en el iPhone.
2. Pulsa el botón **Compartir** (cuadrado con flecha hacia arriba en la barra inferior).
3. Baja y pulsa **Añadir a pantalla de inicio** → **Añadir**.
4. Aparecerá el icono de **Swipe** en tu pantalla de inicio y se abrirá a pantalla completa sin barras de navegador.

---

## Paso 6: Pruebas locales y solución de problemas

Puedes verificar que el pipeline funciona en tu ordenador sin gastar cuota ni conectarte a internet:

```bash
# 1. Ejecutar las pruebas unitarias (deben pasar al 100%)
python -m unittest pipeline/test_pipeline.py

# 2. Probar el pipeline en modo offline sin claves
python pipeline/fetch_and_summarize.py --dry-run

# 3. Enriquecer imágenes legales de piezas existentes (Wikimedia Commons, sin llamar a Gemini)
python pipeline/fetch_and_summarize.py --enrich-images
```

**Problemas habituales:**
- **El workflow falla con error de permisos al hacer `git push`:** En tu repositorio de GitHub ve a *Settings → Actions → General → Workflow permissions* y activa **Read and write permissions**.
- **No entran noticias nuevas hoy:** Si una fuente RSS falla o Gemini alcanzó el límite gratuito, Swipe conserva intacto `data/feed.json` de días anteriores para que la app nunca se quede vacía. Revisa el log en la pestaña **Actions** para ver el detalle.
- **No veo los últimos cambios en el iPhone:** Cierra la app deslizando hacia arriba y vuelve a abrirla; `vercel.json` desactiva caché agresiva en `sw.js` y `manifest.webmanifest` para que las actualizaciones entren rápido.

---

## Paso 7: Si en el futuro Swipe pasa a ser un producto comercial de pago

La arquitectura actual ya incluye en `supabase/schema.sql` los campos `plan` (`free` | `pro`), `plan_status` y `billing_customer_id` (protegidos para que ningún usuario pueda auto-subirse de plan).

Cuando quieras cobrar por un plan Pro o escalar a miles de usuarios, **esto es exactamente lo que deberías cambiar y cuánto costaría aproximadamente**:

| Área | Hoy (uso personal / beta gratuita) | Escala pequeña (hasta ~5.000 usuarios activos) | Escala media (~25.000+ usuarios activos) | Qué habría que cambiar |
| --- | --- | --- | --- | --- |
| **IA (resúmenes Gemini)** | **0 €/mes** (Google AI Studio Free Tier; el contenido puede usarse para mejorar modelos según términos del tier gratuito) | **~1 – 5 €/mes** (Gemini 2.5 Flash de pago por uso: 10-20 resúmenes/día cuesta céntimos) | **~10 – 40 €/mes** (más categorías, idiomas o resúmenes personalizados) | Activar facturación en Google AI Studio / Vertex AI para contar con términos comerciales y sin límites estrictos de RPM. |
| **Base de datos y Auth (Supabase)** | **0 €/mes** (500 MB DB, 50.000 MAU; el proyecto puede pausarse tras 7 días sin actividad) | **~25 $/mes** (Supabase Pro: sin pausas, backups diarios, 8 GB DB, 100.000 MAU) | **~25 – 75 $/mes** (Pro + cómputo dedicado si sube el tráfico) | Subir a Supabase Pro para evitar pausas automáticas y activar copias de seguridad diarias. |
| **Hosting Web / CDN** | **0 €/mes** (Vercel Hobby — *solo uso no comercial* — o Cloudflare Pages Free — *sí permite uso comercial*) | **0 €/mes** en Cloudflare Pages o **20 $/mes** en Vercel Pro | **20 $/mes** (Cloudflare Pro o Vercel Pro) | Si usas Vercel comercialmente, debes pasar a **Vercel Pro** (o desplegar en **Cloudflare Pages**, que permite uso comercial desde el plan gratuito). |
| **Dominio propio (.com / .es)** | **0 €/mes** (subdominio `.vercel.app` / `.pages.dev`) | **~10 – 15 €/año** (~1 €/mes) | **~10 – 15 €/año** | Comprar dominio (ej. Cloudflare Registrar o Porkbun) y conectarlo en Vercel/Cloudflare. |
| **Cobros y suscripciones (Stripe)** | **0 €/mes** (desactivado) | **0 €/mes fijos** + comisión Stripe (~1,5% + 0,25 € por pago en tarjetas europeas) | Igual (% por transacción) | Crear 2 Edge Functions en Supabase (`create-checkout-session` y `stripe-webhook`) que actualicen `profiles.plan` y `plan_status` usando `service_role`. |
| **Automatización diaria** | **0 €/mes** (GitHub Actions: 2.000 min/mes gratis en repos privados; ilimitado en públicos) | **0 €/mes** (este pipeline consume ~30-60 min/mes en total) | **0 – 10 €/mes** | Ningún cambio necesario salvo aumentar frecuencia (p. ej. mañana y tarde). |
| **Legal y derechos editoriales** | Uso informativo con resumen breve + enlace a fuente oficial | Añadir Política de Privacidad, Términos, aviso de cookies y verificación de términos RSS | Revisión legal / acuerdos con medios si añades contenido completo | Mantener siempre resúmenes propios breves con atribución y enlace directo a la fuente original (nunca republicar artículos íntegros). |

### Resumen orientativo de coste total mensual
- **Hoy (arranque y validación):** **0 €/mes**.
- **Primeros ingresos comerciales (usando Cloudflare Pages + Supabase Pro + Gemini pago por uso + dominio):** **~27 – 32 €/mes** + comisión por venta de Stripe.
- **Con Vercel Pro incluido:** **~47 – 52 €/mes** + comisión por venta de Stripe.
