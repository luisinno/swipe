# Swipe — Guía del Sistema de Diseño (16 Categorías)

Guía práctica para `@programador`. Todos los tokens, las **16 paletas de categoría** (+ 3 alias históricos), los tokens de **mini-pregunta / dato oculto**, safe-areas y `@keyframes` están listos en [`css/tokens.css`](../css/tokens.css).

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
  - En desktop, el `padding-bottom` interno de la tarjeta baja a `22px` y el rail derecho se alinea en `bottom: 24px`.
  - **Panel lateral de atajos (fuera de la tarjeta 9:16, a su derecha):**
    - Botones circulares `↑` / `↓` para avanzar/retroceder tarjeta.
    - Chips discretos de teclado (`font-family: var(--font-mono); font-size: var(--text-micro);`): `↑`/`↓` Cambiar, `Espacio` Pausar, `M` Silenciar.

---

## 3. Sistema de 16 Categorías (+ 3 Alias Históricos)

Añade `data-category="<slug>"` (o clase `.cat-<slug>`) a `<article class="swipe-card">` o a cualquier píldora/chip temático. Automáticamente inyecta `--card-accent`, `--card-accent-2`, `--card-soft`, `--card-border`, `--card-glow`, `--card-bg` y la firma visual de `.video-backdrop` como reserva animada si no hay imagen o mientras carga.

| # | Slug | Etiqueta UI | `--card-accent` | `--card-accent-2` | Firma de `.video-backdrop` |
|---|---|---|---|---|---|
| 1 | `ia` | IA y tecnología | `#A78BFA` (Violeta) | `#22D3EE` (Cian eléctrico) | Aurora neuronal + partículas |
| 2 | `ciencia` | Ciencia | `#38BDF8` (Azul cuántico) | `#34D399` (Esmeralda) | Anillos orbitales radiales |
| 3 | `historia` | Historia | `#EAB37E` (Ámbar bronce) | `#F97316` (Terracota cálido) | Flujo cálido editorial |
| 4 | `geografia` | Geografía | `#2DD4BF` (Turquesa oceánico) | `#4ADE80` (Verde mapa) | Curvas radiales topográficas |
| 5 | `economia` | Economía y dinero | `#4ADE80` (Verde menta) | `#FBBF24` (Oro) | Barrido diagonal sutil |
| 6 | `psicologia` | Psicología | `#A5B4FC` (Índigo) | `#F472B6` (Rosa lavanda) | Ondas suaves duales |
| 7 | `salud` | Salud y hábitos | `#34D399` (Esmeralda) | `#2DD4BF` (Menta vital) | Respiración radial orgánica |
| 8 | `deporte` | Deporte | `#FB923C` (Naranja energía) | `#FB7185` (Coral) | Impulso cinético rápido |
| 9 | `cine` | Cine | `#FB7185` (Carmesí editorial) | `#FBBF24` (Dorado) | Haz anamórfico de foco |
| 10 | `musica` | Música | `#F472B6` (Magenta neón) | `#A855F7` (Violeta) | Pulso armónico fluido |
| 11 | `idiomas` | Idiomas | `#7DD3FC` (Azul cielo) | `#2DD4BF` (Turquesa) | Flujo suave de diálogo |
| 12 | `matematicas` | Matemáticas | `#22D3EE` (Cian precisión) | `#60A5FA` (Azul cobalto) | Trama de puntos de precisión |
| 13 | `filosofia` | Filosofía | `#E5C07B` (Oro antiguo) | `#C084FC` (Pizarra púrpura) | Halo radial contemplativo |
| 14 | `productividad` | Productividad | `#FBBF24` (Ámbar brillante) | `#FB923C` (Naranja suave) | Ondas ascendentes de foco |
| 15 | `estudios` | Estudios | `#FACC15` (Amarillo enfoque) | `#A3E635` (Lima) | Trama sutil de estudio |
| 16 | `curiosidades` | Curiosidades | `#E879F9` (Fucsia suave) | `#22D3EE` (Cian) | Flujo prisma brillante |

**Alias históricos preservados:** `tecnologia`, `habitos`, `desarrollo` siguen definidos en `[data-category="..."]` y `.cat-*` con sus tokens `--cat-*` intactos para evitar roturas con artículos anteriores.

---

## 4. Anatomía de la Tarjeta y Píldora Interactiva («Mini-pregunta / Dato oculto»)

### Capas internas (de atrás hacia adelante)
1. **Fondo animado de reserva (`--z-card-bg` / `--z-card-fx`):**
   ```html
   <div class="video-backdrop" aria-hidden="true">
     <div class="video-backdrop__wave"></div>
     <div class="video-backdrop__particles"></div>
   </div>
   ```
