# Nav-tiles

See [index.md](index.md) for the wiki table of contents.

cartolina-js does not read navtiles since version 2.60.79, the commit
"The navigation tile code is gone" on `feature/camera-model`. Every
terrain height the client needs comes from the elevation store, which
answers from the terrain the map has drawn. The tileserver still
generates navtiles and the metatile format still describes them; this
page records what they are.

A **navtile** is a small raster image associated with a terrain
surface tile. It stores the terrain elevation of that tile's area in
the **navigation SRS** Z axis — for `melown2015`, metres above the
WGS84 ellipsoid. Each pixel's red channel encodes one elevation
sample; the image covers the tile's geographic cell at low resolution.

The term is part of the VTS-geospatial heritage. The word "navigation"
refers to the navigation SRS, not to a specific rendering feature.

## Where navtile data lives

### Metanode flag and height range

Every metanode carries a `flags` byte. Bit 1 (`navtilePresent`) marks
whether the tile has a navtile; the client parses the byte and leaves
the bit unread.

When the flag is set, two `int16` fields at the end of the common
metanode suffix are valid:

```
minHeight   int16   — minimum elevation (navSRS, metres)
maxHeight   int16   — maximum elevation (navSRS, metres)
```

These bound the elevation range of the tile's navtile texture. The
client parses them and shows them in the inspector's node info;
nothing else reads them.

`minZ` and `maxZ` (used for bounding-box construction) are explicit
float32 values in the spatial division node's coordinate system (SDS)
and are completely independent of `minHeight`/`maxHeight`.

See [surface-metatile.md](surface-metatile.md) for the full metanode
binary layout.

### Navtile texture URL

The navtile texture is a separate per-tile HTTP resource, addressed by
the surface's `navUrl` template with the tile's LOD, X, and Y indices.
A legacy mapConfig carries the template in each surface entry; the
compat mapping drops it without a note, and a 3D style has no field
for it.

## Relationship to metatile versions

The client reads versions 4 through 6; the parser rejects anything
outside that range.

| Version | navtile role |
|---------|-------------|
| 4 | Explicit float32 `minZ`/`maxZ`/`surrogatez` in SDS, independent of the navSRS `minHeight`/`maxHeight` range. Quantized geomExtents still present in the stream and read by the client. |
| 5 | Quantized geomExtents removed from stream; SDS horizontal extents added. |
| 6 | Adds the watertight bitplane. |
