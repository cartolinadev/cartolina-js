# Task backlog archive

Backlog entries from [backlog.md](backlog.md) that are resolved, implemented, or
closed for another reason (superseded or subsumed by another change). Entries
keep the sequential number they were assigned in the active backlog, in order
of when they were opened; numbers are not reused.

<a id="backlog-77"></a>
## 77. BUG: the tile shader specializer skips whitewash on `pop` layers

**Opened:** 2026-09-18
**Status:** resolved 2026-09-18
**Related:** `src/renderer/tile-shader-specializer.ts`,
`src/renderer/shaders/tile.frag.template.glsl`, `src/map/tile-render-rig.ts`
(`PopLayer`)

`source: 'pop'` should only name where a layer's value comes from, not
change its downstream treatment. The retired interpreter agreed: a
popped value went through the same unconditional whitewash mix as any
other source. The specializer (since `cb5dc46d`) does not — `pop` gets a
dummy `op${idx} = vec4(1.0)` and the real value is read via a separate
`popReg`/`popped` branch in the blend snippet that bypasses whitewash
entirely, so `tgtColorWhitewash` is silently ignored on `pop` layers.

Unobserved today because every `pop` layer passes `tgtColorWhitewash: 0`,
but `PopLayer`'s field isn't typed to enforce that.

Fix: assign `op${idx} = vec4(${popReg}, 1.0)` directly and drop the
`popped`/`direct` snippet split, so `pop` flows through whitewash and
blend like any other source.

**Resolution:** Pop sources now initialize the actual operand before color
whitewash and blending. The separate popped-register blend path is removed.

---

<a id="backlog-58"></a>
## 58. Request geodata heightcoding at tile/view gsd

**Opened:** 2026-08-26
**Status:** closed 2026-09-17 — RFC 13 implemented
**Related:** [rfc13-elevation-store.md](rfc13-elevation-store.md),
`src/map/geodata-heightcoding-job.ts`, `src/map/geodata-view.js`

Gate 2 requests nominal gsds so visible vector geometry settles at the
resolution the current view can use instead of refreshing every coordinate
for the life of the layer.

The natural request differs by consumer:

- **Tiled geodata:** the rendered geodata tile's nominal side in its
  reference-frame node, divided by `displaySize`.
- **Monolithic geodata:** the nominal tile side at the highest terrain LOD
  rendered in the current view, divided by 256.

Both paths are implemented. This entry stays open until RFC 13 is implemented.

Resolution: RFC 13's implementation review accepted the completed heightcoding
and ground-resolution contracts. The RFC is Implemented.

<a id="backlog-56"></a>
## 56. Migrate geodata heightcoding to the elevation store

**Opened:** 2026-08-25
**Status:** closed 2026-09-17 — RFC 13 implemented
**Related:** [rfc13-elevation-store.md](rfc13-elevation-store.md),
`src/map/geodata-builder.js`, `src/map/geodata-heightcoding-job.ts`,
`src/map/geodata-view.js`, `src/viewer/ui/control/measure.js`

Gate 2 gives tiled and monolithic rendered data the same retained worker job
and `MapGeodataView`-driven sample-set path, regardless of payload origin. The
measure tool owns its retained sample set. The former builder heightcoding
methods, global heightcoder registration, and builder-owned free-layer
rebuilds are removed. This entry stays open until RFC 13 is implemented.

Resolution: RFC 13's implementation review accepted the completed heightcoding
and ground-resolution contracts. The RFC is Implemented.

<a id="backlog-46"></a>
## 46. BUG: altitude jitter while panning over high terrain (multi-surface)

**Opened:** 2026-07-10
**Status:** closed 2026-09-16 — the navtile height queries are deleted;
the camera's heights come from the elevation store
**Related:** `nav-tiles.md` (deleted), the coverage-aware point
terrain queries entry below, the tileserver backlog entry "Navtiles on
partial-coverage tiles are served without coverage"

Panning converts the position to `float` (`map-observer.js`), so the
camera altitude re-samples `getSurfaceHeight` every frame. Any
discontinuity in the height series along the pan path shows as a
jump. Observed jumps ranged from tens to hundreds of metres.

### Causes

Both defects were in the front-to-back claim order of
`MapMeasure.getSurfaceHeight`: the first tree with a navtile, or with
geometry on the traced path, answered — regardless of sample quality.

1. **Coverage filler.** A navtile pane spans the whole tile. A front
   surface covering only part of the tile still answered queries far
   from its coverage, where the pane holds filler. The node-only
   fallback failed the same way through that node's bbox centre.
2. **Resolution flips.** A front surface without a navtile at the
   requested lod answered with one many lods finer, while a back
   surface had one at the requested lod. Which tree answered depended
   on helper-tree depth, which follows the camera — so panning
   flipped between resolutions that legitimately differ by tens of
   metres.

### Fix

`getSurfaceHeight` consults every tree and ranks navtile answers:

1. sample lod closest to the requested lod; ties prefer the coarser
   sample (coarser is smoother, finer jitters);
2. answer inside the claiming node's geometry bbox, inflated by a
   quarter of its size (`isHeightWithinNodeBounds_`) — the only
   coverage signal in pre-v6 data; failing answers are a last resort
   so single-surface maps always resolve;
3. stack order, front-most first.

Geometry-only claims go to the node-only fallback only when no tree
has a navtile answer; that path applies the same bbox test.

Verified on both probed pan paths: the series is identical from both
endpoint cameras, sampled from one navtile at the requested lod,
steps under 0.3 m. Terrain screenshots and earlier height cases
reproduce.

### Known limits

- The bbox test cannot reject filler when sparse geometry spans the
  tile (a diagonal strip, a ring): the bbox covers the tile while the
  coverage does not. Rejections are reliable; acceptances are not.
  The real signal is coverage data — see the coverage-aware entry
  below and the tileserver backlog entry.
- Surfaces model the same terrain and agree at equal lods; where a
  dataset's coarse navtiles are biased against its own finer lods,
  the query returns that bias.

<a id="backlog-37"></a>
## 37. BUG/DESIGN: coverage-aware point terrain queries

**Opened:** 2026-06-08
**Status:** closed 2026-09-16 — superseded; the queried functions are
deleted and heights come from the elevation store, which holds the
terrain the traversal draws under its coverage masks
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md),
`nav-tiles.md` (deleted),
[surface-metatile.md](surface-metatile.md)

### Symptom

`MapMeasure.getSurfaceHeight()` and `getSurfaceHeightNodeOnly()` query
the recursive path's per-surface helper trees front-to-back and used to
return the first tree that yields a navtile or metanode. That is safe
when the front surface fully owns the coordinate, but fails in two
ways:

- A sparse front surface whose tree dead-ends on structural
  (geometry-less) nodes toward the coordinate claimed the
  answer with no terrain data at all. The node-only fallback then
  produced a bbox-centre or query-coordinate height, so camera
  float-height navigation and `float`/`fix` conversion landed on
  arbitrary values (fixed 0 in the worst case).
- Partial front-surface tiles can carry data while not covering every
  point in the tile. A point query can stop on a partial front surface
  where rendering would use a lower-priority back surface for the
  visible terrain.

Affected callers include camera float-height navigation, `fix`/`float`
coordinate conversion, public terrain-height queries, hit-coordinate
conversion to `float`, and geodata draping through
`geodata.processHeights()`.

### Implemented 2026-07-10 — structural-path ownership rule

The first failure mode is fixed on
`feature/height-query-ownership`. A tree now claims the answer only
with terrain evidence at the coordinate: a usable navtile, or geometry
on the traced path (`params.sawGeometry`, set by the trace functions in
[surface-tree.js](../../src/map/surface-tree.js)). A tree whose
trace ends on structural nodes falls through to the next
surface back. A consulted tree that could not answer conclusively
(metanode or navtile texture still loading) marks the result
provisional (`res[2] = false`) so callers query again.

Two supporting changes landed with it:

- `traceHeightTile` sets `waitingForNode` only when a metanode is
  genuinely missing, so the provisional flag carries signal.
- `traceHeightTileByMap` treats a navtile as absent when its metanode
  height range is inverted or lies outside the reference frame's
  global height range; descent continues to finer valid navtiles.
  This lets the client recover when a coarse navtile's stored height
  range is corrupt, instead of returning its poisoned answer.

The failure mode is
data-independent: whenever the front surface reaches a coordinate only
through structural nodes, the old rule returned that node's bbox
centre — or, for a pre-v5 metanode whose bbox exceeds the 8000 m
sanity limit, the query coordinate's own height, landing a
zero-height float position at fixed 0.

### Implemented 2026-07-10 — lod-ranked claim with bbox test

The second failure mode (partial front-surface tiles) is mitigated by
the ranked claim in `getSurfaceHeight`: sample-lod distance to the
requested lod, then the geometry-bbox test
(`isHeightWithinNodeBounds_`), then stack order; failing answers are
a last resort. See the pan jitter entry above for causes,
verification, and the diagonal-coverage limit that keeps this entry
open.

### Direction (remaining)

The bbox test approximates a coverage signal the data should carry: a
covered-subtree flag — like watertight, but tracking coverage instead
of mesh availability — stating that the node's existing subtree
completely covers its pane. It can be stamped by the tileserver (v6
metatiles) or partly inferred client-side while the surface tree
builds: a missing child flag decides "not covered" within a level or
two, but "covered" cannot be confirmed in v4 data, which has no
watertight bit.

Point terrain queries should use a coverage-aware ownership rule that
matches the recursive terrain traversal closely enough for navigation
and draping. A likely rule is to prefer the first front-to-back surface
with a watertight owner along the coordinate path, treating
non-watertight hits as provisional. This may choose a coarser back
surface at dataset fringes, but avoids treating a partial front tile as
complete terrain.

The rule cannot require a watertight flag unconditionally. Before
metatile v6 the watertight bitplane is absent, so all client-visible
watertight checks are generally false. A v6-only rule would make point
queries fail or always fall through on older configurations. The
implementation must define fallback semantics for pre-v6 data, for
single-surface maps, and for datasets that do not yet encode watertight
coverage.

### Open questions

- Whether an ancestor watertight claim is enough to stop lower-priority
  surfaces for the coordinate, mirroring traversal deactivation.
