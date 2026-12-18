# Swipe — Guía del Sistema de Diseño

Guía práctica para `@programador`. Todos los tokens, paletas por categoría, safe-areas y `@keyframes` están listos en [`css/tokens.css`](../css/tokens.css).

---

## 1. Identidad de Marca e Iconos

- **Nombre exacto:** `Swipe` (en `<title>`, barra lateral, `manifest.webmanifest`, `apple-mobile-web-app-title` e icono).
- **Estética:** Editorial-tech oscura, nítida, alto contraste y rápida. Fondo base `#07090F` (`--bg-canvas`), acento eléctrico cian-índigo (`--brand-gradient`).
- **Activos en `assets/icons/`:**
  - `assets/icons/swipe-icon.svg` — Logo vectorial principal (sidebar desktop y favicon SVG).
  - `assets/icons/favicon-32.png` — Favicon 32×32 PNG.
  - `assets/icons/apple-touch-icon.png` — Icono iOS 180×180 (RGB sólido sin transparencia).
  - `assets/icons/icon-192.png` y `assets/icons/icon-512.png` — Iconos PWA (`purpose: "any maskable"`, fondo sólido con zona segura).
- **Metadatos recomendados en `<head>`:**
  ```html
  <title>Swipe — Noticias útiles en formato corto</title>
  <meta name="theme-color" content="#07090f" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="Swipe" />
  <link rel="icon" type="image/svg+xml" href="assets/icons/swipe-icon.svg" />
  <link rel="icon" type="image/png" sizes="32x32" href="assets/icons/favicon-32.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="assets/icons/apple-touch-icon.png" />
  ```

---

## 2. Estructura de Layout (Móvil vs. Ordenador)

### A. Móvil (`360px – 430px`, y `< 1024px`)
- **Contenedor raíz:** `height: 100dvh; width: 100%; overflow: hidden; background: var(--bg-canvas);`
- **Feed vertical a pantalla completa:**
  - `height: 100dvh; overflow-y: auto; scroll-snap-type: y mandatory; overscroll-behavior-y: contain;`
  - Cada tarjeta ocupa `height: 100dvh; scroll-snap-align: start; scroll-snap-stop: always; position: relative; overflow: hidden;`.
- **Barra de progreso superior:** Posicionada en `top: calc(var(--safe-top) + 10px); left: 12px; right: 12px; z-index: var(--z-progress);`.
- **Contenido editorial de la tarjeta:**
  - `padding-top: calc(var(--safe-top) + 34px);`
  - `padding-bottom: calc(var(--mobile-nav-total) + 20px);`
  - `padding-left: calc(var(--safe-left) + 16px);`
  - `padding-right: calc(var(--safe-right) + var(--action-rail-width) + 20px);` (reserva espacio limpio para que el texto jamás choque con el rail derecho).
- **Rail de acciones derecho (pulgar):**
  - `position: absolute; right: calc(var(--safe-right) + 10px); bottom: calc(var(--mobile-nav-total) + 22px); z-index: var(--z-card-controls);`
  - Botones circulares translúcidos (`background: var(--bg-glass); backdrop-filter: var(--blur-sm); border: 1px solid var(--border-subtle);`) con área táctil mínima `var(--touch-target)` (`44px × 44px`): Me gusta, No me interesa, Guardar, Compartir, Voz/Silenciar, Abrir fuente.
- **Barra inferior fija minimalista:**
  - `position: fixed; left: 0; right: 0; bottom: 0; height: var(--mobile-nav-total); padding-bottom: var(--safe-bottom); z-index: var(--z-nav);`
  - Fondo `var(--bg-glass-strong)` + `backdrop-filter: var(--blur-md)` + borde superior `1px solid var(--border-subtle)`.
  - 4 pestañas exactas: **Para ti**, **Algoritmo**, **Guardados**, **Cuenta**.

