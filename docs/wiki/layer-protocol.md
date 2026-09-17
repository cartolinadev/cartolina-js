# Layer protocol: `layer.json`, client capabilities, geodata versions

How a cartolina-js client and the tileserver agree on a vector layer:
the layer document, the capabilities the client advertises, the tile
URL the server answers with, and the tile payload versions.

Terminology: a **vector layer** is served as **vector tiles** (a
pyramid) or as one file; **geodata** names only the legacy payload
format, the VTS JSON in versions 1 and 2, never the layer or its data.
Bound layers become **raster layers** and **raster tiles** when they
migrate to `layer.json`. Identifiers in the code (`GeodataVectorTiled`,
`GeodataFileInfo`, `MapFreeLayer`) keep their VTS names until touched.

## The layer document

A `cartolina-freelayer` style source whose URL ends with `/` fetches
`layer.json` from that directory. The document is versioned; the client
accepts version 1:

```json
{
  "version": 1,
  "type": "vector-tiles",
  "credits": { "openfreemap": { "notice": "..." } },
  "lodRange": [1, 15],
  "tileRange": [[0, 0], [0, 0]],
  "displaySize": 512,
  "metaUrl": "{lod}-{x}-{y}.meta?gr=1-6&r=8",
  "url": "{lod}-{x}-{y}.geo?gr=1&r=8&nohtc"
}
```

`url` is the tile URL template. Its query arguments are opaque to the client.

`type` is `vector-tiles` for a tile pyramid and `vector` for one file
(a monolithic layer, whose document carries `extents` instead of the
tile coverage).

The tileserver keeps serving `freelayer.json`, the older form of the
same document. Both document forms are accepted.
The style engine compiles the Cartolina style into the free layer's
stylesheet, so `layer.json` carries no `style`; only the legacy
mapConfig path (`src/compat/mapconfig-to-style.ts`) reads it, and that
path stays on `freelayer.json`. A style source URL that names a file
directly is fetched as it is.

## Client capabilities

The client advertises what it can do with a `caps` query argument on the
layer document request:

```text
layer.json?caps=heightcoding.client
```

Capability names are sorted so equal sets give equal URLs: the query is part
of the CDN cache key. The server treats the set as unordered and ignores names
it does not know.

| capability | advertised when | server answer |
|---|---|---|
| `heightcoding.client` | `mapHeightcoding: 'store'`, the default | `url` carries `nohtc`: planar tiles, no server heightcoding |
| `format.mvt` | `mapVectorTilesMvt` (default on) with `mapHeightcoding: 'store'` and the worker fetch | `url` names `.pbf` tiles: Mapbox vector tiles; requires `heightcoding.client`, otherwise HTTP 400 |

The negotiation is one round: the client asks once, the server answers
with URLs, and the client uses them without interpreting the qualifiers.
The argument is not specific to vector layers; the terrain
(`mapConfig.json`) and raster (`boundlayer.json`) documents can adopt it.

`mapHeightcoding` only controls what is advertised. What the client does
with a tile follows from the payload, see below.

## Geodata tile versions

A tile is a JSON object with `version` and `groups`. A group is one
source layer: `id` is the layer name (`place`, `mountain_peak`, ...),
`resolution` (default 4096) the quantization grid, and `points`,
`lines`, `polygons` its features. Each feature has `id`, `properties`
(string values; `id_` is the upstream feature id) and its geometry.

**Version 1**, server-heightcoded: every group carries `bbox`, a 3D box
in the physical SRS, and integer coordinates in `[0, resolution]`
against it. Polygons are triangulated: `vertices`, `surface`, `borders`.

**Version 2** adds the planar group: two coordinates per vertex, no
`bbox`, and polygons as rings:

```json
{"id": "...", "properties": {...},
 "polygons": [{"exterior": [[x, y], ...], "interiors": [[[x, y], ...]]}]}
```

In a tile, a planar group has a `resolution` and integer coordinates in
tile space: `[0, 0]` is the tile's lower-left corner in its spatial
division SRS, `[resolution, resolution]` the upper-right, y up, and
features may lie outside, as in MVT. In a monolithic (`geodata`) layer
the group has no `resolution` and its coordinates are plain values in
the reference frame's navigation SRS. The tileserver serves version 2 on
the `nohtc` URL. A version 2 document may also contain version 1 groups.

Heightcoding follows the payload: planar positions and builder-authored
terrain-relative positions use the elevation store. Payloads containing only
delivered three-dimensional groups keep their geometry.
Planar polygon features are omitted until the client triangulates them ([backlog 67](backlog.md#backlog-67)). So a client that advertised nothing and receives a planar document still renders it through the store, and a client in store mode that receives a version 1 document renders it server-heightcoded.

## Mapbox vector tiles

A client that advertises `format.mvt` gets `{lod}-{x}-{y}.pbf?gr=N`:
the planar tile payload in Mapbox Vector Tile encoding, content type
`application/vnd.mapbox-vector-tile`. Tiled layers only; a monolithic
layer stays on JSON ([backlog 68](backlog.md#backlog-68)).

An MVT layer maps to a planar group with its name as group id and extent as
resolution. MVT coordinates grow downward on the y axis; planar geodata uses
y up. Point and line properties retain their delivered number, string, and
boolean values.

Payload interpretation follows the bytes rather than the URL extension.