- Whether a non-watertight front hit should be returned when no
  watertight surface exists, or only for APIs that prefer availability
  over strict ownership.
- How to distinguish "watertight information unavailable" from "known
  non-watertight" in query code without regressing pre-v6 maps.
- Whether point-query diagnostics should report the selected surface id,
  tile id, and ownership reason during regression tests.

---

<a id="backlog-53"></a>
## 53. BUG: `convertPositionViewMode` round trip drifts (obj/subj)

**Opened:** 2026-08-17
**Status:** superseded 2026-09-14
**Related:** `src/map/convert.js`, `src/map/measure.js`,
`src/inspector/input.js` (Shift+Q toggle)

### Symptom

Toggling view mode (Shift+Q, `MapConvert.convertPositionViewMode()`)
does not return to the original position after switching back. Each
`obj -> subj -> obj` round trip leaves the camera at a different spot;
repeated toggling walks the position away indefinitely.

### Evidence

Driven directly through `convertPositionViewMode()` on the
`simple-terrain` test case (starting position `obj,
-118.302348,36.560197,fix,3313.32,-133.38,-25.09,0.00,33347.92,
45.00`), each full round trip shifts the position by about 0.6 degrees
of longitude (roughly 53 km at that latitude), 100+ m of height, and
0.18 degrees of yaw. The drift is the same order of magnitude as the
position's own view distance (about 40 km here), not floating-point
noise, and compounds with every additional round trip.

**Resolution:** The `subj` view mode is gone with the old position
class; a `subj` position is refused with a warning and the Shift+Q
toggle no longer exists, so there is no round trip to drift. See
[camera.md](camera.md).

---

<a id="backlog-22"></a>
## 22. REFACTOR: pass explicit draw contexts

**Opened:** 2026-05-24
**Status:** implemented 2026-09-13

### Goal

Replace the freeze-mode `withSelectionCamera` and
`withNavigationCamera` bridge with explicit draw context parameters once
legacy camera and position reads are removed from the draw code.

### Target shape

Draw code should receive the context it needs instead of installing it
by mutating `map.position`, `MapCamera`, `Renderer.camera`, and renderer
camera mirrors. A frame should make the two roles explicit:

- `view`: the camera and position used to render the final image.
- `selection`: the camera and position used for tile selection, culling,
  depth sampling, and scale-dependent vertical exaggeration.

Freeze mode then becomes a context choice:

```ts
const view = map.navigationContext();
const selection = freeze.active ? freeze.selectionContext() : view;

drawFrame({ view, selection });
```

Final terrain and geodata rendering must preserve the existing hybrid
semantics: draw from `view`, but derive vertical exaggeration from
`selection`.

**Resolution:** The renderer camera is gone. `MapCamera.geometry`
carries the matrices and frustum planes, tile selection reads
`Map.selectionCamera` directly, draw sites read `renderer.mapCamera`,
and `withNavigationCamera` and the renderer position mirrors are
deleted. `Map.withSelectionCamera` remains as the scope of the two
passes drawn from the frozen clone, the elevation pass and the frustum
capture; see the 2026-09-13 session-log entry.

---

<a id="backlog-64"></a>
## 64. Shift geodata de-quantization from the builders to the parse boundary

**Opened:** 2026-09-05
**Status:** implemented 2026-09-11
**Related:** `src/map/geodata-processor/worker-main.js`,
`src/map/geodata-processor/worker-heightcoding.ts`, the `worker-*`
geometry builders

Delivered geodata carries each coordinate as a quantized integer against
a group's bbox and resolution. The geometry builders de-quantize every
vertex themselves, multiplying by `forceScale` (bbox extent over
resolution) as they read it, once per style layer the group passes
through. Client heightcoding then works the other way: `rebuild`
requantizes its physical positions into that integer form so the same
builders can de-quantize them again.

Decode the delivered format once, at parse, into physical coordinates,
and let the builders and the heightcoding rebuild work in physical
throughout. Nothing downstream then depends on the quantized transport,
which is what the move to MVT needs: when the delivered format changes,
only the parse step changes with it.

The relocation lives in the shared geometry path, so it touches legacy
rendering and must preserve the builders' other coordinate modes exactly
— the `forceOrigin`/`tileX` origin subtraction, the `geocent` surface
normals, and the `forceScale2` inverse the polygon extrusion uses.
Heightcoding stops requantizing, so its geometry gains sub-coordinate
precision and the rebuild drops the round-trip it does today. The change
is memory-neutral; its gains are the removed round-trip and confining the
format to one place. Legacy output stays identical; heightcoding output
changes sub-coordinate, so a physical-level comparison and screenshots
check it rather than byte invariance.

**Resolution:** `worker-geodata.ts` decodes a delivered document once, at
the worker entry: a version 1 group's coordinates become physical offsets
from its `bbox` corner and `resolution` is dropped. The builders lost
their `forceScale` multiplication and the polygon extrusion its
`forceScale2` inverse, and the never-enabled `forceOrigin`/`tileX`
mode is gone; the `geocent` normals are untouched. The heightcoding rebuild writes offsets directly, so
nothing on the client quantizes any more. MVT decodes into the planar
form and goes through the same entry.

<a id="backlog-62"></a>
## 62. Store heightcoding: unbounded publications, desktop-sized caches

**Opened:** 2026-09-03
**Status:** resolved 2026-09-09 — publication cap and canvas-scaled cache
budgets
**Related:** `src/map/elevation-store.ts`,
`src/map/geodata-heightcoding-job.ts`,
`src/map/geodata-processor/worker-heightcoding.ts`, `src/map/geodata.js`

Store heightcoding republishes every retained job on its own, with no
bound on the publications in flight, and the three cache budgets are one
desktop default whatever the canvas. On a small canvas whose GPU cache
cannot hold a coarse, label-heavy view, a zoom-out turns eviction into
republication and the page holds more memory than the device affords.

Client heightcoding retains three heap objects and 52 bytes of typed
array per geodata coordinate, plus the worker's copy of the parsed
payload. `MapGeodata.onLoaded` charges the cache entry the delivered
payload byte length and nothing else, so the cache stays inside its
budget while the process holds several times that. The cost follows a
tile's coordinate count rather than its delivered size, and a tile
carries more features the coarser it is, which is why a zoom-out is the
trigger.

**Update 2026-09-05.** The worker's retained parsed geometry — a separate
array per coordinate, kept so a later height could rebuild the tile — is
gone. The worker retains the store positions and each group's feature
topology and properties and rebuilds the geometry on demand, with
bit-identical output. What
remains is the main-thread half — a `Sample` and a `UnitRef` object per
coordinate — to pack into typed arrays.

**Update 2026-09-05 (packing landed).** The main-thread half
is packed. A sample set now carries parallel `sampleHeight`/`sampleGsd`
`Float32Array`s and a store-private reference table (unit key and
generation, plus a node table and node-SRS coordinates for geographic
sets) in place of a `Sample` and a `UnitRef` object per coordinate.
`sameTile` is removed (the ladder walk compares `unit.key`); every gsd is
rounded to `Float32` so a stored gsd equals one re-derived on the next
scan. `updateTerrainSamples` fills `sampleHeight` (NaN where uncovered)
and `sampleGsd`; the callers `geodata-heightcoding-job.ts` and
`measure.js` are updated. Per covered coordinate the main-thread retained
state falls from two objects with nested arrays to ~28 B of typed array,
off the V8 heap.

The entry stays open.

The worker geometry reduction (`69ea6929`), main-thread sample packing
(`c389189a`), and settled-job disposal (`ad59a39f`) remove real retained
state. Investigation continues on lifetime and peak allocation in the
geodata processing and rendering path shared by both heightcoding modes.

**Update 2026-09-07 (evicted geodata jobs).** GPU-cache eviction destroyed
the WebGL resources of a geodata render group but left its JavaScript jobs,
geometry table, and pending subjob attached. `MapGeodataView` could also keep
the evicted group as `currentGpuGroup`. None of those fields has a role after
destruction. Clearing them and dropping the obsolete view reference closes a
shared-path retention defect. It does not account for the additional render
commands produced by store heightcoding and does not resolve #62 by itself.

**Update 2026-09-08 (worker command packing).** The worker's reusable message
array kept every source command buffer reachable after producing the packed
result: packing reset only its active length. The optimizer also copied merged
geometry through two module-level 16 MB scratch buffers which grew with the
largest batch and never shrank. Packing now clears each consumed array slot and
copies source geometry directly into the required merged buffer. This removes
a shared legacy/store retention path, two permanent high-water buffers, and one
copy of every merged vertex stream. Store still republishes complete geometry
as heights arrive, so this reduces its amplification but does not establish or
close the remaining cumulative failure in #62.

**Update 2026-09-08 (merged-source lifetime).** The optimizer kept each
absorbed command buffer alive until the final packet had been allocated and
filled, although its bytes had already been copied into the merged command.
It now clears an absorbed command as soon as that copy completes. This reduces
the overlap between source, merged, and final buffers in the geodata worker. It
does not change how much render data is produced and does not close #62.

**Update 2026-09-09 (memory budget).** Four facts follow from the code:

- A label render job is charged nothing to the GPU cache: the
  single-buffer paths of `addIconJob` and `addLineLabelJob` add no size,
  so tens of thousands of label jobs and their feature property objects
  sit outside the cache's budget.
- The surface and geodata tile trees are never pruned. A tile is removed
  only when its metatile stops listing it (`isMetanodeReady`), so the
  trees grow with the ground visited for the life of the map.
- On iOS, WebGL resources are accounted to the page process, which the
  system kills at a fixed memory limit. The default budgets
  (`mapGPUCache` 600, `mapCache` 256, `mapElevationStoreGPUCache` 192)
  plus the uncharged geodata state are sized for a desktop, whatever the
  canvas. `mapMobileDetailDegradation` defaults to 0, so mobile mode
  scales none of them.
- Store mode's publication path has no concurrency bound. Legacy parses
  one tile at a time (`MapGeodataProcessor.busy`); in store mode every
  retained job may have a publication in flight, and the main thread
  drains them under `mapMaxGeodataProcessingTime` per frame, so command
  buffers queue in `processingTasks2` and the frame rate falls during
  coarse pans.

