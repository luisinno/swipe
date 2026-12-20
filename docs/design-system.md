# Swipe v4 — Guía del Sistema de Diseño (Estilo Instagram / Reels)

Guía práctica para `@programador`. Todos los tokens de **Modo claro por defecto**, **Modo oscuro opcional**, **Reels a pantalla completa**, las **16 categorías cálidas** (+ 3 alias históricos) y `@keyframes` están listos en [`css/tokens.css`](../css/tokens.css).

> **REGLA VISUAL ABSOLUTA:** **CERO azules, CERO cian, CERO neones y CERO estética futurista de IA** en toda la aplicación (ni fondos pizarra azulada `#0f172a`, ni bordes/botones azules). Toda la interfaz usa neutros cálidos y acentos puntuales coral/naranja/rosa/morado.

---

## 1. Identidad de Marca e Iconos

- **Nombre exacto:** `Swipe` (en `<title>`, cabecera junto al icono, `manifest.webmanifest` y `apple-mobile-web-app-title`).
- **Logo vectorial exacto (`assets/icons/swipe-icon.svg`):**
  - 100 % plano y limpio, sin brillos ni texto diminuto dentro del icono.
  - Fondo negro suave `#141414`, anillo fino circular coral (`#F2616B`) y dos flechas redondeadas hacia abajo (superior coral rosa `#EF476F`, inferior naranja `#F58529`).
- **Activos PNG generados y verificados en `assets/icons/`:**
  - `assets/icons/favicon-32.png` — 32×32 (esquinas redondeadas).
  - `assets/icons/apple-touch-icon.png` — 180×180 (RGB sólido `#141414` sin transparencia para iPhone).
  - `assets/icons/icon-192.png` y `assets/icons/icon-512.png` — RGB sólido `#141414` con zona segura `maskable`.
- **Manifiesto y `<head>`:**
  - `theme_color` y `background_color` del manifest: **`#141414`** (negro suave acorde al logo).
  - Junto al logo `assets/icons/swipe-icon.svg` (28–32 px) en la cabecera/sidebar, muestra el wordmark **Swipe** en `var(--text-primary)` con `font-weight: 800; letter-spacing: var(--tracking-tight);`.

---

## 2. Modo Claro por Defecto + Modo Oscuro Opcional

- **Modo claro principal (`:root`, por defecto):**
  - Lienzo cálido `--bg-canvas: #FAF9F7`, tarjetas limpias `--bg-surface: #FFFFFF`, superficies secundarias `--bg-elevated: #F4F2EE` / `--bg-subtle: #ECE9E4`.
  - Bordes piedra suave `--border-subtle: #E8E5E1` / `--border-default: #DCD8D2`.
  - Texto negro suave `--text-primary: #141414`, secundario `--text-secondary: #5C5955`, atenuado `--text-muted: #8A857F`.
- **Modo oscuro opcional (`<html data-theme="dark">`):**
  - Neutros cálidos estilo Instagram: `--bg-canvas: #0B0B0C`, `--bg-surface: #141415`, `--bg-elevated: #1D1D1F`, `--border-subtle: #262628`, `--text-primary: #F5F5F4`, `--text-secondary: #A8A5A0`.
- **Acento social puntual (NO abusar):**
  - `--accent-coral: #EF5A6F` (controles/interruptores/sliders negros con acento coral).
  - `--brand-gradient` (`#F58529 → #DD2A7B → #8134AF`) y `--progress-gradient`: usar **solo** como acento puntual en anillo activo, barra de progreso Reels, CTA principal, estado activo del slider y botón «Me gusta».

---

## 3. Navegación (5 Pestañas) y Layout Responsive

Las **5 pestañas** exactas de navegación son:
1. **Inicio** (feed Reels vertical a pantalla completa)
2. **Buscar** (búsqueda y exploración por temas en tarjetas blancas redondeadas `16px`)
3. **Guardados** (colección limpia del usuario)
4. **Mi algoritmo** (modos rápidos y 16 sliders cálidos)
5. **Cuenta** (selector Claro/Oscuro, estado del robot y preferencias)