2. **Scrims de legibilidad (`--z-card-scrim`):** Capas con `--scrim-top` y `--scrim-bottom`.
3. **Barra de progreso superior estilo Reels/Stories (`--z-progress`):** Segmentos con `@keyframes swipe-progress-fill`.
4. **Contenido editorial sincronizado (`--z-card-content`):**
   - **Cabecera:** Píldora de categoría (`background: var(--card-soft); color: var(--card-accent); border: 1px solid var(--card-border);`) + etiqueta de tipo/fecha (`Nuevo` / fuente).
   - **Titular + Media interactiva + Subtítulos (`summary_beats`):** Animados con `swipe-beat-enter`.
   - **Píldora interactiva de mini-pregunta (`quiz`) o dato oculto (`fact`):**
     - **Contenedor cerrado/abierto:** `background: var(--reveal-bg); border: 1px solid var(--reveal-border); border-radius: var(--radius-md); backdrop-filter: var(--blur-sm);` (hover: `var(--reveal-bg-hover)`).
     - **Animación de respuesta revelada:** `animation: swipe-reveal-expand var(--dur-med) var(--ease-out-expo) both;`.
     - **Estado acierto (`quiz`):** texto/icono `var(--quiz-ok)`, fondo `var(--quiz-ok-soft)`, borde `1px solid var(--quiz-ok-border)`.
     - **Estado fallo (`quiz`):** texto/icono `var(--quiz-err)`, fondo `var(--quiz-err-soft)`, borde `1px solid var(--quiz-err-border)`.
     - **Regla UX:** Compacta por defecto (1 línea + opciones o botón «Ver dato») y con `stopPropagation()` para que tocar la píldora no pause ni avance la tarjeta.
   - **Bloque final «Quédate con esto»:** Borde izquierdo `3px solid var(--card-accent)`, fondo `var(--bg-glass-strong)` y `swipe-takeaway-reveal`.
   - **Pie de fuente:** Chip clickable al medio oficial (`target="_blank" rel="noopener noreferrer"`).
5. **Estado en pausa:** Añade `.is-paused` o `data-paused="true"` a la tarjeta para congelar fondo, ondas, partículas y barra de progreso (`animation-play-state: paused`).

---

## 5. Tokens y Keyframes Disponibles en `css/tokens.css`

- **Colores base:** `--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--bg-glass`, `--bg-glass-strong`, `--text-primary`, `--text-secondary`, `--text-muted`, `--border-subtle`, `--border-default`, `--brand-gradient`.
- **Categoría activa:** `--card-accent`, `--card-accent-2`, `--card-soft`, `--card-border`, `--card-glow`, `--card-bg` (y `--cat-<slug>-*` para las 16 categorías + 3 alias).
- **Mini-pregunta / Dato oculto:** `--reveal-bg`, `--reveal-bg-hover`, `--reveal-border`, `--quiz-ok`, `--quiz-ok-soft`, `--quiz-ok-border`, `--quiz-err`, `--quiz-err-soft`, `--quiz-err-border`.
- **Tipografía y Layout:** `--font-sans`, `--font-display`, `--font-mono`, `--text-micro` → `--text-headline`, `--safe-top/right/bottom/left`, `--mobile-nav-total`, `--action-rail-width`, `--sidebar-width`, `--stage-width-desktop`, `--stage-height-desktop`, `--touch-target`.
- **Keyframes listos:** `swipe-progress-fill`, `swipe-beat-enter`, `swipe-beat-exit`, `swipe-takeaway-reveal`, `swipe-reveal-expand`, `swipe-hint-bounce`, `swipe-tap-feedback`, `swipe-action-pop`, `swipe-shimmer`.

---

## 6. Reglas Estrictas Anti-Desbordamiento y Accesibilidad

1. **Box-sizing global obligatorio:** `*, *::before, *::after { box-sizing: border-box; }` y `html, body { margin: 0; height: 100%; overflow: hidden; }`.
2. **Usa `100dvh` (con respaldo `100vh`):** Nunca uses solo `100vh` en móvil o Safari iOS recortará la barra inferior.
3. **Flex/Grid seguros:** Todo contenedor hijo con texto debe llevar `min-width: 0; max-width: 100%;` y los textos largos `overflow-wrap: break-word; word-break: normal;`.
4. **Límite de altura con píldora `reveal` abierta:** En pantallas compactas (`360×640px` y `1280×720px`), al expandirse la respuesta de una mini-pregunta o dato oculto, mantén la píldora concisa (máx. 2–3 líneas) y nunca dejes que empuje el bloque «Quédate con esto» o el pie de fuente bajo la barra inferior.
5. **Sin scroll horizontal jamás:** Verifica `document.documentElement.scrollWidth <= window.innerWidth` en `360px`, `390px`, `430px`, `1024px`, `1280px` y `1440px`.
6. **Contraste y foco accesible:** Todos los acentos de las 16 categorías y `--quiz-ok` / `--quiz-err` cumplen contraste WCAG AA/AAA sobre fondo oscuro (`#07090F` / `#0D111C`). Mantén `:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }`.
7. **Movimiento reducido:** `css/tokens.css` detiene las animaciones de fondo bajo `@media (prefers-reduced-motion: reduce)`; respeta esa media query en transiciones JS.
8. **Selector de 16 temas en «Algoritmo»:** Usa una cuadrícula fluida (`grid-template-columns: repeat(auto-fill, minmax(145px, 1fr))` o lista compacta de sliders con `min-width: 0`) dentro de un contenedor scrolleable con `padding-bottom: calc(var(--mobile-nav-total) + 24px)` en móvil para que las 16 categorías se naveguen sin apretar controles.