**Update 2026-09-09 (bounded publications).** Store heightcoding now has
the backpressure legacy has. A geodata worker admits at most
`mapGeodataMaxPublications` outstanding store publications (height
updates and retained rebuilds); a job whose request is refused sends
nothing and the tile retries from its next draw, as a legacy tile
retries while `MapGeodataProcessor.busy` is set. The slot is returned
when the output commits or when it can no longer commit (the job's view
changes or the job is disposed). This bounds the command buffers queued
on the main thread to the cap; the budgets are the next step.

**Update 2026-09-09 (budgets from the canvas).** The three cache keys
(`mapGPUCache`, `mapCache`, `mapElevationStoreGPUCache`) are now the
budget for a FullHD canvas at pixel ratio 1. `Map.cacheBudgets` scales
them by the canvas area at the resolution the map renders tiles at,
floors them at 150 / 64 / 48 MB, and caps the scale at
`mapCacheScaleMax` (default 2). The rendered resolution is the CSS
resolution raised by `dpr ^ (mapPixelRatioUse / 2)`
(`Map.pixelRatioScale`, default exponent 0.5), and the texel fit uses
the same factor, so a canvas that asks for finer tiles also holds more
of them. The two runtime caches follow a canvas resize; the store's
budget is fixed when the store is built. Mobile mode
(`mapMobileMode`, `mapMobileModeAutodect`, `mapMobileDetailDegradation`,
`platform.isMobile`) is removed: it scaled two caches by a factor
nobody set.

**Resolution.** Two changes close the entry. A geodata worker admits at
most `mapGeodataMaxPublications` outstanding store publications
(`c9c13ac1`), which bounds the republication a small GPU cache provokes.
The three cache budgets are the FullHD baseline scaled by the canvas
area at the rendered resolution, floored and capped, with
`mapPixelRatioUse` setting that resolution (`ea9db245`), which keeps the
page process's memory in proportion to the screen it renders for. Left
open as backlog 66: the frame rate at small budgets, where eviction and
republication on coarse pans keep the map slow.

<a id="backlog-29"></a>
## 29. REFACTOR: drop metatile format versions 1–3

**Opened:** 2026-05-27
**Status:** resolved 2026-08-16 — the parser now rejects anything outside
versions 4–6

### Goal

Remove all client-side code paths that exist only to handle metatile
format versions 1, 2, and 3.

### Rationale

The public regression configurations use version 6. The v1–v3 code paths
carry meaningful complexity:

- Quantized physical extent decoding in
  `MapMetanode.prototype.parseMetanode()` —
  [src/map/metanode.js](../../src/map/metanode.js)
- Aliasing `minZ`/`maxZ` to the int16 navSRS `minHeight`/`maxHeight`
  instead of reading explicit float32 SDS values
- `MapSurfaceTree.prototype.updateNodeHeightExtents()` in
  [src/map/surface-tree.js](../../src/map/surface-tree.js)
  — propagates the height range from navtile-flagged ancestors to
  children for culling box construction; guarded by
  `node.metatile.useVersion < 4` and never fires against v4+ data
- The `mapForceMetatileV3` config flag, which forces `useVersion = 3`
  as an escape hatch for debugging the v4/v5 culling path; no longer
  needed once v3 is gone
- Credit-block parsing differences between v1 and v2+ (separate
  `creditCount`/`creditSize` fields in v1)
- `nodeSize` header field in v1 (used to skip unknown node formats)

### What to delete

- The `if (version < 4)` alias in `parseMetanode()` that sets
  `this.minZ = this.minHeight` (v1–v3 had no explicit float32 SDS
  heights, so `minZ`/`maxZ` were aliased from the navSRS int16 range;
  v4+ stores them separately) —
  [src/map/metanode.js:211](../../src/map/metanode.js)
- `MapSurfaceTree.prototype.updateNodeHeightExtents()` and all its
  call sites in the legacy and typed traversals — this propagation
  exists only because the alias above produces unreliable height ranges
  for pre-v4 tiles and children need to inherit from the nearest
  navtile-flagged ancestor —
  [src/map/surface-tree.js:157](../../src/map/surface-tree.js)
- The `mapForceMetatileV3` config key, its setter/getter in `map.js`,
  and the `useVersion` override logic in `MapMetatile`
- The v1-specific credit-block parsing path (`creditCount`/`creditSize`
  pre-header fields)
- The v1 `nodeSize` header field handler

**Do not delete** the `if (version < 5)` quantized-extents branch in
`parseMetanode()`. Despite the name, that branch fires for v1 through
v4: v4 tiles still carry the packed `geomExtents` bytes in the stream;
v5 is the format version that removes them. The bbox decoded from those
bytes is still used for culling on v4 tiles. Deleting that branch would
misalign the stream reader and corrupt all subsequent field reads for
v4 metatiles.

### Precondition

Verify that every style and mapConfig in the public regression suite points
at a tileserver that produces a supported metatile version. The metatile
version is readable from the first two bytes after the `MT` magic: `uint16
LE` at offset 2.

**Resolution:** the parser now rejects any version outside 4–6. The
pre-v4 branches took their surrounding version guards with them, which
in turn collapsed the culling, texel-size, bbox-drawing, and
height-range propagation paths those guards selected, plus the four
config keys that only tuned pre-v4 behaviour. The precondition holds
for the public test map configs: every surface and glue in
[test/urls.json](../../test/urls.json) serves v6.

---

<a id="backlog-35"></a>
## 35. PERF: discard-free tile color shader for watertight tiles

**Opened:** 2026-06-06
**Status:** resolved 2026-06-06 — two color programs; the discard-free
one is selected for unmasked tiles, the discarding one (with the
coverage-mask and quadrant-clip `discard`) for tiles carrying a mask.
Clock-matched A/B on `simple.json` at 2560×1353, `dpr=1`: settled GPU
15.58 ms → 11.05 ms (~29%). Pixel parity on `simple`/`complex`/`full`;
the discarding program is selected and the seam composites on the
benatky multi-surface scene. See the session log.
**Related:** [tile-render-rig-profiling.md](tile-render-rig-profiling.md),
[gpu-subsystem.md](gpu-subsystem.md)

### Motivation

The tile color shader (`tile.frag.glsl`) contains `discard` in two
places: the coverage-mask test (`uMaskEnabled`) and the quadrant clip
(`applyTileClip`, `shaders/includes/tile-clip.inc.glsl`). Any reachable
`discard` makes
the driver defer the depth test and, on the Intel iGPU measured, also
defeats the MSAA fast-clear / compression path on the multisampled
canvas.

Measured on `simple.json` at 2560×1353 (see the profiling doc): removing
both `discard` sites drops the settled frame from ~15.6 ms to ~11.05 ms
at `dpr=1` — about 29% — and as a side effect makes MSAA nearly free
(its standalone cost is ~0.9 ms; the ~4.5 ms is a discard×MSAA
interaction term, not early-Z, since the near-nadir view has no
occlusion to reject). This is the single largest recoverable win found
and needs no shader rewrite.

### Proposed change

Split the tile color shader into two compiled programs by whether they
keep the `discard`:

- the **tile color shader** — discard-free, used for fully-covered
  tiles (watertight, unclipped, unmasked). This is the common case: it
  is exactly the traversal's watertight fast-path set.
- the **masked/clipped variant** — keeps the `discard` for the coverage
  mask and the quadrant clip, used only for tiles that actually need
  masking or clipping (LOD-boundary quadrant trims, non-watertight
  surfaces).

Select per draw on whether the tile needs the coverage mask or the
quadrant clip. Output is pixel-identical for fully-covered tiles
(verified), because the mask and clip remove nothing there;
`uMaskEnabled` disappears from the discard-free shader.

Maintain the second program only for passes that render into the
multisampled canvas and are fill-heavy — the color pass. The
depth/footprint passes render to single-sample targets (`RGBA8UI`
hitmap; see [render-targets.md](render-targets.md)), so the discard×MSAA
mechanism does not apply there and they need no second program for this
reason.

This is conceptually inside the `split tile rendering execution` entry
above (the executor would own program selection), but it is small and
high-value enough to land on its own first; the executor split should
then preserve it.

### Acceptance

- Discard-free shader selected for fully-covered (watertight, unclipped,
  unmasked) tiles; the masked/clipped variant retained for tiles that
  need masking or clipping.
- Pixel parity on `simple`, `complex`, `full`, and a non-watertight /
  masked case (where the masked/clipped variant must still discard).
- GPU frame cost on `simple.json` at 2560×1353 drops to ~11 ms range
  (`mapProfileGpu=1`). Note the iGPU clock-drift caveat in the profiling
  doc: compare clock-matched, not single readings.

### Resolution

`tile.frag.glsl` guards both `discard` sites (the `uMaskEnabled` test
and the `applyTileClip` include and call) behind `#ifdef TILE_DISCARD`,
so the default compile contains no `discard`. `GpuProgram` gained a
`defines: string[]` constructor parameter that injects `#define` lines
after the `#version` directive — the GLSL-ES-3.00-correct form of the
raw-string `#define` prepend the legacy GLSL 1.00 path uses in
`init.js`. `Renderer.programTile()` builds the discard-free program and
`Renderer.programTileDiscarding()` the `TILE_DISCARD` variant, sharing
`buildTileColorProgram`. `TileRenderRig.draw()` selects per draw:
`(maskTexture || tile.splitMask) ? programTileDiscarding() :
programTile()`, and sets `uClip`/`uMask` only on the discarding branch.
`splitMask` is the legacy `surface-tree.js` quadrant clip; that term
routes legacy clipped tiles to the discarding program and is removed
with the legacy traversal, leaving a plain `maskTexture` check.
`drawDepth()`/`footprint()` are unchanged (single-sample targets).

**Update 2026-06-08:** the legacy-traversal removal (rfc03-draw-traversal
step 8) landed. `splitMask`, the `uClip` set, the `applyTileClip`
quadrant clip, and `tile-clip.inc.glsl` are gone; `TileRenderRig.draw()`
now selects on `!!maskTexture`, and the discarding program's only
`discard` is the `uMaskEnabled` coverage test.

<a id="backlog-34"></a>
## 34. PERF: draw-traversal — empty-quadrant fold

**Opened:** 2026-06-04
**Status:** resolved 2026-06-05 — implemented via the gap/empty coverage
split; on `simple.json` `recursive` now matches `legacy` exactly (mask
draws 50→0, framebuffer switches 100→0, drawn tiles 193→170, GPU
parity). See the §2.1 post-implementation note and the session log.
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md)