### A. Móvil (`360px – 430px`, `< 1024px`)
- Contenedor raíz `height: 100dvh; width: 100%; overflow: hidden; background: var(--bg-canvas);`.
- **Barra inferior fija (`--mobile-nav-total`: `60px + env(safe-area-inset-bottom)`):**
  - `display: grid; grid-template-columns: repeat(5, minmax(0, 1fr));`
  - Fondo `var(--bg-surface)` (o `var(--bg-glass-strong)`) con borde superior `1px solid var(--border-subtle)`.
  - Iconos lineales limpios con etiqueta corta (`font-size: var(--text-micro)`) y área táctil mínima `44×44px` (`--touch-target`).
- **Feed Inicio (Reels a pantalla completa):**
  - `height: calc(100dvh - var(--mobile-nav-total));` (o `100dvh` con padding inferior `var(--mobile-nav-total)`), `overflow-y: auto; scroll-snap-type: y mandatory; overscroll-behavior-y: contain;`.
  - Rail de acciones derecho (`--action-rail-width: 56px`) a la altura del pulgar sobre la parte inferior derecha del Reel.

### B. Ordenador (`>= 1024px` hasta `1920px+`)
- Shell de dos columnas: `display: grid; grid-template-columns: var(--sidebar-width) minmax(0, 1fr); height: 100dvh; overflow: hidden;`.
- **Sidebar izquierdo fijo (`244px`):** Fondo `var(--bg-surface)`, borde derecho `1px solid var(--border-subtle)`, logo **Swipe** (`swipe-icon.svg` + texto), las **5 pestañas** y conmutador discreto de tema Claro/Oscuro.
- **Escenario Reels centrado (`Inicio`):**
  - Tarjeta vertical 9:16 limpia centrada en el lienzo cálido `var(--bg-canvas)`:
    ```css
    .feed-viewport {
      width: var(--stage-width-desktop);   /* min(calc(stage-h * 9 / 16), 460px) */
      height: var(--stage-height-desktop); /* min(calc(100dvh - 36px), 860px) */
      border-radius: var(--radius-card-desktop);
      box-shadow: var(--shadow-card-desktop);
      background: var(--reel-bg);
      overflow-y: auto;
      scroll-snap-type: y mandatory;
      scrollbar-width: none;
    }
    ```
  - Controles externos discretos a la derecha del marco 9:16 (`↑` / `↓`, `Espacio` pausar, `M` silenciar) sobre `var(--bg-surface)` con borde `var(--border-subtle)`.
- **Vistas de contenido (`Buscar`, `Guardados`, `Mi algoritmo`, `Cuenta`):**
  - Contenedor scrolleable con tarjetas `background: var(--bg-surface); border: 1px solid var(--border-subtle); border-radius: var(--radius-card);` (`16px`) y `max-width: 780px; margin: 0 auto;`.

---

## 4. Anatomía del Reel a Pantalla Completa

Cada tarjeta `.swipe-card` vive sobre un marco cálido oscuro `--reel-bg: #141312` independientemente de si el resto de la app está en modo claro u oscuro (como Instagram Reels):

1. **Imagen a pantalla completa (`inset: 0; object-fit: cover;`):** Ocupa el 100 % del marco 9:16; si falla la carga, se muestra la reserva `.video-backdrop` cálida de su categoría (sin brillos neón).
2. **Scrims de contraste (`--z-card-scrim`):** `--reel-scrim-top` arriba y `--reel-scrim-bottom` abajo para garantizar lectura nítida en blanco `--reel-text: #FFFFFF` con sombra sutil `text-shadow: var(--reel-shadow)`.
3. **Barra de progreso superior (`--z-progress`):** Segmentos finos (`3px`) cuyo relleno activo usa `background: var(--progress-gradient)` con `swipe-progress-fill`.
4. **Contenido inferior limpio (`--z-card-content`):**
   - Píldora de categoría (`border-radius: var(--radius-pill)`), titular claro (`--text-headline`), subtítulos por partes (`--text-beat` + `swipe-beat-enter`), píldora opcional de **mini-pregunta / dato oculto** (`--reveal-bg`, `--reveal-border`, `--quiz-ok`, `--quiz-err`) y cierre **«Quédate con esto»** sobre `--reel-glass`.
