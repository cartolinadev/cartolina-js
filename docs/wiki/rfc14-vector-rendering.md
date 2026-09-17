# RFC 14: vector rendering

**Status:** Draft
**Opened:** 2026-09-17
**Related:** [backlog 36](backlog.md#backlog-36),
[backlog 61](backlog.md#backlog-61),
[backlog 67](backlog.md#backlog-67),
[backlog 75](backlog.md#backlog-75),
[backlog 76](backlog.md#backlog-76),
[geodata-rendering.md](geodata-rendering.md),
[geodata-rendering-profiling.md](geodata-rendering-profiling.md),
[layer-protocol.md](layer-protocol.md),
[rfc13-elevation-store.md](rfc13-elevation-store.md)


## 1. Goals

Vector rendering is everything between a fetched vector tile and its
pixels: parsing, styling, geometry building, terrain heights, label
placement, and drawing. This RFC replaces the present implementation of
all of it. The replacement has three goals.

**Performance that stands beside MapLibre GL JS.** MapLibre is the
reference implementation of vector rendering on the web, and cartolina
reads the same data it does. On the same data and a comparable style,
cartolina should load and draw vector content at a comparable cost,
while drawing it on three-dimensional terrain under a camera that tilts
to the horizon. In cartolina's own terms:

- a vector tile draws on the first frame after its parse completes;
- tile throughput is bounded by worker CPU time, not by the frame rate;
- a terrain refinement costs a texture binding, not a geometry rebuild;
- the number of GL draw calls follows tiles times style layers, not the
  number of features;
- a still camera spends no time on label placement; and
- per-frame vector CPU cost on the label-dense oblique view of
  [geodata-rendering-profiling.md](geodata-rendering-profiling.md)
  falls from about 28 ms to under 4 ms.

**A small design.** Each kind of geometry has one path from input to
pixels, and each path can be stated in a sentence. There is one internal
coordinate form, one place where terrain height enters, and one owner
for every feature on screen. A mechanism that exists only to work
around another mechanism is removed together with it.

**Complete cartography.** Area fills render. Lines follow the terrain
between their vertices. A label appears once, keeps its place while the
camera moves, and survives a change of level of detail. Both line-width
contracts that the style language offers, ground width and screen
width, hold at every camera angle.

Section 9 turns these goals into gates with measured exit criteria.


## 2. Context

### 2.1 Where the present implementation comes from

Cartolina descends from vts-browser-js, and its vector rendering is
still largely the VTS implementation. Three properties of that
implementation matter here.

**Heights came from the server.** A VTS vector tile is a JSON document,
the format this project calls geodata. The tileserver sampled its own
DEM for every vertex and delivered three-dimensional coordinates in the
physical SRS. The client never asked where a vertex stood: it parsed,
styled, and drew what it received. Geodata version 1 in
[layer-protocol.md](layer-protocol.md) is this form.

**One feature is one job.** A web worker, one per vector layer, turns a
tile into render jobs: a label, an icon, a line string, a polygon. The
main thread queues every job of every visible tile into a z-ordered
buffer each frame, then visits the jobs one by one. A visit checks the
feature's hover state, distance range and culling angle, tests a label
against the labels already placed, and only then draws. Placement,
ordering by importance, and density reduction all happen inside this
per-frame visit. [geodata-rendering.md](geodata-rendering.md) describes
it in full.

**The worker handles one tile at a time.** The main thread hands the
worker a tile only when the worker is idle, and notices that it is idle
only when the draw traversal next visits a tile waiting for it.

### 2.2 What RFC 13 changed

Server heightcoding has a cost and a defect. The cost is a DEM lookup
per vertex on the server for every tile served. The defect is that the
server's DEM is not the terrain the client draws: the client composes
its terrain from several surfaces at a level of detail of its own
choosing, so server heights float above it or sink into it.

[RFC 13](rfc13-elevation-store.md) gave the client its own height
source, the elevation store: a GPU-resident height field rendered from
the terrain meshes the map draws, held as one 256 by 256 texture per
reference-frame tile. With it the client advertises the
`heightcoding.client` capability and receives planar tiles: geodata
version 2, or Mapbox vector tiles, with two coordinates per vertex in
the tile's spatial division SRS.

RFC 13 fitted client heightcoding into the existing implementation
without changing its shape. The worker still delivers three-dimensional
jobs, so heights have to reach the worker. A tile now takes this route:

1. The worker parses the tile and returns the planar position of every
   vertex.
2. The main thread looks the positions up in the elevation store. A
   lookup is a GPU draw followed by an asynchronous readback.
3. The main thread sends the heights to the worker.
4. The worker builds three-dimensional jobs and returns them.
5. When the terrain under the tile refines, steps 2 to 4 repeat, and the
   tile's whole geometry is rebuilt and uploaded again.

Several guards keep this route from overwhelming the main thread and
the memory budget. One worker output may be outstanding at a time
(`mapGeodataMaxPublications`). While the camera moves, a tile's first
lookup waits until the tile has been wanted for a full second. A sample
set is scanned at most once per `mapElevationStoreSampleIntervalMs`.
The worker retains each tile's parsed features for the rebuilds, and
`mapTiledGeodataDisposeOnSettled` exists to release them again.

The legacy route stays selectable (`mapHeightcoding: 'legacy'`), and a
version 1 payload still renders with its delivered heights. Planar
polygons are dropped at parse
([backlog 67](backlog.md#backlog-67)), so client-heightcoded layers
draw no areas. A payload mixing planar and delivered three-dimensional
groups loses the latter ([backlog 76](backlog.md#backlog-76)).

### 2.3 Measurements

Two costs dominate, and they are separate problems.

**Per-frame cost.** On a label-dense oblique view the frame is
CPU-bound at about 40 ms, and about seven tenths of that is vector
rendering: ordering the visible features, placing labels, and visiting
jobs ([backlog 61](backlog.md#backlog-61)). The visits are mostly
wasted. On the `complex-terrain` test case, zoomed out to a 400 km view
extent, the frame queues 4346 jobs and issues 121 GL draw calls. Every
job is ordered, projected and tested each frame; the result of one
frame is discarded before the next.

**Fill-in time.** Fill-in is the time between a camera move and the
last vector tile of the new view appearing. The same test case, zoomed
out over three seconds with all tiles in the browser cache, was traced
at the worker's message boundary:

| | legacy heights | store heights |
|---|---|---|
| tiles parsed | 72 | 100 |
| worker outputs | 72 | 92, for 59 tiles |
| fill-in complete, after the motion ends | 0.1 s | 1.9 s |

In legacy mode a tile costs about 19 ms in the worker followed by about
19 ms on the main thread, and the two never overlap: the worker waits
for the next frame to be handed its next tile. In store mode the parse
is nearly free, and the time goes to the chain of outputs, which run
one at a time, about 50 ms apart. A third of them are rebuilds of tiles
already on screen.
Tile fetches finish early in both modes and are not the constraint.

### 2.4 What MapLibre does differently

MapLibre GL JS solves the same problems, and five of its decisions
explain the difference in cost. File references are to
`maplibre-gl-js` at commit `a55db82`.

**One bucket per style layer per tile.** Its worker packs all features
of one style layer in one tile into a single vertex array
(`src/source/worker_tile.ts`). Drawing a style layer in a tile is one
draw call. Nothing on the main thread is per feature.

**Placement is a separate, persistent pass.** Label placement runs
apart from drawing, within a budget of 2 ms per frame, resumes where it
stopped, and does not restart within 300 ms of its last result
(`src/style/pauseable_placement.ts`, `src/symbol/placement.ts`). Its
result is one opacity value per label, written into a vertex buffer.
The draw tests nothing: it draws every label, and the shader discards
those with zero opacity.

**Labels have identity across tiles.** An index assigns each label an
identifier that is stable across neighbouring tiles and zoom levels
(`src/symbol/cross_tile_symbol_index.ts`). Placement hides duplicates
by it and prefers a label's previous position.

**Heights are applied late, or never.** With 3D terrain enabled,
MapLibre renders fill and line layers flat into one texture per terrain
tile and drapes that texture over the terrain mesh
(`src/webgl/render_to_texture.ts`). These layers are never heightcoded,
and they need no subdivision to follow the terrain. Labels are drawn
live; their anchors read a CPU-resident DEM during placement. No
geometry is rebuilt when the terrain changes.

**The worker is never idle by protocol.** Tiles are dispatched to the
worker as they are requested, and the worker runs them back to back. By
default MapLibre uses a single worker, as cartolina does per layer; the
difference is the absence of a main-thread frame between two tiles.

One of these decisions does not transfer. A draped line is not drawn in
screen space. Its width is a number of texels in a texture of fixed
size, 1024 by 1024 per terrain tile, which matches the screen only as
well as the terrain level of detail does. At oblique angles the texture
is sampled anisotropically and thin lines degrade; MapLibre limits the
pitch to 60 degrees by default. Cartolina's camera reaches the horizon,
and its style language distinguishes lines of ground width from lines
of screen width. Draping serves the first kind and cannot serve the
second.


## 3. Decision

Vector geometry stays planar from input to the GPU, and terrain height
enters at draw time, on the GPU. Four consequences define the design.

1. **One internal form.** Every input is converted at the input
   boundary to planar coordinates in the tile's spatial division SRS.
   Delivered heights are discarded there. Server-heightcoded rendering
   and the `legacy` heightcoding mode are removed.
2. **Two ways to reach the terrain, chosen by the geometry's contract.**
   Content that lies in the ground, area fills and lines of ground
   width, is draped: rendered flat into a texture of the terrain tile.
   Content defined in screen space, lines of screen width, labels and
   icons, is drawn live: the vertex shader reads the height from the
   elevation store's textures.
3. **No geometry is rebuilt after its first build.** Geometry depends on
   the tile and the style, never on the camera or on the state of the
   terrain. The worker heightcoding protocol, the rebuilds, the
   retained worker state, and the guards around them are removed.
4. **Placement produces state; drawing consumes it.** Label placement
   is a budgeted pass that persists its result per label. Drawing is
   batched by tile and style layer and takes no per-feature decisions.

Out of scope: the style language beyond what area fills require,
extruded geometry such as buildings, vector metatiles, raster terrain.


## 4. Input boundary

The internal form of a vector tile is a list of source layers, each
holding point, line and polygon features with their properties. All
coordinates are integers in tile space as
[layer-protocol.md](layer-protocol.md) defines it for planar groups:
the tile's extent maps to `[0, resolution]`, and features may extend
beyond it. Polygons are rings.

Three inputs convert to this form, in the worker, as the first step of
a parse:

- **Mapbox vector tiles** map to it directly, with the y axis flipped.
- **Planar geodata** (version 2) is already in it.
- **Three-dimensional geodata** (version 1, and the output of the
  geodata builder) is projected from the physical SRS into the tile's
  spatial division SRS and quantized. Its heights are dropped. Its
  triangulated polygons are kept as triangles; nothing downstream
  requires rings.

After this step no code knows which format a tile arrived in. The
client advertises `heightcoding.client` unconditionally, so version 1
reaches it only from a server that ignores capabilities, or from the
builder.

Delivered heights fall into two classes, and the boundary tells them
apart by their origin. A height the tileserver sampled from its DEM
restates the terrain and is dropped. A height an application authored
through the geodata builder is data and is kept, as one value per
vertex with a mode per feature. In the builder's `float` mode it is a
height above the terrain, and the draw adds it to the terrain height.
In the builder's `fix` mode it is an absolute height, and the draw uses
it in place of the terrain height, without a lookup. A server tile has
neither: its features are on the terrain. Height modes apply to live
geometry; draped geometry lies in the ground by definition and ignores
them.

**A tile owns what lies inside its extent.** Vector tiles overlap:
features extend past the tile edge so that strokes and joins are
complete up to the edge. The parse clips live lines to the tile extent
and keeps a label only when its anchor lies inside the extent. Nothing
is drawn by two tiles of one level of detail.

**Monolithic layers are tiled on the client.** A monolithic layer is
one file in navigation SRS coordinates. The parse cuts it into tiles of
the spatial division at a single level: the coarsest level at which no
tile holds more than 512 features, and no deeper than level 12. Tiles
without features are not created, so the tile count is bounded by the
feature count. These tiles are drawn at every view level of detail, as
the file is today; the style's visibility ranges thin them by scale.
Rendering sees tiles only.


## 5. Geometry paths

| geometry | style condition | path |
|---|---|---|
| area fill | fill layer | draped |
| line of ground width | `line-flat: true` | draped |
| line of screen width | `line-flat: false` | live |
| label, icon, on-path text | labels layer | live, placed |

### 5.1 Draped content

A drape is a texture covering exactly one terrain tile's extent, into
which the vector tiles overlapping that terrain tile are drawn flat. It
enters the terrain tile's style layer stack as a raster layer does, so
it is shaded, exaggerated and blended by the terrain render path
without further code. A drape is a raster tile that the client
rasterizes itself.

Vector tiles and terrain tiles share the reference frame's tile grid.
A vector tile is therefore the terrain tile itself, one of its
ancestors, or one of its descendants, and its placement inside the
drape is a scale and an offset. Each vector tile is drawn under a
scissor rectangle of its own extent, which discards its overlap with
its neighbours. The drape has no margin. A stroke that crosses a tile
edge is continuous because both tiles rasterize the same geometry up to
the shared edge.

A drape for a terrain tile uses vector tiles of the terrain tile's own
level, clamped to the layer's `lodRange`. Until those arrive it is
drawn from the nearest loaded ancestor and redrawn when they do. Vector
geometry scales without loss, so a terrain tile deeper than the vector
layer's finest level still gets sharp edges.

Fills are triangulated once, in the worker, with earcut, which is
already a dependency. A draped line is expanded to a quad strip in the
plane, its width converted from ground units to drape texels. Neither
is subdivided: the texture follows the mesh it is mapped on.

Drape size follows the terrain tile's texel fit, as raster tile size
does, at twice the raster resolution so that thin strokes survive. A
drape is cached with its terrain tile under the GPU cache budget and
is redrawn when a constituent vector tile arrives, the style changes,
or the hover state of a feature in it changes. Only terrain tiles with
draped content own a drape.

Draped content always lies under live content. A style that orders a
draped layer above a live one is reported by style validation.

Picking a draped feature needs no second texture. The depth hitmap
gives the cursor's position on the terrain; the feature is found by a
planar query against the tile's features.

### 5.2 Live lines

A live line is built once, planar, and the vertex shader places it on
the terrain.

Each vertex carries its tile coordinates and its position on the
reference surface: the physical-SRS position at height zero, relative
to the tile's origin. The worker computes both. The shader looks the
height up at the tile coordinates, applies vertical exaggeration, and
moves the vertex along the surface normal. On a geocentric frame the
normal is the ellipsoid normal, derived from the position; on a
projected frame it is the vertical axis. Geodetic height is measured
along exactly that normal, so the result equals the projection the
worker performs today.

The height comes from the elevation store's unit textures, bound to
the draw. A draw binds the finest resident units at the vector tile's
level or one below it, which is the resolution today's heightcoding
requests, and the nearest resident ancestor as the fallback. A
reference-frame node's root unit is always resident once covered, so a
height is always available and a tile draws as soon as its geometry
exists. When the store publishes a finer unit, the next frame binds
it. This is the only effect a terrain refinement has.

The parse inserts vertices so that no segment is longer than two unit
samples, 1/128 of the tile edge. The line then follows the terrain
between its original vertices, which the present implementation does
not do. The spacing depends on the tile alone, so the subdivided
geometry is final.

The vertex shader expands the line to its screen width. It displaces
the neighbouring vertices the same way to obtain the screen-space
direction and the join. All live lines of one style layer in one tile
form one batch.

Depth against the terrain is handled as it is now: the style's
`zbuffer-offset` biases the projected depth, as one uniform per batch
where it is a factor per job today.

Joins built from neighbouring vertices leave no overlap inside one
line. Two translucent features that cross blend twice where they
cross, as two jobs do today. The batch is drawn in one pass; no
offscreen pass is added for this.

The elevation store draws vector tiles' units on demand: a drawn vector
tile registers interest in its units, in place of today's sample sets.

### 5.3 Labels, icons and on-path text

**Drawing.** Glyph and icon quads are offsets from an anchor, as they
are now. The vertex shader displaces the anchor exactly as it displaces
a line vertex, so a label stands on the drawn terrain from its first
frame. Distance range, culling angle and stick height become per-label
vertex attributes evaluated in the shader. All labels of one style
layer in one tile that share a glyph atlas page form one batch, drawn
twice, outline then fill. Each label has one entry in a small per-tile
dynamic buffer holding its opacity. A batch in which no label is
visible is not drawn.

**Identity.** Every label has a key: the vector layer, the source
layer, and the feature id. Where a layer's feature ids are not stable
across levels, the key falls back to the label text and a position
tolerance, as MapLibre does. The MVT decoder must retain feature ids
first ([backlog 75](backlog.md#backlog-75)). Tile ownership (section 4)
removes duplicates at tile seams; the key removes duplicates between a
tile and the ancestor drawn in its place, and carries a label's state
through a change of level.

**Placement.** Placement is a pass of its own. It visits the labels of
the visible tiles in importance order, projects each anchor, applies
the density rules and the overlap test, and records the outcome under
the label's key: shown or hidden, and since when. It runs within a
per-frame time budget and resumes where it stopped. It restarts when
the camera, the visible tile set or the anchor heights have changed
and the previous run is complete. With a still camera it does not run.

The draw reads the recorded outcome as an opacity that fades over the
configured time. The fade replaces today's hysteresis timers. The
importance order persists with the tile set, and visibility range and
culling angle reject whole tiles and labels before the order is
consulted, so the far field of an oblique view costs little.

Placement needs anchor heights on the CPU. They come from the
elevation store's sample sets, unchanged from RFC 13, registered by the
main thread for the anchors alone: one position per label, where
today's sets hold every vertex of every line. Until a sample arrives,
placement uses the
height range of the terrain tile under the anchor. The drawn position
never depends on it: a late sample can move a collision box, never a
label.

### 5.4 Feature state

Hover and selection today multiply jobs: a feature emits one job per
state, and the draw picks one. In the batched form a feature's state is
a value in the per-tile dynamic buffer, and the shader selects the
paint for it. A state change rewrites one buffer entry, or redraws one
drape.

### 5.5 Tile selection

Draped and live content are selected differently, because they belong
to different things.

A drape belongs to a terrain tile, so the terrain traversal selects
it. The terrain tile's rig asks for the vector tiles its drape needs
as it asks for its raster tiles. Draped content has no traversal, no
level-of-detail decision and no fallback rule of its own, and the
terrain's coverage masks apply to it because it is a texture on the
terrain's meshes. This is the replacement
[RFC 3](rfc03-draw-traversal.md) kept the vector traversal path
waiting for, for this part of the content.

Live content keeps the fitted-frontier selection of vector tiles it
has today: descend to the tiles that fit the screen, and draw a loaded
ancestor while they load. This RFC does not rewrite it. The colour
pass cannot select live tiles, because its descent draws fallback
ancestors under finer tiles, which a line would show as doubled
strokes. A pass of the same traversal with a descent and a sink of its
own can, and replacing the present selection with such a pass is left
to later work.

This RFC keeps that replacement cheap. Drawing a live tile takes the
tile's id and nothing from the vector layer's metatiles: extents,
origin and elevation store units all follow from the id. The present
selection is then the only reader of vector metatiles, which the
tileserver derives from a DEM
(`mapproxy/src/mapproxy/generator/geodata-vector-tiled.cpp`) and which
restate what the terrain's own tiles say.

A vector tile that both selections ask for is fetched and parsed
once. The parse produces its draped and its live batches together.


## 6. Worker scheduling

Vector layers share a pool of workers, sized by configuration, in
place of one worker per layer. The main thread dispatches a tile when
its payload arrives, in traversal priority order, into a bounded queue,
and withdraws a queued tile that leaves the view. The worker fetches,
decodes, converts, styles and builds without waiting for the main
thread, and transfers typed arrays that need only a GPU upload.

A worker retains nothing after a parse. A style change parses again
from the payload in the resource cache.


## 7. What is removed

- The worker heightcoding protocol and its five messages, the retained
  worker jobs, `mapGeodataMaxPublications`,
  `mapTiledGeodataDisposeOnSettled`, and the wait for persistent demand
  during motion.
- `mapHeightcoding` and the rendering of delivered heights.
  [Backlog 76](backlog.md#backlog-76) has no subject once every group
  is planar.
- The job buffer, the per-job visit, the per-frame ordering, the
  per-frame occupancy grid, and the hysteresis table.
- The vertical-exaggeration variants of the vector shaders: every
  vector vertex shader applies vertical exaggeration with the height.
- The three-dimensional polygon job and the builder's polygon
  subdivision.

[layer-protocol.md](layer-protocol.md) keeps both geodata versions as
delivery formats. [geodata-rendering.md](geodata-rendering.md) is
rewritten when the last gate closes.


## 8. Memory

Live geometry is smaller than today's: tile coordinates and one
position per vertex, built once, against today's rebuilt
three-dimensional jobs and retained worker features. Subdivision adds
vertices to long segments; gate 1 measures the growth.

Drapes are the new cost. A 512 by 512 RGBA drape with mipmaps is
1.4 MiB, and a view draws on the order of a hundred terrain tiles. The
drape is therefore sized by texel fit, owned only by tiles with draped
content, and evicted with its tile.


## 9. Implementation and validation sequence

The work is a foundation step and four gates. A gate is a set of steps
followed by a validation; the next gate starts only when the
validation passes. The map works after every gate: the old and the new
implementation coexist per kind of geometry until gate 4 deletes the
old one. Every validation includes `npx tsc --noEmit` and the three
screenshot tests.

### 9.1 Foundation: measurement and worker scheduling

Steps:

1. A fill-in probe joins `test/perf`. It timestamps the worker's
   messages during a scripted zoom-out on an entry of `test/urls.json`
   and reports the fill-in time, the number of worker outputs per
   tile, and the per-tile time in the worker and on the main thread.
2. A benchmark page renders one OpenFreeMap area with equivalent styles
   in cartolina and in MapLibre GL JS with 3D terrain, and reports
   fill-in time, CPU time per frame and GL draw calls for both.
3. The baseline of section 9.6 is recorded for `complex-terrain`,
   `full-terrain` and the profiling view.
4. The worker pool and the dispatch queue of section 6 replace the
   worker per layer and its idle flag.

Validation: with `mapHeightcoding: 'legacy'`, worker time and
main-thread time of consecutive tiles overlap, and the fill-in time on
`complex-terrain` falls by at least a third against the baseline. The
screenshot tests are unchanged.

### 9.2 Gate 1: live lines

Steps:

1. The internal form of section 4 and its three converters, tile
   ownership, and client tiling of monolithic layers.
2. Subdivision of live lines.
3. The elevation store serves unit textures to draws: a drawn vector
   tile registers interest in its units, and a draw binds the finest
   resident units with the ancestor fallback.
4. The batched line vertex format and shader: height lookup, vertical
   exaggeration, displacement along the normal, height modes,
   expansion to screen width, joins.
5. Lines with `line-flat: false` move to the new path; their jobs are
   no longer built.

Validation:

- a terrain refinement under a drawn tile causes no worker message;
- the frame profiler counts one draw call per style layer per tile for
  live lines;
- a test case with a sparse line across relief shows the line on the
  terrain between its vertices;
- the last live line appears on the frame after the last parse;
- the gate 1 expectations of section 9.6 hold; and
- hypotheses H1, H2 and H6 of section 11 are evaluated.

### 9.3 Gate 2: labels

Steps:

1. The MVT decoder retains feature ids
   ([backlog 75](backlog.md#backlog-75)).
2. Label batches: anchors displaced in the vertex shader, distance
   range, culling angle and stick height as vertex attributes, the
   per-tile opacity buffer.
3. Label keys and the index that maps a key to its recorded outcome.
4. The placement pass: importance order, density rules, overlap test,
   time budget, resumption, restart conditions, fades.
5. Anchor sample sets registered by the main thread; the terrain
   tile's height range as the interim height.
6. Feature state as a value in the per-tile buffer.
7. Labels, icons and on-path text move to the new path; the hysteresis
   table and the per-frame occupancy grid are no longer used.

Validation:

- vector CPU time on the profiling view is under 4 ms per frame;
- with a still camera the placement pass does not run;
- no label is drawn twice at a tile seam or across a level change;
- with a still camera, the three screenshot tests show the label set
  of the present implementation, every difference explained;
- hover and selection restyle a label;
- the gate 2 expectations of section 9.6 hold; and
- hypotheses H3 and H4 are evaluated.

### 9.4 Gate 3: drapes

Rendering vector geometry into a tile-local texture that enters the
style layer stack is the multipass case of
[backlog 36](backlog.md#backlog-36). This gate implements that case;
it does not wait for the rest of that entry.

Steps:

1. The fill layer type in the style schema, and the validation message
   for a draped layer ordered above a live one.
2. Fill triangulation and draped line expansion in the worker.
3. The drape: rendering, sizing by texel fit, the cache entry, and its
   place in the terrain tile's style layer stack.
4. Drawing from an ancestor vector tile and redrawing on arrival.
5. Planar picking of draped features.
6. Lines with `line-flat: true` move to the drape; their jobs are no
   longer built.

Validation:

- a test case with area fills renders them, continuous across tile
  edges;
- GPU memory stays within the cache budgets on desktop and on an iOS
  device;
- CPU time per frame of a settled view is unchanged by drapes;
- hover and picking work on a fill;
- the gate 3 expectations of section 9.6 hold; and
- hypothesis H5 is evaluated.

### 9.5 Gate 4: removal

Steps:

1. Everything listed in section 7 is deleted, with its configuration
   keys. `heightcoding.client` is advertised unconditionally.
2. The geodata builder's output enters through the input boundary with
   its height modes.
3. [geodata-rendering.md](geodata-rendering.md) is rewritten, and
   [layer-protocol.md](layer-protocol.md) states that delivered heights
   are dropped at input. Backlog entries 61, 67 and 76 close.

Validation:

- on the benchmark page, cartolina's fill-in time and its CPU time per
  frame at a nadir view are within a factor of 1.5 of MapLibre's;
- every goal of section 1 and every expectation of section 9.6 is
  measured and met; and
- no source file refers to worker heightcoding or to delivered
  heights outside the version 1 converter.


### 9.6 Performance expectations

The foundation step records a baseline of the measurements below, in
store mode, on the present implementation. Every gate repeats them and
reports them beside the baseline. An expectation is a direction and a
rough size, not a threshold; the two thresholds this RFC commits to
are in section 1 and in gate 4. A gate whose expectation is missed
does not pass until a profile explains the shortfall. Then either the
cause is fixed, or the expectation is amended in the design body,
which reopens the review.

Baseline, where this RFC already has it (section 2.3):

| measurement | baseline |
|---|---|
| fill-in time after the motion ends | 1.9 s, `complex-terrain` |
| worker outputs per tile | 1.6, `complex-terrain` |
| jobs visited per frame | 4346, far view of `complex-terrain` |
| GL draw calls per frame | 121, same view |
| vector CPU time per frame | about 28 ms, profiling view |
| frame rate | about 25 fps, CPU-bound, profiling view |

The foundation step adds the frame rate while tiles fill in, the
geodata worker's heap, and the GPU memory of vector content.

Expected at gate 1:

- fill-in of lines ends with the last parse;
- a terrain refinement sends no worker message for lines;
- worker outputs shrink to label content, so the main-thread time per
  output drops substantially; and
- vector CPU time per frame drops modestly, by the share of line jobs.

Expected at gate 2:

- fill-in time of all content is a small fraction of the baseline;
- every tile has exactly one worker output, and a terrain refinement
  sends no worker message;
- the frame rate while tiles fill in is close to the settled rate;
- no job is visited; vector CPU time per frame on the profiling view
  is under 4 ms;
- the frame rate on the profiling view at least doubles, and vector
  CPU time no longer bounds it;
- a still camera spends no time on placement;
- the geodata worker's heap is a small fraction of the baseline; and
- GPU memory of vector content is not above the baseline.

Expected at gate 3:

- GPU memory with drapes stays within the cache budgets; and
- the settled frame rate is unchanged by drapes.

GL draw calls are bounded by tiles times style layers from gate 2 on
and are not expected to fall. The present implementation issues few
of them: it rejects most jobs
on the CPU before they draw. The new one spends no CPU time per
feature and draws whole batches, so its draw count may exceed today's
while the frame costs far less.


## 10. Alternatives

**Keep worker heightcoding and fix its scheduling.** A queue, a higher
output limit and an immediate coarse height would shorten fill-in
several times over. The rebuild on terrain refinement, the retained
worker state and the readback would remain, and with them the guards.
The foundation step takes the part of this that survives.

**A CPU-resident height field, as in MapLibre.** Heights could then be
applied in the worker without a readback. RFC 13 section 12 rejected
building the height field on the CPU: the terrain is composed of
irregular meshes from several surfaces, and the GPU rasterizes that
composition at a cost the CPU cannot match. Geometry would still be
rebuilt on refinement.

**Drape everything.** MapLibre's choice. It removes the live line path
and costs the screen-width contract at oblique angles, where cartolina
spends most of its time.

**Draw everything live.** Fills would become heightcoded meshes,
subdivided to follow the terrain and offset to avoid depth conflicts
with it. This is the direction [backlog 67](backlog.md#backlog-67)
implied. It multiplies fill vertices by the subdivision and draws over
the terrain what the terrain render path can blend into it for the
price of a texture.

**Stencil-and-cover fills.** Rings can be filled without triangulation
by winding-number stencil passes. It saves the earcut call in the
worker and costs two passes and per-feature draws wherever fills with
data-driven colours overlap. Earcut runs once per tile off the main
thread; the saving does not justify the draw-time cost.


## 11. Hypotheses

The design rests on six assumptions that only the implementation can
confirm. Each names the gate that tests it and what the design does if
it fails.

**H1. Units one level below the vector tile give live lines adequate
heights.** This is the resolution today's heightcoding requests, so the
lines should sit on the terrain as well as they do now, including
where the drawn terrain is finer than the vector layer's finest level.
Gate 1 compares the screenshot tests and the sparse-line test case
against the present implementation. If lines visibly leave the
terrain, the parse cuts a tile's live batch into quadrant batches, two
levels deep, and each binds the units of its own quadrant.

**H2. Subdivision at most doubles the vertex count of live lines.**
Vector tiles are already densely sampled along roads and rivers; long
straight segments are rare. Gate 1 measures the growth on
`complex-terrain` and `full-terrain`. If it exceeds a factor of two,
the spacing is relaxed to four unit samples, 1/64 of the tile edge.

**H3. A placement budget of 2 ms per frame, with a 300 ms fade, hides
the lag between a camera move and the placement result.** These are
MapLibre's values. The pass visits labels in importance order, so an
unfinished run has already decided the labels that matter most. Gate 2
tests a fast pan on the profiling view. If labels visibly overlap or
blink, the budget becomes a quarter of the measured frame time, with
2 ms as its floor.

**H4. The density modes give the same selection when the pass is
interrupted and resumed.** They should, because each decision depends
only on decisions about more important labels, which a resumed pass
has already made. Gate 2 compares label sets with a still camera
against the present implementation. A mode for which this fails runs
to completion inside one slice, for its style layer only.

**H5. A drape at twice the raster tile resolution keeps a one-pixel
casing legible to the horizon.** Gate 3 checks it on a test style with
thin draped lines at a grazing camera angle. If the casing breaks up,
tiles whose texel fit is below one get a drape at four times the
raster resolution, and the memory validation of gate 3 is repeated
with that setting.

**H6. Height lookups in the vertex shader are affordable on mobile
GPUs.** A live-line vertex decodes its own height and its neighbours',
about a dozen texel reads, every frame. Desktop GPUs absorb this;
gate 1 measures GPU time on an iOS device. If the lookups
dominate there, heights move out of the per-frame path: a transform
feedback pass writes one height per vertex into a buffer of the batch
whenever its bound units change, and the draw reads that attribute.
A terrain refinement then costs one such pass on the GPU, still
without a readback, a worker message or a rebuild.
