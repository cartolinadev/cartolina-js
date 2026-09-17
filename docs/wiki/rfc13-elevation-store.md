# RFC 13: the elevation store

**Status:** Implemented
**Opened:** 2026-08-21
**Related:** [backlog #1](backlog-archive.md#backlog-1),
[nav-tiles.md](nav-tiles.md),
[reference-frames.md](reference-frames.md),
[gpu-subsystem.md](gpu-subsystem.md)


## 1. Context

Cartolina needs terrain elevation whenever it places a two-dimensional position
on the three-dimensional map. Current examples are:

- a floating map position;
- terrain following while the user pans;
- a waypoint whose input contains longitude and latitude only; and
- every terrain-following coordinate in tiled or monolithic geodata.

The height source needs to represent the composed terrain selected for the map.
A separately delivered navigation tile can disagree with that terrain: its
finest LOD can be coarser than the rendered mesh, and its serialized height
raster omits coverage. The [navtile encoder][vts-navtile-encoding] writes an
eight-bit height image scaled by the metanode height range, even though the
in-memory navtile contains both a height grid and a coverage mask. That
delivered representation cannot distinguish an inpainted value outside coverage
from terrain data. [Backlog #1](backlog-archive.md#backlog-1) motivates
terrain-consistent heights for point placement and visibility.

Vector delivery supports both server-heightcoded three-dimensional geodata and
planar coordinates which the client heightcodes. The latter removes server DEM
sampling from that delivery path. Tiled and monolithic vector layers will use
the elevation store for planar positions and builder-authored terrain-relative
positions. Plain three-dimensional payloads keep their delivered heights.
Preservation of delivered-only groups in mixed sampled/3D payloads is deferred
indefinitely ([backlog #76](backlog.md#backlog-76)).

The elevation store will allow the client to request non-heightcoded geodata
tiles and heightcode them against the map's terrain. The client advertises that
capability through the layer protocol; see
[layer-protocol.md](layer-protocol.md) for the delivery contract. Vector
metatiles are outside the scope of this RFC.

Vector heightcoding will be camera-bound: its sample updates follow active draw
views at the resolution those views request. Registered probes additionally
provide heights for applications and the camera outside the current view.

Raster elevation sources provide another illustration of the boundary. A raster
source already contains heights while `cartolina-surface` provides an irregular
mesh. A consumer should query the terrain selected by the map without knowing
which representation supplied it. Raster terrain itself is out of scope.


## 2. Decision and scope

`Map` will own an elevation store: a bounded, temporal, GPU-backed height field
derived from terrain meshes. The store will supply client-side vector
heightcoding, camera terrain heights, waypoint placement, and application
terrain samples.

Population will combine the selection camera's terrain descent with the
positions of registered sample sets, called probes. Vector jobs drive their own
sample updates when draw traversal reaches them; their sets are not registered
probes and do not extend population beyond the view. Registered probes keep
their positions sampled even off screen and may request terrain at their target
LOD. Both use the same source order, fallback selection, and coverage
composition.

A visited rig is rasterized over its complete tile UV extent without a viewport
scissor. Its unit extends beyond the visible part of the tile. View coverage
alone does not widen with LOD beyond tiles straddling the view edge: an
off-screen quadrant with no drawn descendant can remain a hole up to the node
root. Probe descent preserves the gaps a requested ancestor must fill and
reaches off-screen probe positions. A lookup can still miss while terrain loads
or where terrain has no coverage. The LRU may retain earlier views.

The elevation sink needs mesh readiness alone; it does not wait for imagery or
normal maps. The pass can request metanodes and meshes under its descent rules.
Lookup itself reads only resident store units. There is no independent terrain
loader or source-selection algorithm.

The store has one canonical value at each covered sample. It does not record
which terrain source supplied the value. A change to the terrain source list
clears the store. Values already retained by consumers are not withdrawn merely
because a region is later evicted or no longer covered by the store.

Mesh terrain will be written without filtering. The VHR extension point supports
morphological opening of a rasterized input before composition (section 9). When
opening is configured, only the opened field is stored. Ordinary terrain sources
produce an unfiltered field; the store retains one canonical field.

The design will deliver:

- the store representation, population pass, lookup, and memory policy;
- retained sample sets for one or many probes, with automatic updates for
  registered sets and explicit updates for vector jobs;
- waypoint placement through the store;
- client-side heightcoding for tiled and monolithic vector layers, with
  requests for non-heightcoded geodata tiles and server-heightcoded delivery
  available for comparison;
- store-based resolution of floating map positions; and
- store-based terrain following during pan motion.

Each of the last four items has an application validation gate. The separate
foundation milestone will establish explicit sinks and pass entry points while
preserving terrain behavior. Section 10 defines the sequence and acceptance
criteria.

Out of scope: removal of vector metatiles, removal of server-side heightcoding
as a delivery option, spatial-division onboarding for monolithic layers, planar
polygon triangulation, raster terrain, node height ranges, and VHR morphological
opening, and changes to vector tile encoding formats. In scope are the ability
to request non-heightcoded geodata tiles, their client-side heightcoding, and
elimination of navigation-tile client dependencies. Sections 8 and 9 state
constraints for node-range and VHR extensions.

The geodata worker will own vector parsing, coordinate conversion, and geometry
rebuilding. Main-thread vector code will perform none of them. The worker
submits tiled positions in the tile's reference-frame-node spatial division SRS
and monolithic positions in the navigation SRS accepted by geographic sample
sets. The main thread retains the set, updates its heights while draw traversal
reaches the vector view, and returns changed heights. The worker applies the
heights and rebuilds the render data.

This ownership leaves terrain-dependent work on the thread which owns the
terrain traversal and GPU store, and geodata-dependent work on the thread which
already parses geodata and builds render jobs. Neither side reconstructs the
other's data model.


## 3. Height and composition

### 3.1 Coordinate meaning

The store will accept geographic and spatial-division sample sets. Geographic is
the default. On a geocentric reference frame, a geographic position is longitude
and latitude in the reference frame's navigation SRS, and the returned value is
geodetic height above the reference ellipsoid. On a projected reference frame, a
geographic position is navigation-SRS XY and the returned value is physical Z.
Application coordinate conversions will measure heights from the datum;
terrain-relative placement will read a sample explicitly.

A spatial-division sample set names one reference-frame node and supplies all
positions in that node's spatial division SRS. Every position in the set must
belong to that node. The store validates the set against the node and derives
node-local and tile coordinates directly. A position outside the node is a
caller error; the store leaves that sample undefined and does not search another
node for it. It performs no SRS conversion or reference-frame-node search for
that set. Returned height has the same meaning as for a geographic set.

The stored value never includes vertical exaggeration. Exaggeration is a
rendering transform. A height function already applied to mesh geometry is part
of that geometry and is present in the store.

Reference-frame consistency is not an elevation-store concern. The reference
frame validates its coordinate systems when parsed; the store relies on that
contract.

#### Implemented state

Reference-frame validation remains tracked by [backlog
#54](backlog.md#backlog-54).

### 3.2 Height extraction in the shader

For a geocentric frame, the elevation vertex shader will reconstruct absolute
physical coordinates by adding `uFrame.physicalEyePos.xyz` to the
camera-relative position produced by `uModel`. Both operands and the result are
float32. At Earth radius the reconstructed Cartesian components have a 0.5 m
unit in the last place. The subsequent ellipsoid calculation subtracts
quantities near Earth radius, so its camera-dependent height quantization is of
order one metre. The consumers do not require better than metre-scale height,
and the stored sample (section 4.2) is quantized more finely than this.

The shader will then convert the Cartesian position to geodetic height. The
semi-minor axis `b` is derived from the semi-major axis and major-to-minor ratio
in `uFrame.bodyParams`.

The shader will use Bowring's formula. With semi-major axis `a`, semi-minor
axis `b`, `p = length(xy)`, first eccentricity squared `e2`, and second
eccentricity squared `ep2`:

```text
lon = atan(y, x)
theta = atan(z * a, p * b)
lat = atan(z + ep2 * b * sin(theta)^3,
           p - e2 * a * cos(theta)^3)
N = a / sqrt(1 - e2 * sin(lat)^2)
q = [N * cos(lat) * cos(lon),
     N * cos(lat) * sin(lon),
     N * (1 - e2) * sin(lat)]
normal = [cos(lat) * cos(lon),
          cos(lat) * sin(lon),
          sin(lat)]
height = dot(ecef - q, normal)
```

The geocentric axis uses `abs(z) - b`. A projected frame writes physical Z and
does not run this conversion. Height will be extracted at mesh vertices and
interpolated across each triangle. Extracting height from an interpolated
Cartesian position instead measures the chord beneath the ellipsoid and
underestimates height on coarse meshes.

This shader calculation exists because `proj4` is not available in GLSL. It
computes the same ellipsoidal quantity as the library's CPU SRS conversion. The
elevation store requires the accurate formula for stored height.

#### Implemented state

Vertex-stage height extraction is implemented. The frame shader and
`VerticalExaggeration` still use a scaled-sphere estimate; [backlog
#55](backlog.md#backlog-55) tracks sharing the accurate calculation.

### 3.3 Terrain composition

The existing draw traversal will own composition. It selects terrain sources in
style order, handles partial coverage, and decides when a finer child or a
coarser fallback draws. The elevation store does not reproduce those rules.

The shared transient depth attachment will be cleared before each ready rig
draws. Within that one draw it keeps the upper height where projected triangles
overlap. This matters for mesh data with overhangs; DEM-derived meshes normally
have one height at each XY. The depth test orders triangles from one rig only.
Across child reduction, fallback rigs, and terrain sources, the traversal's
coverage mask is the only coverage rule.

The reference frame's declared height range supplies the depth ordering. For
range `[minimum, maximum]`, the fragment shader writes:

```text
depth = (maximum - height) / (maximum - minimum)
```

The attachment is cleared to one and uses `LEQUAL`, so the greatest height
wins. A value outside the declared range is a reference-frame or terrain-data
error; the draw omits it.

Coverage from finer children and higher-priority sources is applied before a
fallback rig draws. A lower-priority or coarser rig therefore fills gaps and
does not replace established values.


## 4. Store representation

### 4.1 Logical layout

The store will follow the reference frame's tile hierarchy at and below each
reference-frame node root. It does not create units for global traversal tiles
above those roots, because one such tile can span nodes with different projected
SRSs. Each resident tile in that range has one height-field unit. Tile IDs are
unique within a reference frame, so a tile ID `[lod, x, y]` is the complete unit
key. The key packs the ID into one double, so units stop at LOD 24, the deepest
level it holds distinct.

A unit is a 256 by 256 grid. Its samples lie on the tile boundary:

```text
sample(i, j) = [ll.x + i * width / 255,
                ll.y + j * height / 255]
```

where `i` and `j` range from zero through 255. Adjacent units duplicate their
shared edge. A lookup is therefore bilinear within one unit, including the strip
next to any edge; it never needs a neighbouring unit or a seam rule. The
elevation raster draw expands tile geometry by half a texel so the fill rule
reaches the boundary texels and the stored grid includes both endpoints.

Different LODs may cover different regions. Fine units from an earlier view may
remain until eviction, and are refreshed when view or probe descent reaches them
again. Coarser units span broader areas, and the root unit of every
reference-frame node remains resident after it first obtains coverage. Reduction
stops at that root.

### 4.2 Texture format

Each unit will own one 256 by 256 `R16UI` texture. A sample is the height
quantized linearly over the reference frame's declared height range
`[minimum, maximum]`:

```text
sample = round((height - minimum) / (maximum - minimum) * 65534)
```

The value 65535 represents no coverage. There is no persistent mask texture;
validity is part of the stored value. The range is the same one the depth
ordering of section 3.3 uses, and a height outside it is already omitted from
the draw, so every stored height lies within the quantization domain.

The quantization step is the range divided by 65534. For the reference frames in
the registry it lies between 0.11 m (`[-500, 7000]`) and 0.37 m (`[500,
25000]`), below the float32 reconstruction noise of section 3.2. A frame
declaring a range wider than about 65 km would store heights at steps coarser
than one metre; none does. For comparison, the [navtile
encoder][vts-navtile-encoding] stores eight-bit samples quantized over the
tile's own height range; a unit has twice that sample depth.

The grid has 256 samples per tile and 255 sample intervals between duplicated
tile-boundary edges. Using 257 samples would provide 256 intervals, but a 257 by
257 texture loses the predictable power-of-two layout and 1024-byte row. Unit
gsd is nominal tile span divided by 256; geographic sample sets convert it to
ground metres (section 5.2). The boundary-sampled texture layout is a storage
detail.

The texture uses nearest filtering. Lookup and reduction shaders decode four
samples and perform bilinear filtering explicitly. `R16UI` is color-renderable
in core WebGL2, so this keeps the store on the WebGL2 baseline. Rendering to
`R32F` or `R16F` would require `EXT_color_buffer_float` or
`EXT_color_buffer_half_float`, and linear filtering would also depend on float
filtering support. Four decoded reads happen only during elevation lookup and
reduction, not in the color render loop, so the optional extensions do not
justify a second format or a fallback path.

The lookup result rows (section 7) are decoded heights, not unit samples. They
use the existing [`DepthUint` texture](../../src/renderer/gpu/texture.ts)
format: a float32 bit pattern as four bytes of an `RGBA8UI` attachment, read
back on the CPU as the
[depth hitmap](../../src/renderer/shaders/tile-depth.frag.glsl) is.

One unit occupies:

```text
256 * 256 * 2 = 131072 bytes = 128 KiB
```

### 4.3 Complete unit replacement

An update will build a shared replacement texture and publish it only after the
whole reference-frame tile has been processed. The replacement is cleared to the
invalid value once. It is not cleared between terrain sources.

During traversal backtracking, the elevation sink first reduces published child
units and then draws the current node's selected fallbacks into uncovered
samples. All terrain sources selected at the node draw into the same replacement
in traversal order. The unit is committed after the node has completed. A query
therefore sees either the old complete unit or the new complete unit, never an
intermediate source.

Commit copies the replacement into the resident unit after all replacement
commands have been queued, and stamps that unit with the next build generation.
WebGL command order makes earlier lookups observe the previous contents and
later lookups observe the completed replacement. The shared replacement counts
as a fixed store allocation.

Four child grids form one 511 by 511 grid after their duplicated shared edges
are counted once. Parent reduction maps parent sample `[i, j]` to child-grid
sample `[2i, 2j]` and applies the separable weights `[1, 2, 1] / 4` in each
dimension. At the outer boundary, coordinates are clamped to the boundary
sample. Invalid samples carry no weight and the remaining weights are
renormalized; an all-invalid neighbourhood produces an invalid parent sample.
The reduction shader binds the four child textures and routes each of the nine
reads to a child containing that sample, so it does not materialize the 511 by
511 grid. A sample on a shared edge is read from the east or south neighbour, or
from the west or north one when that is absent or invalid there.

Reduction continues through every ancestor up to the reference-frame node root.
This supplies coarser gsds without a direct rig draw at every intermediate LOD.
A unit retains its contributing rig identities and child generations. An
unchanged contributor set and watertightness retain the published unit and its
generation; rasterization and reduction into the replacement still run. Only
changed content is copied and published.


## 5. Lookup API

### 5.1 Obtaining / updating elevation samples

`ElevationStore` will be internal and owned by `Map`. Its update operation will
update a reusable sample set:

```ts
updateTerrainSamples(
    sampleSet: ElevationStore.SampleSet,
): Promise<boolean>;
```

The promise resolves to `true` when at least one sample changed.

The common sample-set fields will live on one base class. The internal
sample-set type is the discriminated union of its two variants:

```ts
namespace ElevationStore {
    export type Position = readonly [number, number];

    export abstract class SampleSetBase<Probes> {
        readonly sampleHeight: Float32Array;
        readonly sampleGsd: Float32Array;
        settled = false;
        generation = 0;

        protected constructor(
            readonly probes: Probes,
            public desiredGsd: number,
            count: number,
        ) {
            this.sampleHeight = new Float32Array(count).fill(NaN);
            this.sampleGsd = new Float32Array(count);
        }
    }

    export class GeographicSampleSet extends
            SampleSetBase<readonly Position[]> {
        readonly coordinateSpace?: 'geographic';

        constructor(probes: readonly Position[], desiredGsd: number) {
            super(probes, desiredGsd, probes.length);
        }
    }

    export class SpatialDivisionSampleSet extends
            SampleSetBase<Float64Array> {
        readonly coordinateSpace = 'spatial-division';

        constructor(
            probes: Float64Array,
            desiredGsd: number,
            readonly node: MapDivisionNode,
        ) {
            super(probes, desiredGsd, probes.length / 2);
        }
    }

    export type SampleSet =
        | GeographicSampleSet
        | SpatialDivisionSampleSet;
}
```

An absent `coordinateSpace` means geographic. Geographic probes use the tuple
representation. Spatial-division probes are interleaved XY in a `Float64Array`
which the worker transfers as one buffer. Tiled vector jobs use that variant to
avoid per-probe SRS conversion and reference-frame-node search. Monolithic jobs
use the geographic variant; node partitioning remains separate work.

The constructor allocates `sampleHeight` and `sampleGsd`, one entry per probe.
The store updates them in place. A `NaN` height means no retained covered value.
`desiredGsd` and `sampleGsd` are in ground metres for a geographic set and in
nominal node-SRS units for a spatial-division set (section 5.2). Sample gsds are
rounded to float32. `settled` is store-written after an update: every sample has
a height at better than twice the requested gsd. A zero-gsd set never settles.
The set's `generation` advances when an update changes a height or gsd.

The store-private reference table retains the answering tile key and unit
generation. Geographic sets additionally cache each probe's resolved node,
node-local coordinate, and projection scale factor. Spatial-division sets supply
the node and coordinate directly. A tile at any LOD is derived from the local
coordinate, so no tile path is stored. References neither retain nor pin a
resident unit.

A sample set represents one stable probe list. If those probes change, the
consumer creates a new sample set. The store keeps the reference table and the
set's scan state until the consumer disposes the set. While an update is queued
or running, the store keeps a transient request record so repeated calls for the
same sample set share the same promise; that record is discarded when the update
settles or the store is disposed.

For a packed spatial-division set, sample `i` reads XY from probes `2 * i` and
`2 * i + 1`; its sample count is half the typed-array length.

Clearing or disposing the store resolves pending updates with `false`, so no
update promise is left unsettled. A consumer that discards its sample set before
an in-flight update settles marks the set disposed, and the store drops that
update's writeback rather than writing into a released worker job.

### 5.2 gsd selection

The tile hierarchy is defined in the projected SRS of its reference-frame node.
A unit's gsd at LOD `lod` is:

```text
extentWidth = node.extents.ur[0] - node.extents.ll[0]
extentHeight = node.extents.ur[1] - node.extents.ll[1]
rootLod = node.id[0]
rootGsd = sqrt(extentWidth * extentHeight) / 256
gsd(lod) = rootGsd / 2^(lod - rootLod)
```

Unit gsd is nominal, in the reference-frame node's spatial division SRS.
Spatial-division sample sets request and read that unit directly. Geographic
sets request and read ground metres. At each geographic probe the store converts
the requested metre gsd to node units using the projection scale factor, and
divides the answering unit's gsd by that factor before writeback:

```text
nominalDesiredGsd = desiredGsd * scaleFactor
sampleGsd = nominalActualGsd / scaleFactor
```

`MapDivisionNode.scaleFactor()` supplies node units per ground metre, using the
geometric mean over the two axes. Its lazily built scale grid spans the node
extents; the store caches the interpolated factor with each resolved geographic
probe. The conversion is shared by lookup and probe population so both choose
the same target LOD.


### 5.3 Sample protocol

A set retains one stable probe list and its latest answers. Internal vector jobs
own their sets and request updates while draw traversal reaches their views.
Applications and the camera will register sets with `Map`, which requests
updates for every registered set each tick, outside the dirty-frame gate.
Registration copies the probe tuples. Releasing a set stops updates and cancels
pending writeback; its arrays keep their last values.

Ownership and requested resolution will be:

- tiled vector jobs: a `MapGeodata` owns a spatial-division set, activated by
  its `MapGeodataView`, at the tile's nominal side divided by `displaySize`;
- monolithic vector jobs: a `MapGeodata` owns a geographic set, activated by
  its `MapGeodataView`, with a ground-metre target derived from the highest
  rendered terrain LOD and projection scale at the selection center;
- camera: `MapCamera` owns registered geographic sets for nine probes from
  center to eye footprint, at `viewExtent / mapNavSamplesPerViewExtent`
  metres (four samples per view extent by default);
- waypoint owners: registered geographic sets at zero gsd; and
- area measurement and the terrain radar: registered geographic sets released
  by their owners when superseded or no longer needed.

The camera's coarse request is deliberate: a pan follows average relief rather
than every bump. Camera sets remain registered until a newer set has an answer;
the camera retains its accepted heights independently (sections 10.4 and 10.5).
Registered sets contribute to probe descent. Internal vector-job sets do not.

Monolithic geographic onboarding resolves nodes and converts coordinates once on
the main thread, caching the result. Monolithic layers are intended to carry few
coordinates; a layer large enough for onboarding to stall a frame needs the
separate spatial-division partitioning work.

#### Implemented state

Registered sets and view-driven vector sets are implemented.
`Map.geodataHeightcodingGsd()` converts the monolithic target from nominal
node-SRS units to ground metres at the selection center. This is an
approximation: projection scale varies across the set, and the highest rendered
LOD can belong to another node subtree. The store converts the common
ground-metre target to node units separately at each geographic probe.

### 5.4 Query execution

`updateTerrainSamples()` will scan the sample set and build a temporary batch of
samples that can change. A retained sample's reference describes its previous
answer, not the request, so it remains valid when `desiredGsd` changes. For a
geographic sample whose position is not yet resolved, the store first resolves
its reference-frame node and local coordinate. For a spatial-division sample,
the store derives the local coordinate directly from the set's node and packed
XY value.

A consumer may call every frame, but need not. The store skips a set checked
more recently than `mapElevationStoreSampleIntervalMs`, whose default matches
the elevation-pass interval, and resolves `false` without reading the store. The
elevation pass can publish a unit while the map has stopped drawing, though, and
the map draws only while something marks it dirty. The store therefore stamps
each set's scan with a store-wide published-unit generation and, when it turns a
caller away while that generation has since advanced, marks the map dirty. It
also marks the map dirty whenever it publishes a unit. A map that stopped before
the store answered keeps drawing until the caller's next post-interval scan
reads the answer it missed. A scan then uses each retained answer and unit
generation to build only the GPU work which can change that sample.

For each sample, the store calculates its ideal LOD from the nominal gsd formula
in section 5.2. In the following expression `desiredGsd` is in node units, after
conversion for a geographic probe:

```text
idealLod = desiredGsd === 0
    ? Infinity
    : max(rootLod, rootLod + floor(log2(rootGsd / desiredGsd)))
```

For a positive gsd no greater than `rootGsd`, `idealLod` identifies the finest
unit whose nominal gsd is at least `desiredGsd`. A coarser request clamps to
the node root. At zero, the ideal LOD is unbounded. The store tracks the deepest
LOD it holds and calculates:

```text
startLod = min(idealLod, deepestLod)
```

`startLod` only bounds the walk and does not change `idealLod`.

The store walks from `startLod` towards the node root in fine-to-coarse order.
Each resident unit carries a build generation stamped at commit (section 4.3),
and the reference table records the answering unit's generation. When the walk
reaches the retained answering tile it stops there, but re-reads that tile when
a resident unit's generation differs from the retained one, because a later
timed pass rebuilds the same tile ID and stamps a new generation (sections 4.3
and 6.5) as finer rigs contribute. An unchanged generation — the empty walk when
the retained tile is also the start tile — accepts the retained sample without
GPU work. If the retained tile is not encountered, the walk includes the node
root. The store records each resident unit encountered in fine-to-coarse order.
A watertight resident unit also ends the walk: it has no uncovered sample, so no
coarser unit can contribute. If none is resident, the sample is unchanged.

When `desiredGsd` grows — a consumer zooming out — `startLod` can fall below the
retained tile, so the walk does not encounter it and re-answers from a coarser
resident unit. A retained sample therefore re-targets to the requested
resolution; the store matches the request, it does not only refine.

The GPU lookup batch contains one pair for each submitted sample and resident
unit. Pairs are grouped by unit so each unit texture is bound once. The shader
bilinearly reads the four neighbouring stored heights and discards when any
non-zero-weight neighbour is invalid. Depth keeps the first covered answer in
fine-to-coarse order. A miss leaves the retained sample unchanged.

Sample preparation is bounded to 256-probe chunks and eight milliseconds per
tick. A scan shares node figures and tile ladders among its probes; it does not
retain those ladders between scans.

Readback is asynchronous. Chunks are no wider than the device limit and reuse
the result target; each has a transient pixel-pack buffer. `Map.update()` polls
fences outside the dirty-frame draw gate, so lookup completion does not depend
on rendering a color frame. When a chunk completes, answered samples are updated
in place in `sampleHeight` and `sampleGsd`, and the reference table takes the
answering unit and generation. Repeating an update for a sample set already
queued or running returns the same promise.


### 5.5 Public registered samples

`Viewer` will expose registration and release. Applications will read answers
synchronously from the returned set:

```ts
registerTerrainSamples(
    probes: readonly (readonly [number, number])[],
    desiredGsd: number,
): Viewer.TerrainSamples;

releaseTerrainSamples(samples: Viewer.TerrainSamples): void;

namespace Viewer {
    export type TerrainSamples = Map.TerrainSamples;
}
```

`Map.TerrainSamples` forwards the geographic set owned by `ElevationStore`. It
exposes copied, fixed `probes`, `desiredGsd`, the retained `sampleHeight` and
`sampleGsd` arrays, `settled`, and `generation`. Positions and heights use
section 3.1; both requested and returned gsd are ground metres. The arrays,
settled flag, and generation are store-written. Moving a probe requires a new
registration. Applications release a set when they no longer need updates.

`Viewer` validates finite probe coordinates and a finite, non-negative gsd at
registration. Internal sample operations trust their input contracts. The public
operation exposes neither spatial-division registration nor a promise which
applications must poll. The map drives updates until release or disposal.

### 5.6 Geodata worker protocol

The geodata worker will own vector parsing, source coordinates, authored height
offsets, delivered three-dimensional coordinates, coordinate conversion, and
render-job rebuilding. It interprets non-heightcoded geodata positions and
registers them with the main-thread store. The heightcoding protocol operates on
those positions independently of the delivered tile's encoding.

The worker will determine heightcoding from the payload per group:

- a planar group has no `bbox`; tiled coordinates are de-quantized against the
  tile extents into spatial-division XY, while monolithic coordinates are
  navigation-SRS positions used directly by the geographic set;
- a three-dimensional group with builder `heightcoding` entries uses those
  source positions and authored above-terrain offsets; a null entry keeps its
  authored three-dimensional position; and
- a plain three-dimensional group requires no terrain sampling.

Planar points and lines use the store. Planar polygon triangulation is outside
this RFC's scope; polygon rings require triangulation before entering the render
builders. Preserving delivered-only groups alongside sampled groups in one
payload is outside the accepted implementation scope; see
[backlog #76](backlog.md#backlog-76).

`mapHeightcoding` will be a construction setting with `store` (default) and
`legacy` values. It controls advertised delivery capabilities, not payload
interpretation. `store` advertises `heightcoding.client` on `layer.json` so the
tileserver can supply non-heightcoded geodata tiles. `legacy` requests
server-heightcoded delivery.
Either setting processes a received planar group through the store and renders a
payload containing only plain three-dimensional groups as delivered. The
compatibility mapConfig path continues to use `freelayer.json`; see
[layer-protocol.md](layer-protocol.md).

For a payload with sampled coordinates the worker sends one
`heightcoding-request` containing its job ID, coordinate-space discriminator,
and a transferred packed `Float64Array`:

- tiled: the reference-frame node ID and spatial-division XY; or
- monolithic: geographic XY, unpacked on the main thread into tuples for the
  geographic sample set.

Only a payload which sends this request becomes a retained worker job. A payload
which does not require client heightcoding follows the existing command-scoped
worker path and retains no parsed job or main-thread sample set.

The worker will keep a registry of retained heightcoding jobs keyed by geodata
job ID.

For tiled data, the main thread supplies the tile's reference-frame node ID,
extents, and SRS definition with the existing process command. The worker uses
them to produce spatial-division positions. For monolithic data, the worker
supplies navigation-SRS positions and the store performs geographic onboarding.
Main-thread geodata code performs no coordinate conversion.

For a retained job, the worker keeps each coordinate's store position and latest
height in typed arrays, and each group's feature topology and properties without
coordinate arrays; it rebuilds the geometry from those for every publication and
drops it again. A tiled transferred array is a packed copy for store lookup, not
the worker's only coordinate storage. The main thread creates the sample-set
variant named by the request and retains it until the geodata job is released,
or, for a tiled job, until its set settles at the tile's fixed target gsd
(`mapTiledGeodataDisposeOnSettled`), after which a later view re-parses the
cached payload. Store-sampled coordinates never fall back to delivered heights.
Authored three-dimensional coordinates within a sampled group keep their own
geometry; a pending replacement leaves the previous complete result visible.

Publication starts on the first update with any answered coordinate. An
unanswered sampled coordinate takes the height of the nearest answered
coordinate in its group. A group with no seed is omitted until it receives an
answer. Later answers replace carried heights. This permits buffered tile
features and monolithic positions beyond current store coverage to coexist with
visible sampled geometry without waiting for the whole payload to settle.

During motion, sample updates are held until the view's readiness demand has
persisted for one second. Initial and stationary views proceed immediately.
Registration leaves the worker free while it waits for those heights.

When draw traversal reaches a tiled view, the main thread updates its set at the
tile-side-over-`displaySize` gsd. When the monolithic view is reached, it
updates its whole geographic set at the ground-metre target described in
section 5.3. On either path, when answers change, the main thread sends one
`heightcoding-update` with the job ID, a monotonically increasing revision, and
transferred typed arrays containing changed coordinate indices and heights. The
first update may contain the complete answer. The worker retains the latest
heights, ignores an older revision, and rebuilds render geometry from its
retained positions and topology. A monolithic rebuild replaces the complete view
atomically.

A geodata worker admits at most `mapGeodataMaxPublications` outstanding
publications, height updates and retained rebuilds alike, the rule legacy
parsing has through the processor's busy flag. A job claims the slot before it
scans its set; a refused height send is owed and retried on the set's later
store answers, a refused rebuild by the view's next draw, and the job does not
settle while a send is owed. The slot is returned when the output commits or the
job is released. An output whose view changed while it was in flight is
discarded as it arrives and returns the slot with its last message; the next
view requests its own rebuild. Releasing a slot redraws the map so a waiting job
asks again.

`MapGeodata.killGeodata()` sends the release command when its resource-cache
entry is evicted or the `MapGeodata` is explicitly destroyed. Release deletes
the worker registry entry, including its retained positions, topology, height
values, and rebuild state, and disposes the main-thread sample set. A transient
`MapGeodataView` destruction does neither: a replacement view reuses the job by
sending `publish-retained`, which regenerates render commands from the worker's
retained positions, heights, and topology. Worker termination releases any
entries which remain during map or surface teardown. An in-flight store readback
or worker rebuild checks the job ID and revision before publishing its result.

The release command is lifecycle cleanup, not a third heightcoding data path.

There is no main-thread geodata parser, geodata coordinate converter, or
geometry rebuilder. There is no `SharedArrayBuffer`: the protocol transfers one
coordinate buffer and later update buffers. Shared memory is considered only if
measurement shows transfer or duplicate storage to be material.

#### Implemented state

Requests for non-heightcoded geodata tiles, payload-selected heightcoding,
seed-based publication, readiness persistence, and bounded publications are
implemented. Delivered-only groups in mixed sampled/3D payloads can be omitted;
preservation is deferred under [backlog #76](backlog.md#backlog-76). Planar
polygons are omitted before heightcoding pending
[backlog #67](backlog.md#backlog-67).

The implementation also accepts Mapbox vector tiles (MVT). This is additional
functionality, not a requirement of this RFC or its acceptance gates.


## 6. Population and lifecycle

### 6.1 One traversal, three sinks

Elevation population will invoke the existing terrain traversal with an
elevation sink. Color and depth passes will use the same traversal with their
own sinks.

The traversal remains responsible for terrain composition:

- reference-frame node traversal and application of pass descent decisions;
- terrain-source order and the rule which stops lower-priority sources;
- natural-leaf and fallback selection from the pass descent;
- metanode requests and rig-loading permission from those decisions;
- child-coverage folding, coverage masks, and watertightness; and
- the coverage result returned to the parent.

A sink is responsible for producing one kind of output from the tiles selected
by that policy:

- readiness of a particular render rig for its output;
- render-target and shader selection;
- the tile draw itself; and
- output-specific effects such as color credits and draw statistics.

Each pass will supply a `TerrainDescent` beside its sink. It answers whether a
tile is culled, whether finer detail is wanted, whether a fallback may fetch,
and whether an ancestor must cover a culled tile's area. Color and depth use
`ViewDescent`: selection-camera visibility and screen-space texel fit, with
structural descent braking and the configured fallback cadence. Elevation uses
`ProbeDescent`, combining that view policy with registered probes (section
6.4).

A sink does not decide descent or source priority. The descent changes which
tiles a pass needs; the common traversal still composes their sources and
coverage. This preserves one terrain-composition implementation.

### 6.2 Sink contract

`drawTerrainTraversal()` will receive a pass containing its sink, descent, and
optional color accounting. The traversal requests metanodes for tiles it
reaches. Natural leaves may load rigs; a fallback may load when its descent
permits, or when a front surface needs to cover a watertight-fit stop behind it.
Other fallback checks use `doNotLoad`. Rig readiness retains the existing
`MapStats.gpuRenderUsed` accounting.

Color traversal state also supplies its draw generation and node and metatile
counters. The traversal updates legacy tile and metatile generation fields and
publishes counters only when that color accounting is present. Depth and
elevation omit it, so they cannot overwrite the inspector's color-frame state.

GPU cache eviction will be suppressed for the duration of the whole traversal,
for all three sinks. Otherwise a tile can lose its mesh between the moment the
traversal accepts it for drawing and the draw itself: readiness checks go on
loading textures, an upload can evict, and what it evicts may be the mesh about
to be drawn.

The sink contract is an internal structural type with two required operations
and two optional node hooks:

```ts
type TerrainTraversalSink = {
    beginNode?(tileId: TileId): void;
    isReady(
        rig: TileRenderRig,
        readiness: TileRenderRig.ReadinessLevels,
        priority: TileRenderRig.Priority,
        options: TileRenderRig.IsReadyOptions,
    ): boolean;
    draw(
        tile: MapSurfaceTile,
        rig: TileRenderRig,
        maskTexture?: GpuTexture,
    ): void;
    endNode?(tileId: TileId, covered: boolean, watertight: boolean): void;
};
```

The three concrete sinks are stateful classes which satisfy this type
structurally. They require no common base class or TypeScript `interface`. Each
captures its dependencies when constructed and owns render-target selection.
`readiness` and `options.doNotLoad` are decisions made by the traversal.

Rig ownership and selection remain in the traversal. It creates or rebuilds the
current rig under the existing tile lifecycle, asks the sink whether that rig is
ready, and falls back to the last rig only when the current rig is not ready.
The last rig is checked at fallback readiness. If neither rig is ready, the
traversal suppresses lower-priority surfaces at that node. Structural and
malformed geometry contributes no coverage. After a sink draws the selected rig,
the traversal applies watertightness or adds that rig's footprint to its
coverage mask.

The current-then-last sequence affects fallback and coverage, so it is shared
traversal policy. The sink supplies only the output-specific readiness test used
by that sequence.

`beginNode()` runs during backtracking after child recursion and before any
post-child return or fallback draw. It therefore runs before the all-off-screen
return, the children-covered return, and the watertight surface-loop return.
`endNode()` receives whether the completed node has coverage and whether that
coverage is watertight; it exposes no other traversal state to the sink. Every
node for which `beginNode()` ran reaches `endNode()` exactly once on each of
those returns and on the final partial-or-empty path. A node with neither a draw
nor a published child commits nothing; a node covered by published children can
commit reduction without a fallback draw. Color and depth omit both hooks.

The three sinks apply the contract as follows:

- `ColorTerrainSink` uses normal rig readiness and `TileRenderRig.draw()`. It
  owns imagery and mesh credits, color draw statistics, and terrain debug
  drawing.
- `DepthTerrainSink` uses mesh-only readiness and
  `TileRenderRig.drawDepth()`. It writes only the depth hitmap and performs no
  color-pass effects.
- `ElevationTerrainSink` uses mesh-only readiness and draws unexaggerated
  height through external UV. Its rig-loading permission comes from the
  descent. It performs no color-pass effects.

The elevation sink uses the node operations to implement complete unit
replacement. At `beginNode()`, it clears a replacement once and reduces any
published child units into their quadrants. Calls to `draw()` then compose the
selected fallback rigs through the coverage mask supplied by the traversal. At
`endNode()`, it commits a replacement when `covered` is true and discards it
otherwise, and records the unit as watertight only when both `watertight` and
its reduced children are watertight. A watertight unit ends the fine-to-coarse
lookup walk (section 5.4). Child tile IDs are derived from the current tile ID;
the sink does not traverse terrain trees or interpret child coverage.

A rig that fails to draw voids the whole replacement, and the resident unit
stays until a later pass builds a complete one. A partial replacement would
carry a hole that no sample can tell from measured ground.

Mask creation stays in the traversal. Materializing a mask may change the GPU
target, so each sink restores its own target immediately before drawing.

### 6.3 Pass entry points

The caller will select the sink through the pass rather than global state:

```text
color frame:
    frame setup -> terrain traversal(color sink) -> geodata -> overlays

depth update:
    depth setup -> terrain traversal(depth sink) -> hitmap readback

elevation update:
    elevation setup -> terrain traversal(elevation sink)
```

The depth and elevation paths will not call the complete `Map.draw()` method.
They initialize only the camera, renderer state, and target required by their
pass. Geodata, atmosphere, labels, credits, and overlays are reached only by the
color-frame entry point. Those outer operations remain outside the terrain
sinks.


### 6.4 Timing, probes, and resource demand

The store will be present after the reference frame is ready. There is no enable
setting. `Map` will refresh registered sets and advance preparation and readback
each tick, outside the dirty-frame draw gate. Vector jobs request their own
updates opportunistically while their views need them.

`mapElevationStoreUpdateIntervalMs` is a runtime setting, default 1000 ms,
bounding elevation-pass starts. Zero makes every animation frame eligible. A
pass requires sample-update demand since the previous pass and a non-empty
terrain source list; without demand the store is dormant. A request against an
empty store arms a pass without scanning. A request does not bypass the pass
interval or the per-set scan interval. A runtime change applies at the next
eligibility check. An admitted pass uses the selection camera whether or not a
color frame was drawn.

Registered sets will extend population through `ProbeDescent`. For each probe,
the store resolves its requested LOD by the lookup rule, clamped to LOD 24; zero
gsd asks for that deepest representable LOD. It records whether each containing
tile is finer, coarser, or exactly at the requested LOD. Multiple probes can
give a tile several kinds of interest.

- A tile at or above a probe's requested LOD is not culled, even off screen.
- A tile descends if a probe needs finer detail or the view sees it and needs
  finer detail. A watertight coarse tile cannot stop requested probe descent.
- At a probe's requested LOD the tile may fetch its mesh, as a natural leaf or
  a fallback. Other fallback draws do not proactively fetch for elevation;
  coarser units come from reduction.
- When a finer tile is culled but contains a probe requesting a coarser tile,
  its area remains a gap which that ancestor must cover. Off-screen status
  cannot falsely satisfy that ancestor's coverage.

The traversal uses the normal metanode and rig loading machinery. Elevation
readiness requires only the mesh and can therefore precede color readiness.
`mapElevationStoreFallbackDraws` is a runtime setting, default true. It allows
resident, non-fetching fallback meshes to supply interim heights while finer
tiles load. With it off, the elevation sink declines those fallback draws;
natural leaves and fetching fallbacks remain eligible.

Internal vector sets do not contribute probe interest. Their demand arms
population of the current view, and their lookups add no requests for positions
beyond that population. Registering off-screen probes deliberately creates
terrain demand, including potentially deep demand at zero gsd.

### 6.5 Lifetime

`Map` will construct the store when its reference frame is ready and dispose it
before the renderer. Map disposal, replacement of the reference frame, and a
terrain source-list change clear every unit and pending readback.

Vertical exaggeration, imagery, atmosphere, and lettering do not clear the
store. Ready terrain resources are immutable; when a different rig or a new
child generation contributes, the next admitted pass publishes the changed unit.
Retained geographic resolution metadata and accepted sample values survive a
source-list reset; pending work is cancelled and unit references are rechecked
against new build generations.

A geodata job which requests heightcoding owns its internal sample set from the
worker's registration until normal geodata eviction or destruction. Tiled jobs
use the spatial-division variant; monolithic jobs use the geographic variant.
Disposal removes the main-thread registration and releases the worker's retained
parsed job. Other geodata has neither retained object.


## 7. Memory and eviction

`mapElevationStoreGPUCache` will be a `construction` setting which sets the
maximum GPU memory owned by the store in MiB for a FullHD canvas at pixel ratio
1 and defaults to 96. `Map.cacheBudgets` scales it, like the resource and GPU
caches, by the canvas area at the resolution the map renders tiles at, floored
at 24 MiB and capped at `mapCacheScaleMax` times the baseline; the store reads
the scaled value once when it is built. Fixed replacement and lookup resources
are reserved from the limit before resident units are admitted.

With maximum texture width `W`, the reserved allocations are:

- one 256 by 256 replacement texture at two bytes per texel:
  `131072` bytes;
- its 256 by 256 depth attachment at four bytes per texel:
  `262144` bytes;
- one two-row `RGBA8UI` lookup result attachment at four bytes per texel:
  `8 * W` bytes;
- one matching two-row lookup depth attachment at four bytes per texel:
  `8 * W` bytes;
- one transient pixel-pack buffer for the two result rows: `8 * W` bytes; and
- one reusable lookup point-input buffer with 16 bytes per record:
  `16 * W` bytes.

The total logical reservation is:

```text
393216 + 40 * W bytes
```

At a common `W = 16384`, that is 1 MiB and leaves room for 760 resident units
in the 96 MiB default.

Unpinned units will use least-recently-used eviction. Building a unit and
returning a successful lookup both move it to the front of the LRU list. The
least recently built or queried leaf unit is removed first. A parent remains
while it has a resident child. Reference-frame node root units are pinned after
they obtain coverage, so every visited node retains its coarsest available
field.

When the reference frame is parsed, `Map` calculates a minimum effective budget:
the fixed allocation and one unit for every reference-frame node root. The
reference frames documented in [reference-frames.md](reference-frames.md) have
at most six nodes, so root textures reserve at most 0.75 MiB. If the configured
value is smaller, the store warns once and raises its effective budget without
changing the reported construction setting. This preserves the coarse-result
guarantee without failing map creation.

Before allocating a resident unit, the store evicts eligible units until it
fits. If the pinned roots leave insufficient space, that unit is skipped until a
later pass. Allocated resources never exceed the effective budget.

Eviction releases only the GPU unit and its metadata. It does not change a
sample already held by a consumer. The store owns no persistent CPU copy of the
height fields. In addition to unit textures, the store owns one shared 256 by
256 replacement texture and depth attachment, one two-row lookup color and depth
target, one transient pixel-pack buffer, and one point-input buffer. The lookup
allocations are capped by the device's maximum texture width. Store CPU memory
consists of unit and contributor metadata, weakly held per-set resolution and
scan state, and transient update records. `Map` retains registered sets until
release; consumers retain completed samples.


## 8. Future node height ranges

Node height ranges are outside this RFC's scope. The store representation will
support reducing each tile's finite samples to a minimum and maximum and caching
that pair on the CPU under the same tile ID. Missing pairs fall back to the
reference frame's global range, weakening culling without rejecting valid
geometry. The pair describes the canonical store field, including VHR opening
when configured; it does not replace terrain-rendering bounds.

Reusing terrain traversal for vector selection is another direction, requiring
metanode operations to be separated from the shared traversal. That change is
also outside this RFC's scope.

### Implemented state

Node minimum and maximum heights are not implemented.

## 9. Future VHR morphological opening

Morphological opening will be an optional step after a VHR terrain input has
been rasterized to a staging height field and before that field is composed into
the store. The input can be a mesh or a raster source. Opening is not a lookup
mode and does not apply to ordinary DEM terrain.

The operation is erosion followed by dilation over valid samples. Only the
opened field is committed; the unfiltered staging field is released. Coarser
units and future node ranges are derived from the opened field.

The [VTS height-map implementation][vts-heightmap] is the prior art. Its
separable erosion and dilation ignore invalid neighbours and retain invalid
centres. The tileset production code converts the configured physical radius to
pixels before running the operation. The VHR extension requires those semantics.

### Implemented state

Opening shaders and configuration are not implemented. The store retains no
separate raw VHR field.


## 10. Implementation and validation sequence

The foundation will precede four application gates: waypoint placement, vector
heightcoding, terrain-relative camera altitude, and pan motion. Each gate
requires manual acceptance before work proceeds to the next. Implementation
alone does not close a gate or change the RFC status to `Implemented`.
Diagnostics explain failures but do not replace application validation.

### 10.1 Foundation: explicit traversal sinks

#### Objectives

Use the explicit color, depth, and elevation sinks in section 6. Keep terrain
selection in one traversal and keep auxiliary passes out of the complete color
frame.

#### Validation criteria

Run the three canonical public screenshot cases sequentially, exercise depth hit
testing, and run the matched `complex-terrain` performance capture.

#### Implemented state

The sink extraction, `drawChannel` removal, and explicit pass entry points are
implemented and accepted in round 7.

### 10.2 Gate 1: waypoint

#### Objectives

Deliver the elevation-store sample protocol and its public Viewer counterpart
for one retained waypoint sample set, and drive the waypoint demo from that
sample set. The gate does not heightcode geodata.

#### Validation criteria

The waypoint demo at the Mount Whitney position `[-118.302348, 36.560197]` must
appear on rendered terrain, retain its last height while an update is pending,
and follow later store updates without errors. Registration creates probe demand
under section 6.4, including off-screen terrain demand; lookup reads only
resident units.

#### Implemented state

Elevation population, resident units, lookup, asynchronous readback, LRU
eviction, registered public sets, and waypoint adoption are implemented. Gate 1
was accepted in round 7; the public registration changes are accepted in
round 8.

### 10.3 Gate 2: client geodata heightcoding

#### Objectives

Deliver client-side heightcoding of tiled and monolithic vector layers through
the worker protocol in section 5.6, with negotiated `legacy` and `store`
delivery modes. `mapHeightcoding` defaults to `store`. Planar payloads and
builder terrain-relative coordinates use the store; plain three-dimensional
payloads render as delivered. The setting controls capability negotiation.

Tiled jobs use spatial-division sets; monolithic jobs use geographic sets.
Main-thread vector code performs no parsing, vector SRS conversion, or geometry
rebuild. Sample updates follow active draw views without registering their
coordinates as off-screen probes. The client can request non-heightcoded
geodata tiles through capability negotiation; vector metatiles remain.

#### Validation criteria

Visual inspection compares `legacy` and `store` separately on tiled and
monolithic layers through movement, rapid zoom-out, zoom-in, and terrain LOD
changes. Store-sampled geometry must remain attached to rendered terrain, settle
after movement stops, and retain the previous complete worker result while a
replacement is pending. A view outside the current draw traversal must not
request a sample update.

At 1920 by 1080, `store` must not reduce matched measured FPS by more than ten
percent against `legacy` on either the tiled or monolithic path. The gate uses
the `a-3d-mountain-map` mapConfig with its `vector-tiles` and `vector` free
layers, loaded through the compatibility library. The tiled capture includes a
rapid zoom-out through changing terrain LODs. The monolithic capture includes a
zoom which raises the highest rendered terrain LOD. The gate fails if either
path exceeds the bound or if smooth rendering is obtained by leaving height
updates or worker rebuilds unsettled.

A path is settled when, for every active heightcoding job, the worker has
applied the latest revision the main thread sent and its rebuild queue is
drained. The matched FPS capture is taken only in the settled state, and each
path records the time to settle after motion stops. This keeps worker lag from
passing the FPS bound while the same cost sits unprocessed behind the render
loop.

Diagnostics verify that each heightcoded payload sends one coordinate
registration, tiled requests use spatial-division coordinates, monolithic
requests use geographic coordinates, later messages contain only changed
heights, and eviction releases both worker and main-thread state. A payload
which does not request heightcoding retains neither state. Large coordinate sets
should use the spatial-division variant when one node applies. Spatial-division
coordinate sets and height payloads use transferred buffers. The main-thread
profile must contain no geodata parser, geodata-specific coordinate conversion,
or geodata geometry rebuild. Diagnostics expose the per-job applied revision and
worker rebuild-queue depth, so the settled state is observed rather than judged
visually, and record the `geodata` layer's coordinate count so the monolithic
acceptance does not rest on a small fixture.

Gate 2 is accepted only after its temporary heightcoding diagnostics are
removed. Publication code must contain no `__EHC_INSTRUMENT__` blocks,
`globalThis.__ehc` counters, heightcoding-shadow reports, or heightcoding log
messages. The final matched capture runs after this removal.


#### Implemented state

The worker/main split and the protocol in section 5.6 are implemented. Gate 2
was accepted in round 7; its subsequent payload and delivery contracts are
accepted in round 8, with mixed sampled/3D group preservation deferred under
[backlog #76](backlog.md#backlog-76). The monolithic gsd conversion is
implemented as described in section 5.3. Small-budget frame-rate work remains
tracked by [backlog #66](backlog.md#backlog-66).

### 10.4 Gate 3: terrain-relative camera altitude

#### Design

`MapCamera` will own the current center terrain height and the accepted heights
of nine registered probes from center to eye footprint. It reads their arrays
synchronously each tick; `Map` drives asynchronous store updates. The request is
`viewExtent / mapNavSamplesPerViewExtent` ground metres. Geometry changes
register a replacement probe set. Sets are read oldest first so newer answers
win, and older sets are released only once a newer one has an answer. Newer
unanswered sets remain registered. A missing sample keeps its last accepted
height; a changed center height invalidates geometry and marks the map dirty.

The camera's altitude reference is `datum` or `terrain`. The legacy position
codec maps `fix` and `float` to those references. Switching reference preserves
the eye position using the accepted center height. Public coordinate conversions
and hit coordinates will use datum heights; consumers requiring terrain height
register samples explicitly. See [camera.md](camera.md).

#### Acceptance criteria

Use `simple-terrain`, `complex-terrain`, and `full-terrain` to switch altitude
references, move the center, and vary view extent. Terrain-relative altitude
must preserve its authored above-terrain offset while that reference is active
and later answers arrive; reference changes must preserve the eye. The default
map observer may settle a terrain-relative position to datum altitude when idle,
even when the position was set programmatically. Zoom changes the sampling
resolution, so fixing the settled datum height prevents vertical movement.
Check requested and returned gsds in metres across projection scale changes,
including overlapping node extents.
Observe settlement and retained-height continuity without synchronous readback.

Acceptance compares camera altitude against store samples and public rendered
terrain, at the camera's deliberately coarse requested resolution. The operation
must issue no navigation-tile requests.

#### Implemented state

Camera terrain sampling and datum-only coordinate conversions are implemented
and accepted in round 8. The navigation-tile comparison path is removed;
acceptance uses store samples and rendered terrain.

### 10.5 Gate 4: pan motion

#### Design

Pan will switch the camera to the terrain altitude reference and move its
center. It will inherit gate 3's accepted heights and registration lifecycle. A
moving camera can register a new nine-probe set every frame; sets remain active
until a newer set is answered, so motion does not cancel every pending readback.
Each set shares its own in-flight promise and scan throttle.

Once the map observer is idle and pan inertia has ended, it will switch
terrain-relative altitude to datum once `camera.terrainSettled` is true: only
one current set remains and it is settled. The switch preserves the eye, keeping
later zoom-dependent terrain requests from changing datum altitude. This policy
also applies to a programmatically supplied terrain-relative position; it does
not depend on a preceding drag.

The camera clearance constraint will use the nine accepted probe heights to
choose an allowed pitch. It stands down while a probe lacks any accepted height.
The migration will preserve the camera's terrain-clearance behavior during
motion; improving the clearance constraint is separate work.

#### Acceptance criteria

Pan continuously over steep terrain in `complex-terrain` and `full-terrain`,
including direction reversals with pending readbacks. Check that accepted
heights change during motion rather than freezing until it stops, that older
sets are released after newer answers, and that pending work completes after
motion stops. Check the return to datum altitude after settlement and eye
continuity through that switch. Repeat the matched `complex-terrain` FPS check
with continuous pan input and observe retained-sample age and gsd.

Terrain clearance must match the navtile-based behavior, and the camera must
not jump when a new sample arrives. Pan must issue no navigation-tile requests.
The RFC reaches `Implemented` only after all application gates have been
accepted.

#### Implemented state

Pan migration, retention of pending sample sets, and return to datum altitude
after settlement are implemented. Navigation-tile client readers, URL ownership,
and configuration are removed. Gate 4 is accepted in round 8.

The clearance criterion is met: behavior is identical to the navtile-based
version. [Backlog #73](backlog.md#backlog-73) tracks future improvement of the
clearance constraint and does not block this gate.

## 11. Source changes

Source ownership will be:

| File | Responsibility |
|---|---|
| `src/map/elevation-store.ts` | units, geographic and spatial-division sample sets, lookup, readback, and LRU |
| `src/map/color-terrain-sink.ts`, `src/map/depth-terrain-sink.ts`, `src/map/elevation-terrain-sink.ts` | color, depth, and elevation sink implementations |
| `src/map/refframe.js`, `src/map/refframe.d.ts` | resolve worker node IDs and retain nominal-gsd helpers |
| `src/map/division-node.ts` | reference-frame-node projection scale for geographic gsd |
| `src/map/map.ts` | store ownership, worker sample registrations, explicit passes, fence polling, cache budgets from the canvas, and registered sample lifetime |
| `src/map/draw.js` | invoke the depth entry point without the complete map draw |
| `src/map/draw-traversal.ts` | define the sink contract, retain traversal policy, consume pass-owned descent and accounting, and dispatch selected rigs to a sink |
| `src/map/tile-render-rig.ts` | rig readiness and unexaggerated height drawing |
| `src/map/surface-tree.js`, `src/map/draw-tiles.js` | terrain traversal entry points |
| `src/renderer/renderer.ts` | initialize each terrain pass without a global channel |
| `src/renderer/gpu/device.ts` | compact two-row result target, pixel-pack buffer, and fence operations |
| `src/renderer/gpu/texture.ts` | 16-bit unit texture and byte accounting |
| `src/renderer/shaders/elevation-*.glsl` | rasterization, reduction, and lookup |
| `src/map/view-descent.ts`, `src/map/probe-descent.ts` | view and registered-probe descent policies |
| `src/viewer/viewer.ts` | validated public sample registration and release |
| `src/viewer-config.ts` | store intervals, fallback draws, cache budget, publication cap, and delivery settings |
| `demos/waypoint/waypoint.js` | gate-1 consumer |
| `src/map/geodata-heightcoding-job.ts` | own the main-thread sample set, worker-job lifecycle, and publication route |
| `src/map/geodata-processor/worker-heightcoding.ts` | retain and release heightcoded jobs, prepare SDS or geographic coordinates, apply heights, and rebuild |
| `src/map/geodata-processor/worker-main.js` | dispatch payload-selected heightcoding |
| `src/map/capabilities.ts`, `src/map/style.ts`, `src/map/free-layer.js` | advertise client heightcoding and request non-heightcoded geodata tiles through the layer document |
| `src/map/geodata-processor/processor.js` | route job messages, transfer packed buffers, and bound outstanding publications |
| `src/map/geodata.js` | own the worker job ID and internal sample set; release both from `killGeodata()` |
| `src/map/geodata-view.js` | activate tiled and monolithic sample updates and publish completed worker output |
| `src/map/geodata-builder.js` | preserve monolithic source-coordinate metadata for worker heightcoding |
| `src/viewer/ui/control/measure.js`, `src/inspector/input.js` | registered area and radar probes |
| `src/map/camera.ts`, `src/map/position-codecs.ts`, `src/map/convert.js` | camera probe ownership, altitude references, and datum-only conversions |
| `src/viewer/control-mode/map-observer.js` | terrain-relative pan and settled return to datum altitude |

Descent and output vary by pass; source composition and reference-frame routing
remain shared. `Viewer` exposes registered answers through the canonical
terrain-sample type, rather than the store itself.


## 12. Alternatives

### Continue using navigation tiles

Rejected as the common height source. They duplicate terrain elevation, can stop
at a coarser LOD than the mesh, and omit delivered coverage. They do not
represent the composed terrain selected by the client.

### Continue server-side vector heightcoding

Rejected as the vector direction because it requires server DEM sampling for
planar vector coordinates. It remains a negotiated delivery option; client
heightcoding is the default direction.

### Query mesh triangles on the CPU

Rejected. It requires a CPU spatial index over retained irregular geometry,
duplicates GPU mesh residency, and does not provide the gsd hierarchy needed for
filtered lookup.

### Build the height field on the CPU

Rejected. Converting irregular meshes to a regular field is rasterization. The
GPU already owns the mesh and performs that operation directly.

### Keep geodata heightcoding on the main thread

Rejected. The geodata worker already parses the payload and builds render jobs.
Parsing it again on the main thread, converting its coordinates there, rewriting
it, and sending it back to the worker duplicates ownership and blocks
color-frame progress during the bulk workload.

### Submit tiled coordinates as geographic positions

Rejected. A tiled payload belongs to one reference-frame node and the worker
already has to interpret its coordinates. Supplying that node's spatial division
coordinates lets the store enter its tile walk directly; geographic submission
would add an SRS conversion and node search which provide no new information.

### Share coordinate and height memory between threads

Rejected until measurement requires it. Transferred `ArrayBuffer` payloads give
each message one owner without copying on delivery. `SharedArrayBuffer` would
add cross-origin-isolation and synchronization requirements to data which does
not need concurrent mutation.

### Add a separate elevation traversal

Rejected. It would duplicate the draw traversal's descent, fallback, source
order, and coverage rules. The shared traversal with explicit sinks preserves
one implementation of those rules.

### Add an elevation draw channel

Rejected. A third `Map.drawChannel` value would extend mutable pass state and
add elevation branches beside the existing color and depth branches. Explicit
sinks remove those branches from traversal and prevent auxiliary passes from
entering the complete color-frame draw.

### Build an ordered tile list before rasterization

Rejected for this change. Coverage masks and fallback draws are resolved while
the recursive traversal backtracks. Retaining an ordered list would also have to
retain that intermediate coverage state. Sinks separate rasterization from
selection without introducing another representation of the traversal result.

### Let lookup load terrain

Rejected for the lookup operation. Lookup reads resident units. Registered
probes instead add population demand through the common terrain traversal, whose
loader, priority, and source composition remain shared.

### Use floating-point render targets

Rejected while they require optional WebGL extensions. `R16UI` units and the
`RGBA8UI` lookup result are renderable and readable in core WebGL2, and the
explicit four-sample filtering is outside the color render loop.

### Store float32 samples

Rejected. The shader reconstructs height with about a metre of float32 noise
(section 3.2), so a four-byte sample preserves noise, not information. A 16-bit
sample halves the store's memory for the same coverage.

### Store half-float samples

Rejected. A half float carries an 11-bit significand, so its step is 2 m between
2048 and 4096 m and 4 m above that, coarser than the reconstruction itself and
dependent on the height. A linear 16-bit integer has one step across the whole
range.

### Quantize over a per-unit height range

Rejected. A per-unit range needs metadata beside every unit, a pass to find the
tile's extremes before its samples can be written, and rescaling when reduction
merges children with different ranges. The reference frame's declared range
already bounds every stored height (section 3.3), and the resulting step is
below the float32 noise floor, so a finer per-unit step would resolve nothing.

### Retain raw and opened VHR fields

Rejected. No consumer needs the raw VHR field. When opening is configured, the
opened result is the canonical stored terrain.

[vts-heightmap]:
https://github.com/cartolinadev/vts-libs/blob/1285bd1c0196bd96735f63494cfcad9f3baab447/vts-libs/vts/heightmap.cpp
[vts-navtile-encoding]:
https://github.com/cartolinadev/vts-libs/blob/1285bd1c0196bd96735f63494cfcad9f3baab447/vts-libs/vts/opencv/navtile.cpp#L66-L117


## Review round 1

The design holds together: one traversal with explicit sinks, a UV-space
composition that reuses the existing coverage masks, and a lookup that
stays off the color render loop. The notes below are the places where the
text does not yet survive contact with `draw-traversal.ts`, the frame
uniform, or the existing reference-frame code.

### Direction

This is the right next change, and the right one now.

It deletes a concept rather than modelling one better. A navigation tile
is a second, separately produced representation of the same physical
surface as the mesh, and two representations will disagree forever; no
amount of ranking or lod-hinting in `MapMeasure.getSurfaceHeight()` closes
the 117 m at Mount Whitney, because the field genuinely stops at lod 7
there. Answering from the geometry the GPU actually rasterized removes the
disagreement instead of tuning it.

It is also on the critical path to the vector redesign, which is the
larger prize. Server-side heightcoding is what forces the tileserver to
decode every vector tile, sample a DEM, and emit a bespoke geodata format
with its own metatiles. Client elevation is what makes ordinary
two-dimensional vector tiles usable directly. That is the difference
between a VTS client and a web map library, and nothing else on the
backlog unlocks it.

The mechanism follows from that: the GPU already owns the mesh, so
rasterizing it into a regular field is the cheap operation and any CPU
alternative rebuilds mesh residency and a spatial index to get less.
Section 13 argues this honestly. Reusing the draw traversal rather than
writing a second one is the same judgement applied one level up, and the
sink extraction pays for itself independently: `drawChannel` is mutable
pass state read from five legacy modules, and removing it is worth doing
whether or not a store ever lands.

Three reservations.

**Gate 1 is not "the waypoint".** It is a new GPU resource class with its
own LRU and budget; asynchronous readback machinery the codebase does not
have in any form (no `fenceSync` and no `PIXEL_PACK_BUFFER` anywhere in
`src/`); three new shaders; a traversal-wide refactor; possibly a
`refframe.js` migration; and a new public API — validated by one marker
landing on one summit. The gating discipline is right, but four fifths of
the risk sits behind the weakest acceptance test. Consider splitting it:
the sink extraction and `drawChannel` removal are a behaviour-preserving
change that the existing screenshot and performance runs already validate
on their own, and landing that first leaves gate 1 as the store alone.

*Adopted. Section 11 now lands the sink extraction and `drawChannel` removal
as a separately validated foundation commit before gate 1 adds the store.*

**The store is a cache of the current view, and consumers carry the
consequence.** Because population rides the frustum-culled traversal, a
query can always miss, so every consumer needs the same retain-last-value,
compare-height-and-gsd, refresh-after-settle protocol. The design text
specified it three times — waypoint, map position, pan — and the vector
source would add thousands of coordinates. That protocol is
now a load-bearing convention of the library with no single owner. Either
name it and implement it once, or say plainly that gate 2 must make that
shared coordinate-set machinery carry the visible vector workload.

*Partially adopted. Section 6.1 names the retained-sample protocol and section
11.3 makes geodata heightcoding its main coordinate-set consumer. Map position,
pan motion, and application geometry still react differently to a changed
value, so the low-level store operation remains a query rather than a retained
sample owner.*

**The 1000 ms interval is the one number in the design with nothing behind
it.** It does not set the latency of terrain following: a pan query
resolves through the fence path in a few animation ticks, and the store
only has to *cover* the position, not have been rebuilt recently. Coverage
during pan is better than the interval suggests, because composition is in
tile UV space with no scissor — a drawn rig writes its whole footprint
into the unit, so every visited tile contributes coverage well past the
viewport, and each coarser ancestor extends it further. Panning inside
that buffer is answered from resident units, and answering from a coarser
gsd is what `mapNavSamplesPerViewExtent` already does deliberately today.

What the interval does set is how long a newly covered or newly refined
region waits before it enters the store at all — fast motion into terrain
no pass has visited, where the best resident answer is a distant ancestor.
That is still better than the navtile path it replaces, which cannot
answer until a tile has been fetched and parsed. So the interval is not a
predicted failure; it is an untested policy sitting on the library's
tightest loop.

Two things would settle it. Give section 7.4 an on-demand trigger beside
the timer: a lookup that finds no unit at all, or one many levels coarser
than requested, schedules the next pass immediately rather than waiting
out the interval, rate-limited by the same setting. That turns the
interval into a refresh cadence instead of a correctness parameter, and
costs one flag. Then have gate 4 record the age and `actualGsd` of the
sample the camera is actually using during continuous pan, so the default
is chosen against a measurement rather than assumed.

*Adopted. Section 7.4 adds a rate-limited on-demand pass for misses and
coarser fallback answers, and gate 4 now records retained-sample age and gsd
before the 1000 ms default is accepted.*

One thing the design does not yet give consumers: `actualGsd` reports
horizontal resolution, but nothing reports vertical reliability. A coarse
unit's sample is a reduced average, and note 2 adds a floor of its own.
The map position and the camera make decisions from that number without
being able to see its uncertainty. Deferring that is reasonable; say so.

*Adopted. Section 5 now separates horizontal gsd from vertical reliability
and defers a reliability value to later vector-format placement rules.*

### 1. Backtrack hooks land after three early returns

Section 7.2 places `beginNode()` "after the children have completed and
before the current node's fallback surfaces are drawn". Three returns in
`traverseNode()` leave the function inside that window:

- [draw-traversal.ts:261](../../src/map/draw-traversal.ts#L261) — every
  quadrant off-screen;
- [draw-traversal.ts:265-266](../../src/map/draw-traversal.ts#L265-L266) —
  every on-screen quadrant watertight; and
- [draw-traversal.ts:314](../../src/map/draw-traversal.ts#L314) — a surface
  drew watertight, ending the surface loop.

The second one is the common case at coarse LODs and, in any view whose
on-screen quadrants are covered, at the top of the tree. A node that
returns there draws nothing, so an implementation that places the hooks
after the surface loop builds no unit for it. Section 4.3's "Reduction
continues through every ancestor up to the reference-frame node root" and
section 8's root pinning then never happen, and the coarse end of the gsd
ladder in section 5 is empty.

Section 7.2 already requires `endNode()` on every path that ran
`beginNode()`. The other half would settle it: `beginNode()` running at
every node that reached backtracking, whether or not a surface draws
there. A node with no draw and no published children then commits
nothing, and a node whose children covered it commits the reduction
alone. Naming the three returns in 7.2 would also help, since the hooks
read as belonging around the surface loop, which is exactly where they
must not go.

*Adopted. Section 7.2 places `beginNode()` before all three post-child exits
and requires exactly one `endNode()` on every subsequent return path.*

### 2. Reconstructed absolute position costs about half a metre of height

Section 3.2 rebuilds absolute physical coordinates as the camera-relative
position plus `uFrame.physicalEyePos.xyz`. Both are float32:
[renderer.ts:1073](../../src/renderer/renderer.ts#L1073) writes the frame
uniform through an `f32` view, and
[frame.inc.glsl:131](../../src/renderer/shaders/includes/frame.inc.glsl#L131)
does the same addition today for the exaggeration estimate. At an Earth
radius the float32 ulp is 0.5 m, and section 3.2's height is a difference
of two quantities of that magnitude (`dot(ecef - q, normal)`), so the
stored value carries roughly half a metre of quantization noise.

That noise is not static. `physicalEyePos` changes every frame, so the
same terrain rasterized at two elevation intervals quantizes differently.
Gate 4 asks the reviewer to confirm the camera does not jump when a new
sample arrives, and gate 3 that it settles without discontinuity; a
metre-scale step between passes is exactly what this produces.
[Backlog #55](backlog.md#backlog-55), which this section cites, requires
that the unified calculation "must still preserve the shader's
camera-relative precision" — the formula as written discards it.

The conversion should stay camera-relative. One way: supply per-draw
reference quantities computed on the CPU in double precision — the
submesh origin, its geodetic height, its zenith, and the prime-vertical
radius there — and evaluate height as a second-order expansion about that
origin. Whatever the mechanism, section 3.2 should state the achievable
accuracy, because the store's whole claim is that it agrees with the mesh
it rasterizes.

*Rejected. The planned heightcoding scenarios do not require sub-metre
precision. Compensated position arithmetic would add complexity without serving
a requirement.*

### 3. Three names for this node, none of them declared canonical

Withdrawing the first version of this note, which claimed the design coined
"RF node". It did not. `RFNode` is the vts-libs type — `nodeinfo.hpp`,
`RFNode::Id`, `rfNodeId()` in `tileop.hpp`, `sds2rfnode_` in
`ntgenerator.hpp` — vts-tools comments say "RF node" outright, and the
tileserver says "reference frame node" in `rf-mask/main.cpp` and
"reference-frame node" in its `tile-index.md`. The vocabulary matches
upstream, and I had only searched this repository's wiki.

The finding that survives is different and smaller. Three names are in
live use and nothing states which one is authoritative. The tileserver
carries all three inside its own source: "reference-frame division node"
in `mapproxy/src/tiling/unified.hpp`, "Spatial division nodes" in
`mapproxy/src/tiling/main.cpp`, and bare "division node" throughout
`unified.cpp`. cartolina-js uses the third form only: `MapDivisionNode`,
`MapRefFrame.getSpatialDivisionNodes()`, and four uses of "division
nodes" in [reference-frames.md](reference-frames.md). A reader moving
between the two repositories has to work out that these are one thing.

Suggest settling it in [reference-frames.md](reference-frames.md), which
is the page that owns the concept: "reference frame spatial division
node" as the full term, with "reference-frame node" and "spatial
division node" as accepted short forms and bare "division node" avoided
because it drops the qualifier that makes it a reference-frame concept
rather than a map one.

The abbreviation is a separate matter, and there the original note was
half right. `RFNode` earns its contraction as a C++ type name; "RF node"
in prose is an initialism a reader has to expand, and a type name is not
a prose name. The body uses it sixteen times across sections 5, 6,
8, 11, and 12 — "an RF node for which no grid sample can be evaluated",
"RF-node depth 16", "RF-node root units are pinned". Spelling those out
as "reference-frame node" costs nothing and removes the one part of the
vocabulary that actually reads as jargon.

`MapDivisionNode` is a legacy identifier and can stay as it is. Fixing
[reference-frames.md](reference-frames.md)'s own four uses is a wiki
edit rather than elevation-store design work.

*Adopted. [reference-frames.md](reference-frames.md) now declares the full
term and its two accepted short forms. The body spells out every prose use;
the legacy class name remains unchanged.*

### 4. The rebuild skip cannot be evaluated where section 4.3 puts it

"Each unit records the ready render rigs which contributed to it... If
those inputs are unchanged at the next interval, the existing unit is
retained and no raster draw is submitted."

The sink learns which rigs contribute only from the `draw()` calls, which
arrive after `beginNode()` has cleared a replacement and reduced the
children. There is no point at which it can compare the rig set before
doing the work the comparison is meant to avoid.

Either drop it — it is a speculative optimization over roughly seventy
256 by 256 draws per second, with no measurement behind it — or move the
decision to `endNode()`, which can compare the accumulated rig set and
child revisions against the published unit and keep the old texture.

*Adopted. Section 4.3 drops the speculative skip. Every visited unit is
rebuilt unless later measurement justifies contributor tracking.*

### 5. Section 5 divides by 256

`rootSpacing = sqrt(rootWidth * rootHeight) / 256` uses the tile-resolution
divisor rather than the 255 intervals between boundary samples. Section 4.2
needs to keep that storage detail separate from nominal gsd selection.

*Adopted. Section 5 uses the tile-resolution divisor.*

### 6. The hierarchy above a division-node root is undefined

Two problems share a root cause.

`refframe.js` parses `division.rootLod`, so section 5's `rootLod` in
`nominalSpacing(lod) = rootSpacing / 2^(lod - rootLod)` reads as that
field. It has to be the reference-frame node's own id lod — melown2015's four
nodes sit at LOD 1, earth-qsc's six at LOD 2 — and `rootWidth`/`rootHeight`
are that node's extents in its own projected SRS. Naming the field
explicitly would remove the ambiguity.

Above that lod the traversal is still descending: it starts at the surface
tree root, which is one global tile. A unit there would span several
reference-frame nodes with different projected SRSs, and section 5 has no
`rootWidth` to give it. Section 4.1 says only that "the store follows the
reference frame's tile hierarchy". The simplest resolution is for 4.1 to
say that units exist only at and below a reference-frame node root, and
that reduction stops there.

*Adopted. Sections 4.1 and 5 bound units and reduction to each
reference-frame node root and use `node.id[0]` as the LOD origin.*

### 7. Two coverage rules meet at the same texel

Section 3.3 scopes the transient depth attachment to "one ready rig's
draw" and lets the greatest height win. Section 4.3 says a coarser or
lower-priority rig "fills gaps and does not replace established values".
Where reduced child coverage and a fallback draw overlap, those give
different answers, and they will overlap: the traversal mask is eroded by
`mapTraversalMaskErosion` (default 1) at the mask pool's resolution, while
reduction renormalizes weights over invalid neighbours and so widens
coverage by a sample at 256.

Two things would resolve it: stating when the depth attachment is
cleared — per rig draw, per node, or once per replacement — and letting
the coverage mask be the only coverage rule, with the depth test ordering
triangles inside a single draw and nothing more. Clearing per rig draw
gives that reading directly.

*Adopted. Section 3.3 clears depth per rig and makes the traversal mask the
only coverage rule across draws and reductions.*

### 8. Say what bounds coverage, and say that it exceeds the viewport

`traverseNode` culls with `bboxVisible` at the root and at every child
quadrant, so the set of tiles that get units is bounded by what the
current and recent traversals visited. Section 4.1's "Different LODs may
cover different regions" is the closest the text comes, and section 2's
scope list does not mention it at all.

The property worth stating alongside it is the one that makes the bound
tolerable: composition happens in tile UV space with no scissor, so a drawn
rig writes its entire footprint into the unit, not the on-screen part. A
visited tile therefore covers its whole
extent, and each coarser ancestor covers more. Coverage reaches
substantially past the viewport, and it is why a query outside the current
view usually still answers.

Both would sit well in section 2: what limits coverage, and how far it
reaches beyond the frustum. Section 1 could then say what that means for
the intended vector source, whose coordinates can lie outside the view
that loaded their tile.

*Adopted. Section 2 now states both the frustum-visited bound and full-tile
UV coverage. Section 1 states that vector heightcoding is camera-bound.*

### 9. Position-to-node resolution exists, and division nodes overlap

Section 6.3 says the reference frame resolves a position to its node,
local coordinates, and tile path, "implemented once on `MapRefFrame`".
[measure.js:559](../../src/map/measure.js#L559) already implements the node
half as `MapMeasure.getSpatialDivisionNode()`, called from four sites in
`measure.js` and from
[geodata-builder.js:1495](../../src/map/geodata-builder.js#L1495). Step 2
of section 11.1 reads better as *move* it and repoint those callers — an
adopting change removes what it obsoletes.

That function also settles a case section 6 does not. Reference-frame
node extents overlap ([reference-frames.md](reference-frames.md), "How
partitioning ranges act at run time"), and the existing tiebreak takes the
highest-lod node. A position can therefore resolve to a node with no store
coverage while an overlapping node has some, and section 6.1 would return
`undefined`. Section 6.3 could say which node answers; falling through to
the next candidate in the existing highest-lod order costs little and
turns a miss into a coarser answer.

*Adopted. Section 6.3 moves selection to
`MapRefFrame.resolveSpatialDivisionNodes()`, repoints the existing callers,
and tries overlapping candidates in the established highest-LOD-first order.*

### 10. Sections 11 and 12 disagree about `refframe.js`

Step 2 of 11.1 says "Add RF-node and tile-path lookup to `MapRefFrame`".
Section 12 says `src/map/refframe.ts` — "migrate the current JS owner and
add RF-node/tile-path lookup". Migrating the module to TypeScript is a
separate body of work from adding a lookup to it, and gate 1 is already
the largest of the four.

Suggest keeping the migration out. The lookup needs one function moved
from `MapMeasure` (note 9) plus a tile-path walk, and both can land on
the existing `MapRefFrame` with a sibling `.d.ts` under the migration
rules. Section 12's row could say that, leaving `refframe.js` to be
migrated by whatever feature next needs the whole module.

*Adopted. Sections 11 and 12 keep `refframe.js`, add a sibling declaration,
and limit the change to moving selection plus adding the tile-path walk.*

### 11. The elevation pass overwrites shared traversal state

Section 7.2 moves draw statistics into the color sink, but the state that
matters here belongs to `drawTerrainTraversal()` and `renderTile()`, not
to the gates being extracted:

- `draw.drawCounter++` at
  [draw-traversal.ts:86](../../src/map/draw-traversal.ts#L86) and
  `tile.drawCounter` at
  [draw-traversal.ts:557](../../src/map/draw-traversal.ts#L557) advance the
  shared draw generation;
- `stats.usedNodes`, `stats.processedNodes`, and
  `stats.processedMetatiles` are written by the entry point itself at
  [draw-traversal.ts:112-114](../../src/map/draw-traversal.ts#L112-L114);
- `gpuCache.skipCostCheck` is toggled and `checkCost()` run around the
  descent; and
- `renderTile` gates on `stats.gpuRenderUsed >= draw.maxGpuUsed`.

A pass every second clobbers the inspector's per-frame counters and runs a
GPU cache cost check outside the color frame. The smallest change that
would keep one traversal: make the draw generation and the counters a
property of the pass rather than of `MapDraw` and `MapStats`, so the
entry point supplies the counter to advance and the object to accumulate
into, and only the color entry point supplies the frame-wide ones — with
the GPU cache check staying with the color frame.

*Adopted. Section 7.2 makes GPU-build usage pass-owned and makes color draw
generation and traversal counters optional pass state. Auxiliary passes omit
the color accounting; only the color caller publishes it. Suppressing cache
eviction is not color-only: section 6.2 does it for all three sinks, because
a traversal that lets the cache evict while it runs can lose the mesh of a
tile it has already accepted for drawing.*

### 12. The no-load metanode path skips a side effect the draw needs

`isMetanodeReady(tree, priority, preventLoad)` assigns `tile.surface` only
when `preventLoad` is false
([surface-tile.js:273-278](../../src/map/surface-tile.js#L273-L278)), and
`renderTile` bails at `if (!tile.surface) return 'partial'`. An elevation
pass that always passes `doNotLoad` can therefore only draw tiles a color
frame has already touched.

That is probably the behaviour you want. If it is not, the assignment
reads no resource and could move ahead of the `preventLoad` guard.
Either way, section 7.4 stating the coupling would save discovering it
during gate 1.

*Adopted. Section 7.4 states that the coupling is intentional: elevation uses
only tiles already classified by color traversal and does not move the
surface assignment across the no-load guard.*

### 13. Section 8's rejected budget has no mechanism

"A runtime decrease... is rejected", "A smaller configured budget is
invalid". The config store validates per-key ranges; this is a cross-key
constraint against a parsed reference frame, which it cannot express.
Section 8 could say what happens at runtime. Clamping up to the smallest
viable budget and warning would keep a configuration value from failing a
map outright, which seems the kinder of the options.

While there, bound the reservation. Shipped frames have few
reference-frame nodes (melown2015 four, earth-qsc six), so the reserved
roots are under 2 MiB.
As written a reader cannot tell whether the reservation is bounded at all.

*Adopted. Section 8 defines a clamp written back to `ConfigStore` with one
warning. It gives the root reservation as one 256 KiB unit per parsed node,
records the current six-node maximum, and reserves one replacement slot.*

### 14. Two names for one operation

`ElevationStore.heightcode()` and `Viewer.queryTerrainElevation()` have the
same signature and the same meaning. Heightcoding is the tileserver's name
for adding height to delivered geodata, not for a point query — section 1
uses it that way. One name for both would read better, and the public
method's is the accurate one.

*Adopted. The internal and public methods are both named
`queryTerrainElevation()`.*

### 15. Smaller points

1. Section 3.2: the semi-minor axis is not in the frame uniform.
   `bodyParams` carries the major axis and the major-to-minor ratio (see
   the `uboFrame` block in
   [frame.inc.glsl](../../src/renderer/shaders/includes/frame.inc.glsl));
   say `b` is derived from it.
2. Section 6.3: the second color attachment can go. One `RGBA8UI` target
   with two rows — height in the first, preference index in the second —
   needs one attachment and one `readPixels`.
3. Section 6.3: fence polling needs to sit outside the dirty gate at
   [map.ts:981-997](../../src/map/map.ts#L981-L997) — the animation frame
   always runs, the draw does not. Worth a sentence in 6.3.
4. Section 8: `262144 + 40 * W` is unexplained. Naming the five buffers
   and their per-texel bytes would make it checkable. The rest of the
   section's arithmetic checks out.
5. Section 7.5 clears the store on a terrain source-list change but says
   nothing about a reference-frame change. Section 5 says
   `mapElevationStoreGsdGridSize` "requires a new map" — the `internal`
   scope tag carries that meaning; worth saying which tag it takes.
6. Section 12 lists `legacy-map.d.ts` for "the declaration of
   channel-owned map state". `drawChannel` is declared on `Map`
   ([map.ts:1347](../../src/map/map.ts#L1347)); `legacy-map.d.ts` only
   mentions it in a comment.

*Adopted. Section 3.2 derives `b`; section 6.3 uses one two-row attachment and
polls fences outside the dirty gate; section 8 itemizes all five fixed
allocations; sections 5, 7, and 8 state setting visibility and reference-frame
lifetime; and section 12 removes the erroneous `legacy-map.d.ts` row.*


## Review round 2

Round 1 is closed. Every adopted change is in the body and each one does
what its response says: `beginNode()` now precedes all three post-child
exits, the depth attachment clears per rig with the traversal mask as the
sole coverage rule, units and reduction stop at each reference-frame node
root, the gsd divisor is 256 with `node.id[0]` as the LOD origin, the
budget clamp is defined and its 1.5 MiB root reservation and 0.25 MiB
replacement slot are arithmetically right, the on-demand pass in 7.4 is
specified rather than gestured at, and section 11's foundation milestone
separates the sink extraction from the store. `RF node` survives only
inside round 1's quoted text, which is correct.

Two notes.

### 1. The rejection is right; the limitation still needs stating

Agreed, and not re-raised. None of the four gates needs sub-metre height:
the waypoint places a marker, the map position and pan following move a
camera, and the path all three replace is wrong by 117 m at the case that
motivated the elevation-store work. Buying compensated position arithmetic
against no requirement is the trade the project's own rules tell you not to
make.

What the rejection leaves behind is that the design states no accuracy. Section
3.2 still says the shader "computes the same ellipsoidal
quantity as the library's CPU SRS conversion". With a float32
reconstruction of an absolute Cartesian position it does not — it computes
that quantity to about half a metre at Earth radius, and to a value that
shifts as `physicalEyePos` moves. Section 5's new reliability paragraph
describes reduced averages and renormalized edges but not this floor, so a
reader has no way to tell what the store's numbers are worth.

Suggest section 3.2 saying it outright: the reconstruction is float32, the
resulting height carries roughly half a metre of camera-dependent
quantization at Earth radius, and this is accepted because no planned consumer
works below metre scale. Section 5's reliability paragraph can
then name it as one of the three contributions to vertical error, and gate
2 reads its difference distribution against a known floor instead of
discovering one in the standard deviation.

Stating a limitation is cheaper than removing it and is the part that
survives into the next vector-format design, whose placement rules may need a
vertical reliability value.

*Adopted. Sections 3.2 and 5 state the sub-metre, camera-dependent float32
quantization and the reason it is accepted.*

### 2. Terrain-anchored placement has no depth tolerance, and gate 1 needs one

This is unaddressed rather than wrong, and it is the one thing that can
fail gate 1 while every designed mechanism works.

Gate 1 passes the returned coordinate to `checkVisibility()` with mode
`fix` and asks the reviewer to confirm the marker "remains visible". But a
store sample is not the drawn mesh height, and the difference is
one-sided in the direction that hides the marker:

- the store is a regular 256-sample grid and the mesh is irregular, so a
  bilinear read between grid samples reconstructs a bilinear patch. On a
  ridge crest — which is where the Mount Whitney case sits — that patch
  lies below the mesh;
- section 5 already says a coarse unit holds reduced averages with
  renormalized edges; and
- the float32 floor from note 1 adds its share.

The first term scales with `actualGsd`. During load-in the selected unit can
be coarse, exactly the window the gate asks the reviewer to watch when it says
the marker should "follow a better store sample when finer terrain becomes
ready". A point at or just below the drawn surface reads as occluded.

`checkVisibility()` has one tolerance, `const tolerance = 0.01` at
[viewer.ts:735](../../src/viewer/viewer.ts#L735). It is 1% of the point's
camera distance and its comment says what it was sized for: the 0.4%
spread from sampling terrain depth somewhere inside a texel. It is not an
anchor-height allowance, and being radial it does not widen as the view
angle grazes — which is the case [backlog #1](backlog.md#backlog-1)
recorded as ill-conditioned in the anchor height. The store takes that
error from 117 m to metres. It does not change the conditioning.

The library already solved this for the other terrain-anchored geometry it
draws, which is the precedent worth pointing at rather than inventing a
second mechanism. `zbuffer-offset` is a public style property
([style-schema.ts:248](../../src/map/style-schema.ts#L248)), a
three-component `[constant, distance, tilt]` bias turned into a
projection-matrix depth offset by `Renderer.getZoffsetFactor()`
([renderer.ts:1949](../../src/renderer/renderer.ts#L1949)) and applied at
every geodata draw site in `src/renderer/draw.js`; `geodata-builder.js`
defaults its own generated styles to `[-5, 0, 0]`. The tilt term exists
for the grazing case specifically.

The store does not have to solve this, but leaving gate 1 silently dependent
on it is the risk. Cheapest first:

1. Section 6 could say what a returned sample means for placement — that
   it puts a point *on* the terrain, so a consumer drawing a marker there
   lifts it — and section 11.2 could state the offset the waypoint demo
   uses and where it comes from. A small multiple of `actualGsd` is the
   natural unit, because that is what the dominant term scales with.
2. If the offset belongs in the library rather than in a demo,
   `checkVisibility()` taking the anchor's `actualGsd` into account
   instead of a flat 1% is a `Viewer` change. That reads like a backlog
   entry rather than elevation-store work, but the gate should open it
   instead of finding it late.

One reason to treat it as elevation-store work either way:
[backlog #1](backlog.md#backlog-1)'s status line says the remaining work
is tracked here, and that remaining work is precisely a
terrain-anchored point that survives `checkVisibility()`. Store accuracy
is necessary for that and, on this evidence, not sufficient.

*Adopted. Section 11.2 makes the waypoint add `max(1 metre, actualGsd)` to the
returned height for both marker placement and its `checkVisibility()`
coordinate. The floor covers float32 quantization, and gate 1 validates the
result. This policy belongs to the waypoint; the store returns the unmodified
terrain sample.*


## Review round 3

Round 2 is adopted and verified in the body; section 8's five allocations
sum to the `40 * W` it claims. Two notes, neither about the store itself.

### 1. Drop the clearance from section 11.2

Waypoint markers are DOM elements in an overlay div
([waypoint.js](../../demos/waypoint/waypoint.js) builds them with
`createElement('img')` and toggles `style.visibility`). Nothing depth-tests
them. The only gate is the `checkVisibility()` boolean, so a tolerance
there is the whole mechanism and `max(1 metre, actualGsd)` buys nothing.

It also costs. Uncapped, a coarse answer lifts the marker out of the view:
`melown2015`'s `pseudomerc` root spacing is about 126 km at that position
and section 8 pins the root. Capped, the cap does nothing when the coarse
value sits thousands of metres below the terrain.

Suggest placing at the returned height unchanged. The residual question is
the shape of `checkVisibility()`'s flat `const tolerance = 0.01`
([viewer.ts:735](../../src/viewer/viewer.ts#L735)), which does not widen as
the view grazes — the case [backlog #1](backlog.md#backlog-1) called
ill-conditioned. `Renderer.getZoffsetFactor()`
([renderer.ts:1949](../../src/renderer/renderer.ts#L1949)) already has the
shape that fits, `c0 + c1 * distanceFactor + c2 * tiltFactor`. That is
`Viewer` work under backlog #1; the design only needs to stop specifying a
placement rule.

*Adopted. Section 11.2 now places and checks the waypoint at the returned
height unchanged. Any change to `checkVisibility()` remains Viewer work under
backlog #1 rather than elevation-store placement policy.*

### 2. Editorial

The gate 1 position `[-118.302348, 36.560197]` is 2.2 km south-southwest
of the Mount Whitney summit, so "appears on the rendered summit" should be
"appears on the rendered terrain at that position". Backlog #1 recites the
same thing and can be corrected with it.

Section 3.2's "sub-metre" bounds one operand, not the result: the chain
ends in `dot(ecef - q, normal)`, a cancellation of two quantities near
6.4e6. "Of order a metre" is true either way.

*Adopted. Gate 1 now describes terrain at the stated position, backlog #1 no
longer calls it the Mount Whitney marker, and sections 3.2 and 5 describe the
resulting float32 height quantization as being of order one metre.*


## Review round 4 — sign-off

The design is accepted.

Rounds 1 to 3 are closed. The body carries every adopted change and I have
read it in final form: the sink contract brackets the three post-child
returns, units and reduction stop at each reference-frame node root, the
coverage mask is the sole coverage rule across draws and reductions,
section 8's five fixed allocations sum to the `40 * W` the text claims and
its seventy-unit estimate is consistent with the node-relative depth it now
uses, and section 11.2 places the waypoint at the returned height with the
tilt-aware tolerance left to backlog #1 where it belongs.

Two editorial points, neither a blocker and neither needing a response:

- Section 12 gives `terrain-traversal-sink.ts` as "sink type and
  color/depth implementations" and never says where `ElevationTerrainSink`
  lives. Whichever file it lands in, the table is the place a reader looks.
- Section 12's rows are marked by gate but not by milestone, so the
  foundation of section 11.1 has to be inferred from the change text. A
  marker on those rows would make the first commit's boundary readable from
  the table alone.


## Addendum — 2026-08-27 — design correction after gate 2 failure

The signed-off design produced a point-lookup implementation which failed the
store's vector-heightcoding gate. This revision changes the design, not only
the gate:

- Client-side heightcoding is camera-bound. It heightcodes geometry for the
  current view at the terrain resolution the current view can use.
- The store exists to replace server-side heightcoding for complex vector
  geometry. Waypoints and navigation-tile removal are secondary consumers.
- Consumers retain sample sets, and each sample retains the node and tile path
  needed to decide whether a better resident unit exists. Settled values do
  not pass through whole-array queries again.
- Monolithic and tiled geodata use the same `MapGeodataView`-owned mechanism.
  Monolithic geodata owns one set; tiled geodata owns one set per rendered
  tile view.
- The store-facing terminology is geographic source coordinates and geodetic
  heights. Do not describe store inputs with legacy coordinate terminology.
- Store gsd is nominal. Consumers request nominal gsds from
  reference-frame-node tile geometry, and the store returns nominal
  `actualGsd`.
- The public one-shot query is replaced by the retained sample-set operation.
- Gate 2 selects either legacy or store heightcoding. Optional shadow
  statistics compare the two while store-heightcoded geometry remains visible.

Gates 1 and 2 are reopened to replace the existing APIs and global geodata
engines, deliver the view-owned heightcoding path, and retest whether the store
can meet its intended workload.


## Review round 5 — requested

The signed-off design failed at gate 2: its one-shot point API and
comparison-only shadow made bulk consumers re-resolve complete coordinate sets
without delivering switchable client heightcoding. Measured FPS fell about 35
percent against the gate's ten-percent limit.

The revised design uses retained sample sets, incremental unit references, and
nominal gsd throughout; confines work to active views; gives monolithic and
tiled geodata one view-owned heightcoding path; replaces the public query; and
rewrites gates 1 and 2 around that contract. Please review the whole revised
design, especially the lookup algorithm, ownership boundaries, and whether the
gates now test the store's intended vector workload.


## Review round 5 — findings and sign-off

The revised design is accepted. The lookup, the ownership split, and gate 2 all
hold. This RFC is on a fast track: by explicit approval of the project leader,
the notes below were applied to the body in this pass rather than returned for
the author to adopt in a later round. They are recorded here for the trail.

The redesign is aimed at the measured failure. The 35 percent drop was CPU-side
per-coordinate work: at `desiredGsd` zero nothing settled, so every covered
coordinate repeated node resolution, projection-scale conversion, tile walking,
and residency lookup each pass across every active view. The retained `UnitRef`
caches that resolution, nominal gsd removes the conversion, and settling stops
the re-query. For the covered, settled population — which sticky node roots and
bottom-up reduction make the norm almost at once — the measured cost is gone.

### 1. `UnitRef` over-describes what it retains

Section 5.1 listed a "tile path" among the retained fields. The tile at any LOD
is derived arithmetically from the local coordinate, so there is no path to
store. The one request-independent expensive step is the geographic-to-projected
resolution; the rest of the walk is arithmetic.

*Applied. Sections 5.1 and 5.4 record the resolved node and local coordinate,
plus the answering tile ID and unit generation as the walk's stop bound, and
allow the position to be retained before any pass covers it. No cost bound
against uncovered lookups was added: sticky node roots make a standing uncovered
tail a corner case, not the workload.*

### 2. The start-tile skip freezes a sample against same-LOD rebuilds

Section 5.4 accepts a retained sample without GPU work when its answering tile
is the walk's start tile. Section 6.5 rebuilds a unit at the same tile ID as finer
rigs contribute, so a sample pinned at its ideal LOD — the steady state for
tiled geodata — would never see that refinement and could stay attached to a
coarse load-in fallback.

*Applied. Each unit carries a build generation stamped at commit (section 4.3);
`UnitRef` records the answering unit's generation, and the walk re-reads the
start tile when the resident unit's generation has moved. About six lines of
implementation.*

### 3. Gate 2 measured only one of the two paths it introduces

The failed capture was the tiled path, and gate 2 retests it. The monolithic
path is new: a monolithic layer requests one gsd for its whole set and
reprocesses every coordinate when the highest rendered terrain LOD changes. No
capture exercised it.

*Applied. Gate 2 measures the ten-percent bound on both paths, naming
`a-3d-mountain-map`, which carries a `geodata-tiles` and a `geodata` free layer,
each capture including a zoom that raises the highest rendered terrain LOD.
Bounding the monolithic reprocess to changed-LOD coordinates was considered and
declined: monolithic layers carry few coordinates by design, now recorded in
section 5.3 as a decision rather than left implicit.*

### 4. A settled set should not rescan every frame

Consumers may call `updateTerrainSamples()` every frame. A fully settled set
still scanned its whole coordinate list to find nothing to do.

*Applied. Section 5.4 short-circuits a settled set against the last committed
build generation, so it rescans only after a pass commits a unit.*

### 5. A view disposed mid-readback

Section 5.1 resolved pending updates only on store clear or disposal. A
`MapGeodataView` killed by the cache while its update is in flight would write
into freed geometry.

*Applied. Section 5.1 drops the writeback of an update whose sample set was
disposed before it settled.*

### 6. A coarsening request re-answers coarser

When `desiredGsd` grows, the walk re-targets a retained sample to a coarser unit
and overwrites it. That is a departure from "the store only improves" and was
unstated.

*Applied. Section 5.4 states that the store matches the request rather than only
refining.*

The design is accepted. The one change with behavioural weight is the build
generation in note 2; the rest tighten wording, gate coverage, and lifecycle.


## Review round 6 — requested

Gate 2 failed its performance acceptance after the round-5 redesign. Moving
the main-thread heightcoder onto `MapGeodata` and avoiding almost every node
search did not improve the rapid zoom-out freeze. The accepted ownership still
made the main thread parse geodata, convert coordinates, rewrite geometry, and
then return that geometry to the worker which normally parses it and builds its
render jobs.

The design body now gives parsed geodata and all geodata-specific coordinate
conversion and rebuilding to the worker. A tiled worker job registers one
transferred coordinate set in its reference-frame node's spatial division SRS.
A monolithic worker job registers a geographic set through the store's existing
path. The main thread retains only the corresponding store sample set, updates
it when normal draw traversal reaches the view, and transfers changed heights
back to the worker. The spatial-division variant skips SRS conversion and node
search for tiled data; applying it to monolithic data is a later optimization.

Gate 2 continues to cover both tiled and monolithic client heightcoding. The
shadow-reporting setting is removed; matched `legacy` and `store` runs perform
the comparison separately on both paths. Existing elevation traversal, unit
population, lookup, readback, and cache work remains. The main-thread geodata
heightcoder and its reporting branch are removed; monolithic parsing,
conversion, and rebuilding move to the worker rather than being dropped.

Please review the worker/main ownership boundary, the two sample-set coordinate
spaces, the tiled and monolithic worker paths, the worker message lifetime, and
whether the revised gate requires both completed height updates and the
ten-percent FPS bound without allowing worker lag to hide cost.


## Review round 6 — findings and sign-off

The worker/main ownership redesign is accepted. The boundary is clean: the
worker owns the geodata data model — parse, coordinate conversion, rebuild —
and the main thread owns the GPU store and the retained sample set. This
removes from the render thread the parse, conversion, and per-coordinate node
and projection resolution that the gate-2 failure profile attributed to the
main thread, and the tiled spatial-division path skips both node search and
SRS conversion. The referenced surfaces exist as described:
`resolveSpatialDivisionNodes`, `MapDivisionNode`, `killGeodata`,
`mapHeightcoding`, and the three store settings.

This RFC is on the fast track: by explicit approval of the project leader, the
notes below were applied to the body in this pass rather than returned for a
later adoption round. None changes the architecture; each remedy is a localized
text addition, which is what the fast track is for. They are recorded here for
the trail.

The one finding with weight is the settle criterion. The redesign relocates the
zoom-out burst onto a single worker thread. Without a measured settle state the
render loop can hold full FPS while the worker runs behind — the same cost
relocated, not removed, and passing the FPS bound while doing so. This is the
one way the redesign could pass gate 2 while reproducing the gate-2 failure in
a form the gate no longer detects.

### 1. Gate 2 had no objective settle criterion; worker lag could hide cost

The gate stated it fails if smooth rendering is obtained by leaving updates or
rebuilds unsettled, but the only observable for *settled* was visual.

*Applied. Gate 2 defines settled as every active job having applied the latest
sent revision with its rebuild queue drained, takes the matched FPS capture only
when settled, records time-to-settle after motion stops, and exposes per-job
applied revision and queue depth as diagnostics.*

### 2. Monolithic geographic onboarding keeps per-position resolution on main

The geographic variant resolves each position's reference-frame node and runs
SRS conversion in the store, on the main thread. `UnitRef` caches this after
first resolution, but the initial O(N) burst when a monolithic layer first
appears is on the render thread. The design leaned on "few coordinates by
design" — a decision the round-5 sign-off recorded in 5.3 but the round-6
overhaul dropped — and stated no bound.

*Applied. Section 5.3 restores the decision and states the regime: the one-time
resolution is bounded because a monolithic layer carries few coordinates, and a
layer large enough to stall a frame must move to the out-of-scope
spatial-division partition. Gate 2 records the `geodata` layer's coordinate
count so acceptance does not rest on a small fixture.*

### 3. Spatial-division validation-failure behavior was unspecified

Section 3.1 required every position to belong to the named node but did not say
what a failing position does.

*Applied. Section 3.1 states that a position outside the node is a caller error
that leaves the sample undefined without searching another node.*

### 4. Editorial — cross-reference in section 5.4

The re-read explanation cited section 6.5 alone for a generation bump defined in
4.3.

*Applied. Section 5.4 now cites sections 4.3 and 6.5 together.*

### 5. Suppressed cache eviction belongs to every pass, not the color one

Raised from implementation, on the same fast track. All three passes run the
same traversal and draw a tile as soon as they accept it, so the eviction
rule is the same for all three. Section 6.2 gave it to the color pass alone.

*Applied. Section 6.2 gives the rule to every pass, and adds that a rig which
declines to draw voids the elevation replacement. Section 10.3 records the
crash that exposed it.*

The design is accepted. The status line moves to `Accepted`.


## Review round 7 — requested

The author reopened the accepted design to fold shipped behaviour into the
body and consolidate the gate-2 notes. This request covers the consolidated
design body and the implementation landed so far — the foundation and gates 1
and 2.

Design-body changes:

- Section 2 no longer says coverage widens with LOD. A node whose on-screen
  quadrants are watertight returns before its own rig draws, so an off-screen
  quadrant with no drawn descendant stays a hole up to the node root. Coverage
  does not extend past the tiles that straddle the view edge.
- Section 5.4 states the sample-interval throttle in full. The store stamps
  each scan with a published-unit generation and, when it turns a caller away
  while that generation has advanced or when it publishes a unit, marks the
  map dirty. The wall-clock skip alone left a stopped map unable to read a
  late answer.
- Section 6.4 gates elevation passes on sample demand. A pass runs only when a
  consumer has requested a sample-set update since the previous pass and the
  interval has elapsed; the store is otherwise dormant. The body previously
  specified unconditional periodic passes.
- Section 6.2 gives `endNode()` a watertightness argument, and sections 5.4
  and 6.2 state that a watertight unit ends the fine-to-coarse lookup walk.
  The earlier sink type carried coverage alone.

Consolidation:

- The pre-implementation implementation-note blocks in sections 5 and 6, and
  the gate-2 rework instructions in section 10.3, are removed. The design they
  targeted is now in the body.
- The gate-2 implementation note keeps the shipped result and the measured
  findings — the publication rule, the three motion-cost mechanisms, and the
  eviction and vertex-height defects — and drops the commentary on the body
  deviations now folded above.

The earlier review rounds and the 2026-08-27 addendum are unchanged. Please
confirm the consolidated body matches the implementation, and review the
foundation and gate-1 and gate-2 implementation for acceptance.


## Review round 7 — findings and sign-off

The project leader approved these findings and remedies for fast-track
adoption on 2026-09-02.

### 1. The implementation state was implicit

The status recorded the reopened review but did not distinguish the accepted
design from its partial implementation. The foundation and gates 1 and 2 are
complete; gates 3 and 4 remain.

*Applied. The document records the canonical `Accepted` status and states the
partial implementation separately.*

### 2. The source-change table named files which do not implement the design

The table assigned the terrain-sink contract and implementations to a file
which does not exist, and named a geodata heightcoder which does not exist.

*Applied. The table now names the shared sink contract, the three concrete
sinks, the main-thread heightcoding job, and the removed parser at their actual
paths.*

The consolidated design is accepted. The reviewed implementation comprises
the foundation and gates 1 and 2. Gates 3 and 4 remain, so this sign-off does
not mark the RFC implemented.


## Review round 8 — requested

The body is brought up to date with the implementation as of cartolina-js
`98ab9948`, including changes since the merge-base with
`feature/elevation-store` (`3318f058`). The earlier wording update covered
the implementation at `fdafa4bd`; this revision also changes the population,
registration, geographic-gsd, and camera contracts. The existing changes
requested in this round remain below, followed by the additional changes.

- Sections 5.1, 5.3, 5.4 and 5.5: a sample set carries `sampleHeight` and
  `sampleGsd` typed arrays and a store-written `settled` flag instead of an
  array of sample objects with a `UnitRef`; the walk's resume state is a
  store-private reference table kept until the set is disposed. The public
  sample API now follows the registration contract described below.
- Section 5.6: the worker retains positions, heights and topology and
  rebuilds geometry per publication; a tiled job is also released when its
  set settles; a worker admits at most `mapGeodataMaxPublications`
  outstanding publications, with the owed-send and retry rules.
- Section 7: the store budget is the FullHD baseline scaled with the canvas
  through `Map.cacheBudgets`.
- Sections 5.6, 7, and 10.3: the bounded-publication and canvas-scaled-budget
  addenda are folded into the corresponding contracts; backlog 66 continues
  the frame rate at small budgets.
- Section 11: the source-ownership table is extended for implemented sample
  registration, descent, vector delivery, and camera terrain consumers.

The previously requested format change remains: a unit sample is a 16-bit
integer quantized linearly over the reference frame's declared height range,
with 65535 for no coverage, in place of a float32 bit pattern in `RGBA8UI`.
The reconstruction already carries about a metre of float32 noise, and the
frame range already bounds every stored height, so the integer step loses
nothing; the unit cost halves to 128 KiB. Sections 3.2, 4.2, 7 and 12
change. The default budget and its floor halve with the unit, to 96 MiB and
24 MiB, and hold the same number of units as before.

Three corrections follow a code review of 2026-09-10. Section 4.1 states the
LOD 24 bound the packed unit key imposes, which the store now enforces.
Section 4.2 states that a shared-edge sample is read from the west or north
child when the east or south one is absent or invalid there. Section 5.6
states that an output orphaned by a view change keeps its publication slot
until it drains, so the cap counts it; the slot was returned early before.

Additional substantial changes:

- Sections 1, 2, 5.3, 6.1, 6.2, and 6.4: registered geographic positions are
  probes which extend elevation population off screen and can request terrain
  at their target LOD. `TerrainDescent` is supplied beside the sink;
  `ProbeDescent` combines registered probes with `ViewDescent`. The pass-wide
  no-load rule and no-load metanode path are removed. Elevation readiness is
  mesh-only, and `mapElevationStoreFallbackDraws` controls non-fetching fallback
  draws. Vector jobs remain view-driven and do not register off-screen probes.
- Sections 5.1, 5.3, and 5.5: `probes` replaces `positions` on sample sets;
  constructors allocate the arrays, and sets carry a store-written generation.
  `Viewer.registerTerrainSamples()` and `releaseTerrainSamples()` replace the
  caller-polled public update. `Map` refreshes registered sets each tick.
  Public types forward their canonical owner, and input validation is at
  `Viewer` registration.
- Sections 3.1, 5.1–5.4: geographic sets request and return ground metres,
  converted per probe through the node's cached projection scale factor.
  Spatial-division sets retain nominal node units. Probe descent and lookup
  share that conversion. The monolithic caller now converts its target to
  ground metres at the selection center; section 5.3 records the approximation
  involved in combining that node with the highest rendered LOD.
- Sections 1, 2, 5.6, and 10.3: the elevation store enables requests for
  non-heightcoded geodata tiles and client-side heightcoding. The payload selects
  sampled coordinates per group; unsampled three-dimensional geometry keeps
  its delivered heights. `mapHeightcoding` negotiates delivery and defaults to
  `store`. Changes to vector tile encoding formats, planar polygon
  triangulation, and vector-metatile removal remain outside this work.
- Sections 4.3, 5.4, 5.6, and 10.3: contributor-based publication suppression,
  bounded preparation, readiness persistence, and seed-based publication are
  stated in the relevant contracts. The gate-2 implementation notes and local
  addenda are consolidated there; the historical review record and the
  2026-08-27 design-correction addendum are unchanged.
- Sections 2, 3.1, 10.4, 10.5, and 11: camera terrain heights and pan following
  are implemented through nine registered probes and separately retained
  accepted heights. Moving sets stay registered until newer answers arrive;
  the earlier single-position pan queue is replaced by that lifecycle. Pan
  returns to datum altitude after inertia and terrain settlement. Coordinate
  conversions use datum heights, and navigation-tile client support is removed.
  Gates 3 and 4 now describe the camera design and acceptance criteria,
  using store and rendered-terrain comparisons after navigation-tile removal;
  gate 4's terrain-clearance criterion is met by parity with the navtile-based
  behavior; backlog 73 tracks future improvement.

The design text introduces proposed changes in future tense and defines the
introduced concepts and their contracts in present tense. Implementation
progress, departures from those contracts, and outstanding acceptance are
recorded in the `Implemented state` blocks at the end of their corresponding
sections, including the monolithic-gsd approximation and gate-4 clearance
parity.

Requested: review the updated population and registration contracts, geographic
and spatial-division gsd units, payload-selected worker heightcoding, and the
implemented camera and pan paths alongside the 16-bit sample format already
requested above. Assess the final design and recorded implementation state,
and gate-3 and gate-4 acceptance, including the monolithic-gsd approximation.
This is the author's updated review request; it does not confer sign-off.

## Review round 8 — findings and sign-off

The project leader explicitly approved these remedies for fast-track adoption
on 2026-09-17. The approval retains the altitude implementation, defers mixed
sampled/3D payload support indefinitely, and authorizes the remaining local
fixes and implementation sign-off. No finding changes the reviewed architecture.

### 1. A public deployment caller still treated positions as objects

The relief-lab website copy called object accessors on the plain position array.

*Applied. Its scale control uses the camera definition and `Viewer.jumpTo()`.
The flat Viewer surface is retained without compatibility wrappers.*

### 2. Gate 3 implied a persistent terrain altitude reference

The default map observer settles any idle terrain-relative position to datum
altitude, including a programmatically supplied one. A fixed datum height
prevents zoom-dependent terrain sampling from moving the center vertically.

*Applied. The gate distinguishes the active terrain-relative offset from the
observer's settlement policy. The altitude code is unchanged.*

### 3. Mixed payloads omit delivered-only three-dimensional groups

A retained heightcoding job can omit a group whose coordinates require no store
samples, because publication requires a store answer for each group. Purely
three-dimensional payloads are unaffected.

*Applied. By the project leader's decision, support is deferred indefinitely
in [backlog #76](backlog.md#backlog-76). The limitation is recorded explicitly
and excluded from this RFC's accepted implementation scope.*

### 4. Raw JSON input rejected leading whitespace

Format detection sent valid JSON with leading whitespace to the MVT decoder.

*Applied. Raw decoding accepts JSON whitespace before the opening brace and
preserves the binary and empty-tile paths.*

### 5. Regression gates and interface notes described obsolete contracts

The lifecycle gate called a removed tree query and counted its deliberate input
rejections as unexpected errors. The exaggeration gate supplied a retired height
mode where the current conversion takes an exaggeration flag. Interface notes
also described removed APIs and MVT identity and polygon support not implemented
by the decoder.

*Applied. Existing gates use the current contracts and match expected rejection
messages precisely. Touched wiki pages retain application and wire contracts,
remove obsolete API inventories and implementation recital, and state the MVT
limitations.*

The round-8 population, registration, geographic-gsd, payload-selected
heightcoding, and 16-bit store contracts are accepted. The monolithic-gsd
approximation in section 5.3 is accepted. Foundation and gates 1 and 2 retain
their round-7 acceptance; gates 3 and 4 are accepted with the settlement policy
above. Terrain-clearance improvement remains separate under backlog #73.

MVT feature-id preservation, planar polygon triangulation, and further vector
format work remain outside these gates. Backlogs #75, #67, and #68 retain their
scope. All in-scope implementation steps are complete; RFC 13 is Implemented.


## Addendum — 2026-09-17 — Camera migration and implementation review

The camera migration (`4d9c621e`), pending-sample retention (`a75f52c6`), and
datum settlement (`f245edf2`) complete the camera and pan gates (reviewed base
`e53ebe46`). Camera consumers retain accepted heights while
replacement probes are pending, and interactive settlement fixes the datum
height before later zoom. Coordinate conversions use datum heights; client
navigation-tile readers are removed.

The final review accepts the monolithic resolution approximation and excludes
mixed sampled/3D group preservation under backlog #76. Raw JSON decoding and the
existing regression gates are corrected with this review. Future clearance,
polygon, node-height-range, and VHR-opening work remains outside the implemented
scope.