5. **Pausa sincronizada:** Añadir `.is-paused` o `data-paused="true"` congela barra de progreso y animación de fondo (`animation-play-state: paused`).

---

## 5. Las 16 Categorías Cálidas (+ 3 Alias Históricos)

Aplica `data-category="<slug>"` o `.cat-<slug>`. En modo claro (Buscar, Mi algoritmo, Guardados) `--card-accent` usa tinta editorial de alto contraste sobre blanco; dentro de `.swipe-card` o `[data-theme="dark"]` cambia automáticamente a su variante luminosa `--cat-<slug>-reel` para contraste WCAG AAA sobre oscuro.

| # | Slug | Etiqueta UI | Tono Claro (`--card-accent`) | Tono Reel / Oscuro (`--cat-*-reel`) |
|---|---|---|---|---|
| 1 | `ia` | IA y tecnología | `#7D3C8D` (Ciruela) | `#E0B0EC` |
| 2 | `ciencia` | Ciencia | `#35684E` (Salvia profunda) | `#98D4B5` |
| 3 | `historia` | Historia | `#964F22` (Bronce terracota) | `#E8B082` |
| 4 | `geografia` | Geografía | `#466937` (Musgo botánico) | `#AAD095` |
| 5 | `economia` | Economía y dinero | `#366647` (Oliva bosque) | `#9AD1AB` |
| 6 | `psicologia` | Psicología | `#8A436A` (Malva empolvado) | `#E6ACCB` |
| 7 | `salud` | Salud y hábitos | `#2F6C50` (Eucalipto cálido) | `#92D4B4` |
| 8 | `deporte` | Deporte | `#B84220` (Coral terracota) | `#F5A07D` |
| 9 | `cine` | Cine | `#A12944` (Vino carmesí) | `#F299AB` |
| 10 | `musica` | Música | `#AC2867` (Rosa frambuesa) | `#F29EC6` |
| 11 | `idiomas` | Idiomas | `#9C531C` (Arcilla albaricoque) | `#EEB585` |
| 12 | `matematicas` | Matemáticas | `#665540` (Piedra latón) | `#D8C7AE` |
| 13 | `filosofia` | Filosofía | `#825E1E` (Oro antiguo) | `#E6C888` |
| 14 | `productividad` | Productividad | `#A6520E` (Ámbar miel) | `#F2B774` |
| 15 | `estudios` | Estudios | `#7A5F10` (Ocre oliva) | `#EAD07A` |
| 16 | `curiosidades` | Curiosidades | `#A63259` (Coral hibisco) | `#F2A2BD` |

**Alias históricos preservados:** `tecnologia`, `habitos`, `desarrollo` siguen soportados sin tonos azules.

---

## 6. Reglas Anti-Desbordamiento y Accesibilidad

1. `*, *::before, *::after { box-sizing: border-box; }` y `html, body { margin: 0; height: 100%; overflow: hidden; }`.
2. Usar `100dvh` (respaldo `100vh`) y respetar `env(safe-area-inset-*)` en iPhone.
3. Todo hijo Flex/Grid con texto debe llevar `min-width: 0; max-width: 100%; overflow-wrap: break-word;`.
4. **0 scroll horizontal** (`scrollWidth <= innerWidth`) en `360px`, `390px`, `430px`, `1024px`, `1280px` y `1440px`, incluidas las 5 pestañas inferiores en `360px`.
5. **Foco visible sin azul:** `:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }` (coral/naranja).
6. Respetar `@media (prefers-reduced-motion: reduce)` en animaciones JS y CSS.