**Update 2026-06-04:** deferred-rectangle coverage has landed (see the
session log and the §5.1 post-implementation note). It carries the
rectangular (watertight/LOD-hierarchy) coverage as a CPU rectangle list
and rasterizes only on consumption, which moved the per-level fill/blit
of that part off the GPU. Measured residual on `simple.json` (cadence
3): framebuffer switches 128→100, mask draws 65→50 — a modest standalone
win. (It does not improve precision and does not remove LINEAR sampling,
which is for footprint coverage; an earlier note claimed otherwise and
is corrected.) The remaining churn is the `materialize` bind at each
node drawing masked fallback coverage over an all-watertight-or-culled
subtree — exactly the culling-induced consumers this fold removes, which
on this data subsumes the rectangle gain and also drops the cadence
overdraw. The fold is the next step; the rectangle representation's own
lasting value is the gap/loading case (framebuffer switches at
non-rendering propagation nodes, which the fold cannot remove) and as
the substrate for a later analytic in-shader test.

### Goal

Stop the recursive terrain traversal from materializing mask coverage
for frustum-culled quadrants, so a fully-loaded frame issues no
footprint, fill, blit, or node-mask clear, and the mask render-target
churn drops to the legacy level at rest.

### Measured cost

Profiled on `simple.json` (single surface, no textures or labels,
melown2015, prod v6 mapproxy backend, 1280x800, scene settled, one
forced redraw per frame). Per-frame medians, GL commands counted by
patching the WebGL2 context, GPU time from
`EXT_disjoint_timer_query_webgl2`:

| metric | recursive cad3 | recursive fitonly | legacy topdown | legacy fitonly |
|---|---|---|---|---|
| gpuMs | 12.1 | 12.5 | 9.0 | 8.7 |
| drawCalls | 259 | 250 | 171 | 171 |
| maskDraws | 65 | 79 | 0 | 0 |
| fbSwitch | 128 | 150 | 0 | 0 |
| clear | 52 | 55 | 1 | 1 |
| drawnTiles | 193 | 170 | 170 | 170 |

Recursive runs ~35-45% slower on the GPU than legacy at rest (+3.5 ms,
well above the ~0.7-1.5 ms run-to-run spread). Both pipelines produce a
pixel-equivalent image, so the gap is pure overhead. Legacy topdown and
fitonly converge to the same 170-tile frontier once loaded, so the
RFC's "mask turns topdown into fill-the-gaps" GPU saving does not exist
at rest — topdown does not overdraw ancestors there.

The mask operations were counted directly by wrapping the four
`DrawTraversalMaskPool` methods. In fitonly: `addFootprint` 0,
`fillNodeQuadrants` 28.6, `blitChildToParent` 58.3, `clearNode` 59.4
per frame. Footprint rasterization is already zero — every drawn tile is
watertight (metatile v6; the whole fit frontier L1-L14 reads watertight)
and returns before `addFootprint` in
[draw-traversal.ts](../../src/map/draw-traversal.ts). The residual
cost is fill and blit quads plus their clears.

### Root cause

A node propagates watertight coverage with no mask only when all four
child quadrants come back watertight
([draw-traversal.ts:203](../../src/map/draw-traversal.ts)). Because
every tile here is watertight and loaded, the only way a quadrant fails
to return watertight is frustum culling: a culled quadrant is dropped in
`collectChildActive` and never recursed, so its parent sees fewer than
four watertight children and must materialize the coverage —
`clearNode`, `fillNodeQuadrants` for the quadrants it does have — and
then returns `partial`. That `partial` poisons the whole ancestor chain
to the root: each parent of a partial node runs a `blitChildToParent`
and a clear. One culled quadrant near the frontier creates a fill plus
a blit at every level above it.

The regions a coarse fallback tile would fill at those partial nodes are
exactly the culled quadrants, which are off-screen. So in the
fully-loaded state both the mask bookkeeping and any fallback draw it
supports work on geometry that is not on screen.

### Design

Two parts. The data-model change is the **gap/empty split**; the
optimization it enables is the **empty-quadrant fold**.

The current `CoverageResult` kind `'none'` conflates two cases: a node
with an on-screen region nothing covered (waiting for data), and a node
whose descendants are all culled (no on-screen area at all). A node
passing its own bbox visibility does not imply its descendants are
visible, so a recursed subtree can legitimately have no on-screen area.
Split `'none'` into:

```ts
type CoverageResult =
    | { kind: 'watertight' }  // on-screen cell solid; analytic, no mask
    | { kind: 'partial' }     // on-screen cell covered via a mask to blit
    | { kind: 'gap' }         // on-screen area not covered — waiting for data
    | { kind: 'empty' };      // no on-screen area — nothing to cover
```

`'gap'` means "waiting for data": an unready child metatile, a child
whose metanode is loaded but whose rig is not ready, or a leaf that
could not draw. It is transient and absent from a fully-loaded frame.
`'empty'` means no on-screen area, produced both by a culled quadrant in
`collectChildActive` and by a recursed subtree whose quadrants are all
empty. `collectChildActive` reports the dropped-quadrant reason —
culled child metanode present but off-screen gives `'empty'`; child
present but unready, metatile unloaded, or `!hasChild` on-screen gives
`'gap'` (an unready child has no metanode to bbox-test, so it is treated
as `'gap'`, which keeps the win to the steady state where it belongs).

The fold is then a one-line widening of the early-out: a node returns
`'watertight'` when every quadrant is `'watertight'` or `'empty'` (none
`'partial'`, none `'gap'`). Track the empty quadrants in a
`notRequiredMask` next to the existing `watertightChildMask`:

```ts
if ((watertightChildMask | notRequiredMask) === AllQuadrantsMask)
    return CoverageWatertight;
```

A node whose only missing quadrants are culled passes watertight up
untouched — no clear, no fill, no blit. In a fully-loaded frame the
whole visible tree collapses to watertight and the mask machinery goes
silent. The cadence fallback draws also stop, because the early-out
fires before the render loop. The mask still activates wherever a finer
tile is genuinely loading, which is its purpose, so the progressive-load
behavior and the multi-surface seam compositing are unchanged.

`'partial'` deliberately covers both "fully covered, held in a mask" and
"covered with holes": the mask itself carries the hole pattern, a
consumer reads it and fills only the uncovered texels, and both are
blitted identically. The traversal never needs a per-subtree
"fully converged" signal, so the conflation costs nothing.

### Verification plan

The premise that every steady-state partial is culling-caused is forced
by the verified facts (frontier 100% watertight, scene settled), but the
payoff must be measured:

1. Re-run the mask-op counter on settled `simple-terrain`; expect
   `fillNodeQuadrants`, `blitChildToParent`, `clearNode` near zero and
   `addFootprint` still zero.
2. Re-run the GL/GPU profiler; expect `recursive-cadence3` GPU to fall
   from ~12 ms toward the ~9 ms legacy floor.
3. Screenshot mid-load to confirm the mask still fills genuine gaps (no
   transient holes at partially-loaded boundaries) and at rest to
   confirm pixel parity with today.
4. Re-check `complex-terrain` and `full-terrain`, which have real
   non-watertight boundary tiles, to confirm footprints still fire where
   they should.

The profiling harness and probes live under the gitignored `tmp/perf/`.

---

<a id="backlog-33"></a>
## 33. BUG: superelevation — debug bbox heights baked at stale zoom

**Opened:** 2026-05-31
**Status:** fixed 2026-05-31 (per-node factor invalidation); verified in
browser — all drawn LOD-15 tiles match the reload bake after a zoom-in
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md)

### Symptom

With vertical exaggeration active, `Shift+B` debug boxes for high-LOD
tiles (e.g. LOD 15 on `simple.json` over the Himalayas) levitate above
the terrain: correct geographic position, height too high. Reproduced
on `mapTerrainTraversal=recursive` with `mapFallbackCadence=3`.
`mapFallbackCadence=1` and `mapTerrainTraversal=legacy` do not show it.
Reloading at the same camera position renders the same tiles' boxes
correctly.

### Reproduction

URL:
`http://localhost:8080/demos/map/?style=styles/simple.json&pos=obj,88.146972,27.703191,fix,8433.73,-205.24,2.81,0.00,13252.77,30.00&mapExposeFpsToWindow=1&mapTerrainTraversal=recursive&mapFallbackCadence=3`

Enable `Shift+B`, zoom all the way in, tilt to a high oblique angle.
LOD-15 boxes float. Ctrl-R at the same position, `Shift+B` again: boxes
are correct.

### Root cause

The vertical-exaggeration scale factor depends on the camera view
extent (zoom): `getVeScaleFactor` reads `position.pos[8]` and runs it
through `currentScaleDenominator` —
[src/renderer/renderer.ts:1657](../../src/renderer/renderer.ts).

The terrain surface applies exaggeration on the GPU every frame at the
live position, so it always matches the current zoom. The cull box and
debug box use `bbox2`, whose exaggerated `minZ`/`maxZ` are baked in
`MapSurfaceTile.isMetanodeReady` only when
`tile.seCounter != renderer.seCounter` —
[src/map/surface-tile.js:341](../../src/map/surface-tile.js).
`seCounter` advances only on exaggeration *configuration* changes
(enable/disable, ramp setup), never on zoom. So once a node syncs to the
current `seCounter` generation, its baked SE height is not refreshed as
the zoom-dependent factor changes.

Measured on `15/12202/6878` after a zoom-in vs. a fresh reload at the
same position: navigated bake `minZ/maxZ = 6400/8343 × 1.407`, reload
`× 1.30`. Both carry the height ramp (×1.3); the navigated one carries
an extra ×1.082 scale factor. In ECEF every corner is shifted ~686 m
radially (along the disk normal) — a uniform height exaggeration, not a
different box.

The specific traversal/cadence conditions under which it is observed are
in **Symptom**; the reason that axis matters was not established and is
not needed for the fix.

### Wider risk

`bbox2` is the v4+ frustum cull volume —
[src/map/surface-tile.js:646](../../src/map/surface-tile.js),
`pointsVisible(node.bbox2, …)`. A stale-baked `bbox2` mis-sizes culling
against an exaggeration that no longer matches the live surface, so this
is not only a debug-overlay artifact.