### B. Ordenador (`>= 1024px` hasta `1920px+`)
- **Shell de aplicación:** `display: grid; grid-template-columns: var(--sidebar-width) minmax(0, 1fr); height: 100dvh; overflow: hidden;`
- **Navegación lateral izquierda fija (`248px`):**
  - Oculta la barra inferior móvil (`display: none`).
  - Cabecera con `assets/icons/swipe-icon.svg` (32×32) + wordmark **Swipe** (`font-family: var(--font-display); font-size: var(--text-brand); font-weight: 800;`).
  - Lista vertical con las 4 vistas (**Para ti**, **Algoritmo**, **Guardados**, **Cuenta**), estado activo con `background: var(--bg-elevated)` y borde `var(--border-default)`.
- **Escenario central 9:16 + Controles de teclado:**
  - Zona derecha centrada (`display: flex; align-items: center; justify-content: center; gap: 24px; padding: 20px var(--desktop-gutter); height: 100dvh; overflow: hidden;`).
  - **Contenedor del feed 9:16:**
    ```css
    .feed-viewport {
      width: var(--stage-width-desktop);   /* min(calc(stage-h * 9 / 16), 460px) */
      height: var(--stage-height-desktop); /* min(calc(100dvh - 40px), 860px) */
      border-radius: var(--radius-card-desktop);
      box-shadow: var(--shadow-card-desktop);
      overflow-y: auto;
      scroll-snap-type: y mandatory;
      scrollbar-width: none;
    }
    .feed-viewport .swipe-card {
      height: 100%;
    }
    ```
  - En desktop, el `padding-bottom` interno de la tarjeta baja a `22px` (ya no hay barra inferior) y el rail derecho se alinea limpiamente en `bottom: 24px`.
  - **Panel lateral de atajos (fuera de la tarjeta 9:16, a su derecha):**
    - Botones circulares `↑` / `↓` para avanzar/retroceder tarjeta.
    - Chips discretos de teclado (`font-family: var(--font-mono); font-size: var(--text-micro);`):
      - `↑` / `↓` Cambiar
      - `Espacio` Pausar
      - `M` Silenciar

---

## 3. Anatomía de la Tarjeta «Vídeo Corto Animado»

Añade `data-category="<slug>"` (o clase `.cat-<slug>`) al elemento `<article class="swipe-card">`:

| Slug | Etiqueta UI | Acento principal (`--card-accent`) | Motivo visual |
|---|---|---|---|
| `ia` | IA | `#A78BFA` (Violeta + Cian) | Aurora neuronal + partículas |
| `tecnologia` | Tecnología | `#38BDF8` (Cian + Cobalto) | Barrido diagonal tech |
| `salud` | Salud | `#34D399` (Esmeralda + Menta) | Ondas radiales de respiración |
| `habitos` | Hábitos | `#FB923C` (Ámbar + Naranja) | Ondas cinéticas cálidas |
| `desarrollo` | Desarrollo personal | `#FB7185` (Rosa + Orquídea) | Flujo suave editorial |
| `estudios` | Estudios | `#FACC15` (Oro + Lima) | Trama sutil de enfoque |

### Capas internas (de atrás hacia adelante)
1. **Fondo animado (`--z-card-bg` / `--z-card-fx`):**
   ```html
   <div class="video-backdrop" aria-hidden="true">
     <div class="video-backdrop__wave"></div>
     <div class="video-backdrop__particles"></div>
   </div>
   ```
2. **Scrims de legibilidad (`--z-card-scrim`):** Pseudo-elementos o capas con `--scrim-top` y `--scrim-bottom` para garantizar lectura perfecta sobre cualquier gradiente.
3. **Barra de progreso superior estilo Reels/Stories (`--z-progress`):**
   - Flex horizontal con `gap: 4px`, 1 segmento por beat + 1 segmento para el bloque final.
   - El segmento activo anima `.progress-segment__fill` con `animation: swipe-progress-fill var(--beat-duration) linear forwards; transform-origin: left center;`.