### Fix (implemented, verified)

Per-node factor invalidation in `MapSurfaceTile.isMetanodeReady`
([surface-tile.js:341](../../src/map/surface-tile.js)): each
metanode records the scale factor it was baked at (`veBakedFactor`); the
gate now also fires when `getVeScaleFactor(this.map.position)` differs
from it, rebaking `minZ`/`maxZ` and `bbox2` at the current factor. The
comparison uses the same position the bake uses, so there is no desync.
A still camera produces an identical factor (zero rebakes); during a
zoom each traversed node rebakes, which is the behaviour we want. With
no scale ramp the factor stays 1.0 and nothing fires.

An earlier attempt drove this from `MapDraw.initFrame`, bumping
`seCounter` when the per-frame factor changed. It was reverted in favour
of the per-node check, which is correct by construction: it samples the
factor at the bake site and re-checks on every traversal, with no
dependence on a global counter staying in step. The reason the
`initFrame` approach did not hold up was not pinned down and is not
needed now.

Verified in browser: after a zoom-in on `recursive` + `cadence=3`, all
86 drawn LOD-15 tiles match their reload bake (`veBakedFactor = 1`,
deviation 0), and the boxes sit on the terrain.

---

<a id="backlog-28"></a>
## 28. BUG: draw-traversal — mask fails for internal-texture surfaces

**Opened:** 2026-05-27
**Status:** resolved 2026-05-28 — `rt.externalUVs` and `rt.internalUVs`
made data-based in `TileRenderRig`; benatky regression confirmed clean
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md);
[27. BUG: draw-traversal — black flashes when zooming into city
surface](#backlog-27)
and
[26. BUG: draw-traversal — aborted descents at very high
LODs](#backlog-26)
are confirmed manifestations of the same root cause

### User report (verbatim)

> The 2 bugs (which are possibly a manifestation of a single bug) have
> nothing to do with the combined traversal of multiple surfaces. They
> are well manifested even for a single surface scene, and they were
> introduced by the very first — single surface — recursive traversal
> implementation, 60e825aa (the previous commit, using the legacy path,
> does not demonstrate either problem).
>
> [URL] clearly shows issues with coarser loads seeping into the finer
> lods, which should cause all of their pixels to be discarded (Shift+B
> L I will show you lods and indices of the tiles where this problem
> happens). This is what the bug report described as "aborted descent",
> the problem is different — the coarser load pixels are clearly not
> prevented from rendering.
>
> The black flash problem is real but more difficult to reproduce, it
> requires moving the map around and you will not likely capture it
> empirically.
>
> The problem was not caught during regression testing of the commit
> because it does not manifest itself on the tileserver-based surfaces.
> The legacy benatky surface, served by vts-vtsd, is well formed and
> needs to be supported, however. The problem has its root in some of
> its specifics: the surface carries internal textures, does not carry
> normal maps. My first guess was that it did not carry external
> textures, which would effectively prevent the recursive traversal
> mask algorithm from functioning. But that should not be the case, to
> my knowledge: the surface does have external textures in its meshes.

### Reproduction

URL:
```
http://localhost:8080/demos/map/?mapConfig=https://cdn.tspl.re/store/stage.melown2015/tilesets/benatky-nad-jizerou2015/mapConfig.json&pos=obj,14.822899,50.291139,fix,284.04,-264.65,-90.00,0.00,29.63,30.00
```

Enable `Shift+B L I` (bbox / LOD / id overlay) to see the LODs and
tile indices where coarser tiles seep into finer-LOD areas.

---

<a id="backlog-27"></a>
## 27. BUG: draw-traversal — black flashes when zooming into city surface

**Opened:** 2026-05-27
**Status:** resolved 2026-05-28 — confirmed manifestation of mask bug;
resolved by same fix
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md)

### User report (verbatim)

> Black flashes when zooming quickly into the city (benatky) surface.
> This should not be happening, because there is always a fallback tile
> ready — if nothing else, then the back large back surface tile which
> should show when backtracking.

### Reproduction

URL:
`http://localhost:8080/demos/map/?mapConfig=https://cdn.tspl.re/store/tests/benatky/mapConfig.json&pos=obj,14.825888,50.288190,fix,0.00,-275.37,-90.00,0.00,395.06,30.00&mapExposeFpsToWindow=1&mapTerrainTraversal=recursive`

Steps: load the URL, then zoom in/out quickly over the city center.
Brief black frames appear where the city tileset overlaps the global
DEM (`topoearth-copernicus-dem-glo30` + `benatky-nad-jizerou2015`).

---

<a id="backlog-26"></a>
## 26. BUG: draw-traversal — aborted descents at very high LODs

**Opened:** 2026-05-27
**Status:** resolved 2026-05-28 — confirmed manifestation of mask bug;
resolved by same fix
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md)

### User report (verbatim)

> Aborted descents, SSE evaluation failures, or other reasons why
> coarser tiles display, this happens on very high LODs. Here is an
> URL and a partial screenshot (with Shift+B L I)

Screenshot in the original report shows tile boundaries at LOD 19–21
with patches of coarser tiles where finer tiles should be present.

### Reproduction

URL:
`http://localhost:8080/demos/map/?mapConfig=https://cdn.tspl.re/store/tests/benatky/mapConfig.json&pos=obj,14.825888,50.288190,fix,0.00,-275.37,-90.00,0.00,395.06,30.00&mapExposeFpsToWindow=1&mapTerrainTraversal=recursive`

Enable diagnostics with `Shift+B L I` (bbox / LOD / id overlay) and
inspect high-LOD tiles over the city.

---

<a id="backlog-25"></a>
## 25. BUG: draw-traversal phase 2 — front surface overlaps back surface on +x/+y edges

**Opened:** 2026-05-27
**Status:** resolved 2026-05-28 — mask filter switched to LINEAR
**Related:** [rfc03-draw-traversal.md](rfc03-draw-traversal.md) phase 2

### User report (verbatim)

> There seems to be some off-by-one or some other mask registration
> error - the city surface visibly overlaps over the back surface on
> the east (positive x) and south (positive y) sides of the rectangle
> it covers. Perhaps masks are shifted or not treated fully.

> There is not mesh overlap inherent to VTS file format, that is total
> BS, please do not optimize around this faulty assumption. Additionally,
> issue 4 is clearly asymmetric.

### Diagnosis

Not an off-by-one error in mask registration. The cause is a producer
/ consumer LOD distance combined with `NEAREST` mask sampling. On
`legacy-benatky` the city tileset reaches LOD 22 while the back
surface reaches its natural leaf at LOD 15. The mask is written by
the city tile at its native 256-wide resolution and read by the back
surface after seven half-quadrant blit-downscales, leaving roughly
two texels of original information — a boundary uncertainty of up to
half a tile. With `NEAREST` sampling the binary boundary snaps to
texel centres of the consumer-scale mask, producing the observed
overlaps on +x/+y and matching gaps on -x/-y. The +x/+y bias is the
sampling direction of the corresponding texel-centre rounding under
the blit; -x/-y land the other way.

### Fix

Mask textures now use `LINEAR` filtering
(`DrawTraversalMaskPool.createMask`); the per-type filter override in
`GpuTexture.Type.Mask` was removed so the caller's `'linear'`
argument is honoured. The tile shader compares the sampled coverage
against configurable `mapTraversalMaskThreshold`, default `0.65`, to
keep a narrow fallback overlap band at mask edges. See phase 2
post-implementation notes in [rfc03-draw-traversal.md](rfc03-draw-traversal.md)
for the full explanation and the discard-threshold tuning knob.

---

<a id="backlog-30"></a>
## 30. BUG: TileRenderRig — internal texture missing from layer stack

**Opened:** 2026-05-28
**Status:** resolved 2026-05-28 — `draw-tiles.js` now refuses to build a
new rig while `surfaceMesh.submeshesKilled` or `loadState !== 2`
**Related:** [rendering-architecture.md](rendering-architecture.md)

### Diagnosis

`MapMesh.killSubmeshes` (CPU resource-cache eviction) nulls every
submesh's per-vertex data (`internalUVs`, `externalUVs`, `vertices`,
…) via `MapSubmesh.kill`, but leaves the `submeshes` array length
intact (the `this.submeshes = []` line is commented out). If the
resource cache evicted the mesh before any `TileRenderRig` had been
built for the tile, the next draw pass found `submeshes.length > 0`
and constructed a rig whose constructor read
`!!this.submesh.internalUVs` as `false`. The internal-texture
overlay in `buildLayerStack` was then skipped, and the rig — which
is cached on `tile.tileRenderRig[i]` for the lifetime of the tile —
permanently rendered only the drab constant background layer.

This matched every reported symptom: non-determinism (depends on
whether eviction landed between mesh load and first draw),
clustering (cache evictions are bulk and proximity-correlated), no
internal-texture request in the network panel, persistence until
the rig was rebuilt, and presence in both `legacy` and `recursive`
traversal modes (the bug was in rig construction, not traversal).

### Fix

In `draw-tiles.js`, hoist a `cpuReady` local (`meshReady &&
!submeshesKilled`) and gate rig CONSTRUCTION on it. The existing
husk pattern in `killSubmeshes` (array length preserved, per-submesh
fields nulled) is intentional — it lets existing rigs keep drawing
from `gpuSubmeshes` during a CPU-only eviction window. Rig
DRAWING continues to use whatever residency the rig's `isReady`
verifies; only rig construction, which needs CPU fields, waits for
the reload. While there, made the function's early-exit and return
value explicit (`return false;` when the mesh has never parsed;
`let ret = false;` instead of `var ret;`).

### User report (verbatim)

> There is an interesting bug on the legacy benatky dataset (that
> dataset has a single tileset with an internal texture).
>
> The bug is non-deterministic: it does not appear on the same tile
> upon reload of the map, but it can happen on others. When it happens
> on a tile, the tile always displays this way until a new rig is
> created for it.
>
> The drab color is the tell-tale sign — it is the base constant color
> layer at the bottom of the layer stack, telling us that the texture
> was never applied to the tile. Moreover, when this happens, the
> inspector tells us that the internal texture was never requested:
> there are only two requests for the mesh itself. It seems that under
> some race condition the rig simply fails to create the internal
> texture entry in the stack, but that is just my assumption.
>
> The erroneous tiles seem to appear in clusters (proximity), but that
> is more a hint than a reliable observation.
>
> The problem manifests in both recursive and legacy modes and may
> have existed for a long time, possibly since the `TileRenderRig`
> implementation.

### Reproduction

URL (legacy benatky, single tileset with internal texture):
```
http://localhost:8080/demos/map/?mapConfig=https://cdn.tspl.re/store/stage.melown2015/tilesets/benatky-nad-jizerou2015/mapConfig.json&pos=obj,14.822484,50.290321,fix,278.36,-327.77,-90.00,0.00,145.78,30.00&mapTerrainTraversal=legacy
```

Move around the map until a drab-colored tile appears. Enable
`Shift+B L I` (bbox / LOD / id overlay) to identify the affected
tile. Inspect the network panel filtered by the tile id: only the
mesh `.bin` requests are present, no internal texture request.

Affected tiles keep rendering in the drab base color until their
rig is recreated.

---

<a id="backlog-17"></a>
## 17. FEATURE: freeze mode for viewport diagnostics

**Opened:** 2026-05-18
**Status:** implemented

### Goal

A single freeze toggle that locks the rendering pipeline to the current
viewport, allowing the developer to navigate away and inspect what the
map draws at a given position.

### Behaviour

**Frozen:**

- The camera state used for tile selection, culling, and depth sampling is
  locked to the position at freeze time. The live camera still drives
  navigation and final rendering, so the developer can move away from the
  frozen position and inspect what was selected there.
- The frustum is drawn as a finite translucent pyramid in world space when
  enabled. Its depth comes from the farthest finite depth hitmap sample,
  with a reference-frame fallback only when the hitmap has no finite depth.

**Controls:**

- `Shift+D`, `Shift+Z` enters freeze controls. This command mode does not
  itself freeze or unfreeze the map.
- `F` freezes at the current navigation position when unfrozen, or
  unfreezes when already frozen.
- `C` toggles the frustum overlay while frozen.
- `R` resets the live camera to the frozen position.
- Freeze controls show a three-button strip: freeze/unfreeze, frustum
  toggle, and reset view. If the map is frozen, the strip remains visible
  after leaving freeze controls.

### Why this replaces the replay inspector

The replay inspector required a snapshot step followed by a separate display step, with five
different S buttons capturing different slices of data. The freeze
approach is simpler: the tile descent runs normally against a fixed
viewpoint, so Drawn Tiles and Traced Nodes fall out naturally without any
tileBuffer capture machinery. Enabling bounding-box debug drawing on top
of a frozen scene gives you Traced Nodes for free.

### What is not covered

- Load sequence timeline: the bar-graph timeline of individual asset
  downloads by kind and duration. This is a separate diagnostic concern
  and can be addressed independently if needed.

### Implementation note

`src/map/freeze-camera-state.ts` owns the captured camera state.
The typed `Map` (`map.ts`) owns the `FreezeCameraState` instance
(`map.freeze`) and the `withSelectionCamera` / `withNavigationCamera`
methods. Legacy draw code reaches them via `legacyMap.outerMap.freeze`
and `legacyMap.outerMap.withXxxCamera(...)`. Final terrain and geodata
rendering use the navigation context for camera matrices while passing
the selection position to `Renderer.updateBuffers()` or `drawGpuJobs()`
so scale-dependent vertical exaggeration follows the selected tile set.
`src/inspector/freeze.ts` owns mode state, DOM controls, and
frustum capture. `Renderer` draws the frustum with the modern
`useProgram2` shader path.

---

<a id="backlog-21"></a>
## 21. REFACTOR: remove OGC 3D Tiles streaming mechanism

**Opened:** 2026-05-21
**Status:** implemented by [rfc05-remove-3dtiles.md](rfc05-remove-3dtiles.md)

### Goal

Delete the client-side OGC 3D Tiles loader and all code that exists
solely to serve it.

### Rationale

A 3D Tiles streaming engine has no place in a cartographic library. The
feature was wired in around April–September 2020 as a `config.tiles3d`
option on the browser widget, bypassing the VTS map-config pipeline
entirely. It was never completed (the mesh parser has typos in extension
names and falls through silently; the v1 import path in
`geodata-builder.js` is already commented out) and has been untouched
since September 2020.

### What to delete

- `src/map/geodata-import/3dtiles.js` — v1 importer (unused;
  import already commented out in `geodata-builder.js`)
- `src/map/geodata-import/3dtiles2.js` — v2 importer (active)
- `src/map/geodata-processor/worker-main.js` — the
  `nodes[].meshes[]` dispatch block (lines ~445–452)
- `src/renderer/gpu/group.js` — `GpuGroup.prototype.drawMesh`
  (lines 1287–1305), the `binFiles`/`binPath` streaming machinery
  (lines ~1600–1850), and the `direct-3dtiles` loader calls
- `src/map/loader/loader.js` — the `'direct-3dtiles'` case
  (line 189)
- `src/viewer/browser.js` — the `config.tiles3d` branch (lines ~148–151)
- `geodata-builder.js` — the commented-out `load3DTiles` / `import3DTiles`
  methods and the `binPath` field (lines ~1474–1491, 1942–1943)
- `geodata-view.js` — the `directBinParse` path and the
  `geodata['binPath']` check (lines ~252–256, 273–274)

Once those callers are gone, `MATERIAL_INTERNAL` in `mesh.js` and
`progTile[v]` in `init.js` / `renderer.ts` also lose their last
terrain-code consumer and can be removed in the same pass. Replay and
the public custom-mesh demos no longer keep `Renderer.drawMesh()` alive.

---

<a id="backlog-20"></a>
## 20. REFACTOR: delete legacy tile shader family

**Opened:** 2026-05-21
**Status:** implemented by [rfc05-remove-3dtiles.md](rfc05-remove-3dtiles.md)
(§3.3)

### Goal

Delete the old VTS tile shader family and the JavaScript variant builder
that still serve non-terrain mesh callers.

### Preconditions

Do this only after the OGC 3D Tiles / geodata mesh path is deleted. That
removes:

- `config.tiles3d` and `direct-3dtiles`
- `nodes[].meshes[]`, `binPath`, `WORKER_TYPE_MESH`, and `JOB_MESH`
- `GpuGroup.drawMesh()`
- the last non-terrain calls into `MapMesh.drawSubmesh()`

Replay and the public custom-mesh demos have already been deleted. They
no longer keep `Renderer.drawMesh()` or the shaded custom-mesh programs
alive.

### What should become removable

- `MapMesh.generateTileShader()`
- `MapMesh.drawSubmesh()`
- `progTile`, `progTile2`, `progTile3`, `progDepthTile`,
  `progFogTile`, `progFlatShadeTile`, `progCFlatShadeTile`,
  `progWireFrameBasic`, and their variant arrays
- `GpuShaders.tileVertexShader`
- `GpuShaders.tileFragmentShader`
- material constants that exist only for `MapMesh.drawSubmesh()`

Before deleting, run `rg` for `drawSubmesh`, `drawMesh(`, `progTile`,
`progDepthTile`, `tileVertexShader`, and `tileFragmentShader`. The
remaining terrain renderer must be `TileRenderRig`.

---

<a id="backlog-18"></a>
## 18. REFACTOR: delete legacy mesh tile rendering pipeline

**Opened:** 2026-05-20
**Status:** done — 2026-05-21

### Goal

Remove all code that existed to serve the old `drawMeshTile` call,
which is already commented out.

### Result

Deleted the old terrain draw-command renderer and its command-generation
path. `TileRenderRig` remains the terrain tile renderer for color and
depth passes. `DRAWCOMMAND_GEODATA` remains because geodata tiles still
use `MapDraw.processDrawCommands()`.

Kept `MapMesh.drawSubmesh()` and the legacy tile shaders it uses because
geodata mesh jobs in `src/renderer/gpu/group.js` still call it, and
the public custom mesh renderer still uses the old shaded/depth mesh
programs. Deleting those requires a separate migration for geodata mesh
jobs and custom mesh rendering.

Deleted:

**`draw-tiles.js`** (~895 lines, 62% of file):

- `drawMeshTile` (line 247–724)
- `updateTileHmap` (line 801–852)
- `updateTileBounds` (line 853–898)
- `updateTileSurfaceBounds` (line 917–1235)
- `lastRenderState` replay block in `drawSurfaceTile`
  (lines 236–241) and the commented-out `drawMeshTile` call
  (line 213)

**`draw.js`** (~190 lines):

- `processDrawCommands` branches for `DRAWCOMMAND_STATE`,
  `DRAWCOMMAND_APPLY_BUMPS`, and `DRAWCOMMAND_SUBMESH`
  (lines 749–900; `DRAWCOMMAND_GEODATA` survives)
- `areDrawCommandsReady` `DRAWCOMMAND_SUBMESH` branch
  (~35 lines; `DRAWCOMMAND_GEODATA` survives)
- `getDrawCommandsGpuSize`, which only served old tile command memory
  estimates

**`shaders.js`**:

- `heightmapVertexShader` / `heightmapFragmentShader` /
  `heightmapDepthVertexShader` / `heightmapDepthFragmentShader`
  (lines 793–881)
- `skydomeFragmentShader`

**`renderer.ts` / `init.js`**:

- `progHeightmap`, `progDepthHeightmap`, and `progSkydome`
  construction and declarations

**`surface-tree.js`** (~8 lines):

- `getDrawCommandsGpuSize` call sites that reference
  `tile.drawCommands` / `tile.lastRenderState.drawCommands`
  (those fields are never populated once `drawMeshTile` is gone).

### Why before the draw refactor