4. **Contenido editorial sincronizado (`--z-card-content`):**
   - **Cabecera:** Píldora de categoría (`background: var(--card-soft); color: var(--card-accent); border: 1px solid var(--card-border);`) + fecha/medio discreto (`var(--text-xs)`).
   - **Titular:** `font-family: var(--font-display); font-size: var(--text-headline); line-height: var(--leading-tight); letter-spacing: var(--tracking-tight);` (máx. 3–4 líneas).
   - **Zona de subtítulos por partes (`summary_beats`):** `font-size: var(--text-beat); line-height: var(--leading-snug);`. Al mostrar cada beat, aplica `animation: swipe-beat-enter var(--dur-slow) var(--ease-out-expo) both;`.
   - **Bloque final «Quédate con esto»:** Tarjeta glass destacada con borde izquierdo `3px solid var(--card-accent)`, fondo `var(--bg-glass-strong)`, etiqueta `QUÉDATE CON ESTO` en `var(--card-accent)` y animación `swipe-takeaway-reveal var(--dur-slow) var(--ease-out-expo) both`.
   - **Pie de fuente:** Chip clickable al medio oficial (`source_name` + enlace `target="_blank" rel="noopener noreferrer"`).
5. **Estado en pausa:** Añade `.is-paused` o `data-paused="true"` a la tarjeta para congelar automáticamente fondo, ondas, partículas y barra de progreso (`animation-play-state: paused`).

---

## 4. Tokens y Keyframes Disponibles en `css/tokens.css`

- **Colores:** `--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--bg-glass`, `--bg-glass-strong`, `--text-primary`, `--text-secondary`, `--text-muted`, `--border-subtle`, `--border-default`, `--brand-gradient`, `--card-accent`, `--card-soft`, `--card-border`, `--card-glow`.
- **Tipografía:** `--font-sans`, `--font-display`, `--font-mono`, `--text-micro` → `--text-headline`.
- **Layout:** `--safe-top/right/bottom/left`, `--mobile-nav-total`, `--action-rail-width`, `--sidebar-width`, `--stage-width-desktop`, `--stage-height-desktop`, `--touch-target`.
- **Keyframes listos:** `swipe-progress-fill`, `swipe-beat-enter`, `swipe-beat-exit`, `swipe-takeaway-reveal`, `swipe-hint-bounce`, `swipe-tap-feedback`, `swipe-action-pop`, `swipe-shimmer`.

---

## 5. Reglas Estrictas Anti-Desbordamiento y Accesibilidad

1. **Box-sizing global obligatorio:** `*, *::before, *::after { box-sizing: border-box; }` y `html, body { margin: 0; height: 100%; overflow: hidden; }`.
2. **Usa `100dvh` (con respaldo `100vh`):** Nunca uses solo `100vh` en móvil o Safari iOS recortará la barra inferior.
3. **Flex/Grid seguros:** Todo contenedor hijo con texto debe llevar `min-width: 0; max-width: 100%;` y los textos largos `overflow-wrap: break-word; word-break: normal;`.
4. **Límite de líneas en tarjeta:** Evita que una tarjeta supere la altura del viewport. Si un texto o el bloque «Quédate con esto» es largo en 360×640px, aplica `line-clamp` o permite scroll interno discreto solo en el bloque de texto, nunca desbordando los controles fijos.
5. **Sin scroll horizontal jamás:** Verifica `document.documentElement.scrollWidth <= window.innerWidth` en `360px`, `390px`, `430px`, `1024px` y `1440px`.
6. **Contraste y foco accesible:** Mantén texto principal en `--text-primary` (`#F8FAFC`) y `:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }`.
7. **Movimiento reducido:** `css/tokens.css` ya detiene las animaciones de fondo bajo `@media (prefers-reduced-motion: reduce)`; respeta esa media query en transiciones JS de subtítulos.
8. **Vistas secundarias (Algoritmo, Guardados, Cuenta):** Deben usar un contenedor scrolleable propio con `padding-bottom: calc(var(--mobile-nav-total) + 24px)` en móvil y `max-width: 720px; margin: 0 auto;` centrado en el área principal en ordenador.