The draw refactor (steps 2–4 of
[15. REFACTOR: replace legacy map draw path with
`TileRenderRig`](#backlog-15))
touches the same files and traversal logic. Removing dead code first
keeps the diffs readable and avoids carrying old branches through a
restructuring only to delete them on the other side.

---

<a id="backlog-24"></a>
## 24. REFACTOR: delete `MapInterface`

**Opened:** 2026-05-25
**Status:** done — 2026-05-26, no design overlap with
[rfc06-map-frame.md](rfc06-map-frame.md)

### Goal

Delete `src/map/interface.js`. It was a thin layer that delegated
69 methods to `LegacyMap` after the render-slot removal in commit
`ff70938e`. `Viewer` reached it via the `legacyMapInterface_` getter.

### Result

`Core.mapInterface` and `Core.getMapInterface()` were removed.
`Browser.getMap()` now returns `Core.map` (`LegacyMap`) directly.
Wrapper-only conveniences still used by browser UI, autopilot,
measure controls, and inspector radar moved onto `LegacyMap`.
`Viewer.createGeodata()`, `Viewer.addFreeLayer()`, and
`Viewer.removeFreeLayer()` now route through typed `Map` methods.
Coordinate conversion and hit-testing methods on typed `Map` call the
loaded `LegacyMap` directly.

Post-commit review found two methods not ported from
`interface.js`: `getReferenceFrame()` and `getSrsInfo()`, both called
at runtime by the browser UI. Added in a follow-up commit.

### Why a separate item

The deletion was mechanical but not small. It targeted `interface.js`
exclusively and did not interact with the frame-loop relocation covered
by [rfc06-map-frame.md](rfc06-map-frame.md). Keeping it as an independent
track avoided inflating the RFC's scope.

---

<a id="backlog-9"></a>
## 9. REFACTOR: replace the event bus with a typed `EventBus` class

**Opened:** 2026-05-13
**Status:** elevated to RFC — see [rfc02-event-bus.md](rfc02-event-bus.md)

### Motivation

`Map.on()` / `Map.once()` delegate to a plain listener array on `Core`.
The array has several bugs (broken `once()` return, `Browser.kill()`
leak, `wait` workaround) and untyped payloads.

Migrating to `EventTarget` was evaluated and rejected: `addEventListener`
does not match the MapLibre reference API, `CustomEvent` allocation on
every high-frequency emit adds GC pressure, and the adapter wrapper
layer gives no net benefit. The RFC proposes a typed `EventBus<EventMap>`
class that keeps the `on()`/`once()` surface and fixes the known bugs.

---

<a id="backlog-6"></a>
## 6. BUG: `setAtmosphere` silently no-ops on styles without an `atmosphere` section

**Opened:** 2026-04-24
**Status:** fixed 2026-07-28 — the `Atmosphere` subsystem is now created
at style load whenever the reference-frame body carries atmosphere
parameters and the `atmdensity` service is available, independent of the
style's `atmosphere` section ([style.ts](../../src/map/style.ts)). The
section now only supplies parameters; visibility is governed by
`mapFlagAtmosphere`, which defaults to off when the style declares no
`atmosphere` section. `setAtmosphere` / `getAtmosphere` are therefore
symmetric on any atmosphere-capable body, and `Map.setAtmosphere` warns
instead of silently discarding the call when the body cannot render an
atmosphere at all.

### Symptom

Calling `map.setAtmosphere(spec)` on a map whose style has no `atmosphere`
section has no effect. `map.getAtmosphere()` continues to return `null` — the
setter provides no error, warning, or other indication that the call was
discarded.

### Root cause

The atmosphere subsystem was only constructed at style load when the style
declared an `atmosphere` section. `setAtmosphere` / `getAtmosphere`
optional-chained into the missing subsystem, so the set was silently
discarded and the get/set pair lacked basic symmetry. Enabling
`mapFlagAtmosphere` via `setRenderingOptions` likewise had no visible
effect — there was no subsystem for the renderer to use.

---

<a id="backlog-5"></a>
## 5. BUG: `mapFlagAtmosphere: false` does not suppress the background sky shader

**Opened:** 2026-04-24
**Status:** fixed 2026-07-07 — the background draw call in
[map.ts](../../src/map/map.ts) now checks the same runtime override /
config flag as the tile-shader haze layer before calling
`renderer.drawBackground()`

### Symptom

Setting `mapFlagAtmosphere: false` in the style config suppresses terrain haze
but leaves the background sky shader active. The sky is always visible whenever
the style has an `atmosphere` section, regardless of the flag. The same gap
also meant the `Shift+F A` diagnostic toggle silenced only the terrain haze,
not the background sky.

### Root cause

The flag only gated the terrain haze pass, via the per-frame `renderFlags`
check in the tile shader. The background sky was drawn from a separate call
site (`Map.draw` in map.ts) guarded only by `Map.isAtmospheric()`, a legacy
helper that checked subsystem existence and the iOS gray-PNG decode bug but
never consulted `mapFlagAtmosphere` or its runtime override.

### Fix

`Map.isAtmospheric()` was removed — it conflated three unrelated checks
(iOS decode support, subsystem existence, and implicitly the flag it never
checked). Both call sites now inline what they actually need:
`Map.draw` in map.ts checks the runtime/config atmosphere flag, iOS decode
support, and subsystem existence before drawing the background; the haze
layer inclusion in `TileRenderRig`'s `buildLayerStack`
([tile-render-rig.ts](../../src/map/tile-render-rig.ts)) checks iOS
decode support and subsystem existence only, since the flag is already
applied per-frame via `renderFlags`.

### Observed during

Relief-lab demo investigation: injecting a default `atmosphere` section into a
style that had `mapFlagAtmosphere: false` caused the background sky to appear
unconditionally. Toggling `mapFlagAtmosphere` via `setRenderingOptions` had no
effect on the background.

---

<a id="backlog-14"></a>
## 14. DONE: public `transformRequest` hook

**Opened:** 2026-05-16
**Status:** implemented 2026-06-19

### Resolution

`transformRequest(url, resourceType)` is now accepted by `map()` and
`browser()`. It returns `{ url, headers?, credentials? }` and is applied
to engine JSON, binary, HEAD, image, glyph, and worker-routed loader
requests. Worker requests are transformed on the main thread before
posting to the loader worker.

Token lifecycle is host-application responsibility. Keep current tokens
in application state and read them inside the request transform callback.

---

<a id="backlog-3"></a>
## 3. DOCS: split wiki into a more hierarchical reference manual

**Opened:** 2026-04-15
**Status:** resolved 2026-08-09 — `index.md` is now organized into
thematic sections (Overview, Data model, Rendering, RFC archive, and
more) rather than a flat list, and `architecture.md` is a lean entry
point that links out to topic pages instead of holding their content
itself. The one remaining gap — `index.md`'s own "Writing guidelines"
noting that subsystem (level 2) and topic (level 3) pages are not yet
cleanly separated — is a smaller, narrower point than what this entry
tracked and is not carried forward as its own entry.

### Motivation

`docs/wiki/architecture.md` currently acts as both the main overview
page and a catch-all home for many detailed notes. As the wiki grows,
it becomes harder to navigate than a more explicit reference-manual
layout.

### Suggested direction

Restructure the wiki into a clearer hierarchy, for example:

- overview / getting-oriented pages
- architecture / cross-cutting system design pages
- subsystem notes
- feature-specific notes
- session log

Keep [architecture.md](architecture.md) as a high-level entry point,
then move narrow topics into dedicated pages linked from that
overview.

---

<a id="backlog-10"></a>
## 10. REFACTOR: replace glues and virtual surfaces with client-side surface composition

**Opened:** 2026-05-13
**Status:** resolved by
[rfc03-draw-traversal.md](rfc03-draw-traversal.md) (Implemented) —
"Replace server-side seam stitching with client-side mask
compositing, eliminating the need to generate or serve glue
tilesets." The client no longer performs glue-based compositing;
remaining `glue`/`virtualSurfaces` references in
`src/compat/mapconfig-to-style.ts` and `src/map/map.ts` are explicit
skip/exclude cases, not stitching logic. The concept is retained as a
server-side/historical record in
[glue-alien-flag.md](glue-alien-flag.md) and
[vts-storage-and-virtual-surfaces.md](vts-storage-and-virtual-surfaces.md).

### Goal

Replace the legacy glue / virtual-surface stack with a client-side
compositor. The tileserver continues to serve each surface independently;
seam stitching becomes a renderer-side operation.

A key architectural distinction from the old model: the old system
always resolved a single "winning surface" per tile. A client-side
compositor cannot make that assumption — a tile at a seam boundary may
genuinely need geometry from more than one surface, so the rendering
pipeline must be prepared to handle multiple geometry sources per
metanode.

Background on the legacy stack:
[glue-alien-flag.md](glue-alien-flag.md),
[vts-storage-and-virtual-surfaces.md](vts-storage-and-virtual-surfaces.md).

---

<a id="backlog-15"></a>
## 15. REFACTOR: replace legacy map draw path with `TileRenderRig`

**Opened:** 2026-05-16
**Status:** resolved — all four plan steps done. Step 2 was promoted
to [rfc06-map-frame.md](rfc06-map-frame.md) (Implemented); step 3 was
implemented by [rfc03-draw-traversal.md](rfc03-draw-traversal.md)
(Implemented), whose own **Context** line names this entry; step 4
(deleting the old draw path) landed as part of that RFC's rollout
(step 8) — the `mapTerrainTraversal` legacy/recursive switch is gone
from the source and no dual traversal path remains.

### Goal

Make `TileRenderRig` the tile renderer for both color and depth passes,
then replace the old map and surface-tree draw entry points with smaller
functions that operate on surface sequences. Surface sequences are
produced by both style-based maps and legacy map configs; this change
has nothing to do with the style system specifically.

The draw refactor should happen before the EventBus and ConfigStore
implementation work. EventBus and ConfigStore remove legacy ownership
from `Core`, but the draw refactor changes the rendering structure that
the cleaned-up ownership model should serve. Avoid preserving old tile
rendering branches through a config migration if the same branches are
scheduled for deletion.

### Plan

1. ~~Add a depth program for `TileRenderRig`.~~  **Done** (2026-05-20)

   `TileRenderRig` is wired into the depth pass with dedicated shaders
   and a typed clear/readback API.

2. ~~Move the map draw function and the frame loop onto typed `Map`.~~
   **Done** (2026-05-26) — see [rfc06-map-frame.md](rfc06-map-frame.md).

   `MapDraw.drawMap` moved into `Map.draw`;
   `LegacyMap.update` moved into `Map.tick`, with a residual
   `LegacyMap.tick` for the loader / worker / deferred-event work
   not yet promoted. Audited and relocated post-`55a34f27`
   additions on `LegacyMap` (`drawChannel`, overlay registry,
   `initFrame`, position accessors). `MapInterface` deletion completed
   as an independent track — see
   [24. REFACTOR: delete `MapInterface`](#backlog-24).

3. ~~Implement the new unified traversal per
   [rfc03-draw-traversal.md](rfc03-draw-traversal.md).~~ **Done** —
   RFC 3 is Implemented.

4. ~~Delete obsolete rendering code.~~ **Done** as part of RFC 3's
   rollout (step 8): the old tile rendering path, old draw variants,
   obsolete shaders, and inspector-only branches with no remaining
   caller were removed.

### Follow-up order

After this refactor reaches the deletion pass, continue with:

1. [rfc02-event-bus.md](rfc02-event-bus.md)
2. [rfc01-config-store.md](rfc01-config-store.md)
3. Removing the `Map.core` escape hatch from `Viewer`
4. Designing a style-era runtime overlay API

---

<a id="backlog-1"></a>
## 1. BUG: `checkVisibility()` misjudges terrain-anchored points near silhouettes

**Opened:** 2026-04-14
**Status:** fixed 2026-08-24 — see Resolution below.
**Related:** the navtile ranking entries above, [nav-tiles.md](nav-tiles.md),
[RFC 13](rfc13-elevation-store.md)

### What was wrong, and is now fixed

Three defects made the comparison meaningless. All three are fixed.

1. **Wrong depth domain.** The depth pass writes the distance to the
   surface as drawn, which carries vertical exaggeration. The point's
   distance was computed without it, a systematic bias of up to +2.7% of
   the view distance. `checkVisibility` now passes
   `applyVerticalExaggeration`.

2. **Exaggeration factor from the wrong position.**
   `getPositionPhysCoords` and `getPositionCameraSpaceCoords` took the
   view-extent progression factor from the throwaway per-point
   `MapPosition`, whose view extent is hardcoded to 10. At a 500 km view
   that gave 1.0 where the renderer had baked 3.16. Both now source it
   from `this.map.position`, as `surface-tile.js` and `camera.js` do.

3. **Ramp inverse composed in the wrong order.**
   `getUnsuperElevatedHeight` inverted the height ramp and then divided
   out the progression factor. The forward transform is ramp first,
   factor second, and the ramp is not linear, so the two did not compose
   to the identity — up to 154 m of round-trip error. Now exact at every
   extent measured.

Scored against ground truth generated along the view ray (a point nearer
than the terrain hit is visible, one beyond it is occluded), at view
extents 33 km, 80 km and 500 km, for points given explicit heights:

| | surface | in front | behind |
|---|---|---|---|
| before | 46-49 / 49 | 97 / 98 | 55-93 / 98 |
| after | 49 / 49 | 98 / 98 | 95-98 / 98 |

Dilation was also dropped from the sample (it takes the nearest terrain
over a neighbourhood, which label placement wants but which biases a
point query toward occlusion by up to 9%), and the tolerance tightened
from 3% to 1%, sized just above the 0.4% residual left by depth-map
quantisation.

### What is still wrong

A `'float'` point's height comes from the navigation height field, which
is a coarser sampling of the terrain than the mesh on screen. At the
waypoint demo marker near Mount Whitney the field returns 3480 m where the
mesh draws 3597 m, and no lod hint closes the gap — `getSurfaceHeight`
saturates from lod 7 upward, because that is the finest navtile there is.

117 m of height error is enough. At that view the anchor projects 3.8 px
below where its ground is drawn, which puts it just across a silhouette
edge onto a ridge 1.5 km nearer, and the depth test reports occlusion.
A dense sweep of the depth map confirms the ground is visible: it is
drawn at pixel (600, 392), 86 m from the requested position, less than
one depth-map texel.

The failure is therefore not a tolerance that needs tuning. Near a
silhouette the depth test is ill-conditioned in the anchor height, and
the anchor height is exactly what is uncertain.

### Mitigations measured and rejected

Ground truth for these came from sweeping every fifth pixel and
collecting the surface point drawn there — those points are exactly the
terrain the camera can see, so a position is visible when one lands on
it and hidden when none comes close.

**Horizontal separation** between the anchor and the ground drawn at
its pixel. The two populations overlap completely: visible ground has
median 209 m and p90 999 m, hidden ground median 475 m and p10 110 m.
No threshold divides them.

**Iterate the anchor** onto the drawn surface, adopting the height found
at each step. Oscillates on the demo marker: 1443, 888, 362, 1286 m.

**Allow any height within a window** above the anchor. Destroys
occlusion detection: hidden ground correctly rejected falls from 53/162
to 0/162 as the window grows wide enough to show the marker.

**Search a pixel neighbourhood** for the requested ground. Recovers
about 92% of visible ground at a radius of 3-4 texels and holds
occlusion at about 85%, but costs roughly 50 `getHitCoords` calls per
point per frame, and its verdict on the demo marker flips between runs
as terrain streams in.

### Suggested fix direction

The instrument this needs is an anchor height that agrees with the mesh
being drawn. A per-lod height map generated from the terrain itself,
rather than from stored navtiles, would give one; the check then reduces
to the depth comparison that already works for explicit heights.

That instrument now exists: RFC 13's elevation store answers from the
terrain the map drew. See RFC 13 gate 1.

### Relevant files

| File | Note |
|---|---|
| `src/viewer/viewer.ts` | `checkVisibility()` |
| `src/map/convert.js` | exaggeration factor source |
| `src/renderer/renderer.ts` | the two exaggeration height functions |
| `src/map/measure.js` | `getSurfaceHeight`, the navtile field |
| `src/map/legacy-map.js` | `getHitCoords`, `getScreenDepth` |
| `demos/waypoint/waypoint.js` | marker loop; calls the check |

### Latent, not reached by any caller — closed

The three call sites that passed too few arguments now pass the current
map position, so the `containsSE` paths no longer throw when a caller
reaches them.

### Resolution

Fixed by removing the `'float'` mode, not by feeding it a better anchor
height as "Suggested fix direction" imagined. `checkVisibility(pos)` now
does the depth comparison for an explicit height only — the path that
already worked. The caller resolves the anchor height through
`queryTerrainElevation`, backed by the RFC 13 elevation store, and
passes an explicit point; the ill-conditioned `'float'` path is gone,
not mitigated. The earlier close under RFC 13 gate 1 had changed only
the waypoint demo, leaving the navtile path in `checkVisibility` itself.

<a id="backlog-11"></a>
## 11. BUG: runtime free layers do not render

**Opened:** 2026-05-14
**Status:** resolved 2026-08-25

### Symptom

`viewer.addFreeLayer(id, geo.makeFreeLayer(style))` created the geodata
builder but never drew anything: the draw loop iterates
`map.freeLayerSequence`, which only the style compiler populated from
`style.layers`, and `addFreeLayer` wrote only `map.freeLayers[id]` with
no stylesheet.

### Resolution

`addFreeLayer`/`removeFreeLayer` are replaced by MapLibre-parity
`addSource` / `addLayer` (+ `removeSource` / `removeLayer`) on `Viewer`
and `Map`. `addSource` registers a `cartolina-freelayer` data source;
`addLayer` inserts a style layer of any type and re-commits through
`MapStyle.commitCandidate`, so the layer flows through the same compile
that fills `freeLayerSequence` and attaches the stylesheet. Validated by
`demos/core`, whose heightcoded triangle route now renders.


<a id="backlog-65"></a>
## 65. Release heightcoding retained state once a tile settles

**Opened:** 2026-09-05
**Status:** resolved 2026-09-07
**Related:** [backlog 62](#backlog-62),
`src/map/geodata-heightcoding-job.ts`,
`src/map/geodata.js`, `src/map/geodata-view.js`,
`src/map/elevation-store.ts`

Client heightcoding retains, per geodata coordinate, the worker's store
positions and topology and the main thread's terrain sample set, for as
long as the tile's cache entry lives. Backlog 62 makes that retained
representation cheaper; it stays linear in the number of tiles the cache
holds.

For a tiled tile the target resolution is fixed —
`geodataHeightcodingGsd(tileId, displaySize)` does not depend on the
camera. Once every sample is resolved to that gsd, the tile is settled
and no further height will change it. Release the worker job and the
main sample set then, the way legacy geodata retains nothing; a later
view re-parses and re-heightcodes the tile, the cost legacy already pays
on a re-view.

Settlement does not depend on whether the map moves. A sample whose
terrain is not yet resident stays unresolved and keeps the tile live, so
it is corrected once that terrain arrives; a tile with a genuinely
unanswerable sample never settles and keeps retaining, which is the safe
direction — placeholders are never frozen.

### Resolution

The opening text stated settlement as a measured height at `actualGsd <=
desiredGsd`. RFC 13 §5.4 and `elevation-store.ts` guarantee the opposite
— the store's fine-to-coarse walk starts at `startLod = min(idealLod,
deepestLod)` and only ever coarsens from there, so `actualGsd >=
desiredGsd` always holds and the stated condition is met only by
coincidence. Since the store's best possible answer for a `desiredGsd`
lies in `[desiredGsd, 2 * desiredGsd)`, settlement is `actualGsd < 2 *
desiredGsd` with a finite height, evaluated per sample.

Settlement is a store-internal predicate, not a policy the consumer
computes: `SampleSetBase.settled` is a boolean the store writes in place
next to `sampleHeight`/`sampleGsd`, true once every sample has a finite
height within one gsd step of the request. It is defined for any
consumer (monolithic geodata, measure, navigation); only tiled geodata
acts on it. `GeodataHeightcodingJob.settled` combines the flag with
worker-delivery quiescence and excludes monolithic jobs (no node).

`MapGeodata.settleHeightcoding()` disposes the job and nulls the
reference while keeping the parsed payload and cache entry, so a re-view
re-parses through `getHeightcoding` rather than reaching a released
worker job. `MapGeodataView` triggers the release once its committed
geometry reflects the settled job, and guards against resurrecting the
job under a settled view that still holds geometry.

The store already discards resident terrain on a surface-set change
(e.g. terrain visibility toggled); a released tile's baked heights are
then stale. `ElevationStore.terrainEpoch` (re-exported on `Map`) bumps on
that teardown, and a settled view whose epoch has advanced evicts its
geometry so the normal flow re-parses it.

Gated by `mapTiledGeodataDisposeOnSettled` (construction, default on).
