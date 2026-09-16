# The map camera

The map has one camera object, `MapCamera` in `src/map/camera.ts`,
owned by `Map` as `map.camera`. It holds what a position encodes,
derives the geometry the renderer and the tile selection need, and is
the only thing the control modes, the autopilot and the public API move.


## Definition

The definition is the set of values a position encodes: a center in the
navigation SRS, an altitude with the reference it is measured from, the
three angles of the optical axis, the vertical view extent at the
center, and the vertical field of view. `set` is the one writer; every
operation goes through it, and each write invalidates the cached
geometry and marks the map dirty.

The angles follow the aeronautic convention with the optical axis as the
nose. Yaw is the heading of the axis in degrees clockwise from north.
Pitch is its elevation: -90 looks straight down, 0 at the horizon. Roll
turns the image about the axis, positive turning the screen's up toward
its right.

The altitude reference is `datum` or `terrain`. `datum` is the ellipsoid
of the navigation SRS on a geocentric frame, so the altitude is the
geodetic height, and the SRS's own Z axis on a projected frame; it is
never a geoid. `terrain` measures from the terrain height under the
center. The camera samples that height once per tick and keeps the
last accepted value, so switching the reference keeps the eye where it
is.

The view distance, from the eye to the center, follows from the view
extent and the field of view: it is the distance at which the view
extent fills the frame vertically.

## Positions are data

A position is plain data in one of the formats the public API accepts,
and the camera knows none of them. `src/map/position-codecs.ts` holds a
codec per format; the legacy vts ten-part array is the one in use, read by
`setPosition` and written by `getPosition`, the URL and the
`map-position-changed` payload. Its `fix` height mode is the `datum`
reference and `float` the `terrain` one.

The legacy `subj` view mode has no counterpart and is refused with a console
warning; the camera keeps its state.

`Viewer.getCamera` and `Viewer.jumpTo` expose the definition itself,
and `Viewer.flyTo` animates toward a definition or a position. Flights
interpolate definitions; see [trajectory-behavior.md](trajectory-behavior.md).

## Projection parameters

The camera also carries projection parameters that no position
encodes: the aspect ratio of the render target, which `Map.tick` sets
from the canvas each tick, whether the projection is orthographic,
which the inspector toggles with Shift+O, and two lens shift parameters for
pan oblique or tiled rendering. They stay outside the definition so that
positions, flights and events never see them, and a clone keeps them.

The lens shift displaces the frame over the image plane, in fractions
of the frame's own width and height. The crop factor shrinks the frame:
a factor of 2 halves it in each direction at twice the image scale,
the shift placing it. Together they may be used to render a large image as a
grid of tiles: a crop factor of the grid size and a shift of half a frame per
tile give four quarter-frames that stitch into the single render pixel
for pixel, because the definition, and with it the lighting, stay
those of the whole image. Labels and overlays are still placed per tile,
leading to gaps at seams.

Under an orthographic projection the frame is the view extent high at
every depth. Terrain selection reads the projection through the
camera's scale query, which scales every depth alike in that case.

## Geometry

`geometry` is the world-space derivation of the definition, the
projection parameters, the accepted terrain height and the vertical
exaggeration. It is cached and rebuilt on the first read after any of
those change, so within a frame every reader sees the same values. The
exaggeration is the one input the camera does not own: once per tick,
before the frame is drawn, `Map.tick` tells the view camera and the
frozen selection camera the generation of the exaggeration
configuration and the view extent the exaggeration follows, the
selection camera's.

The center goes to the physical SRS with its altitude exaggerated the
way terrain is. The camera axes are unit vectors in the local
north-east-down frame at the center, taken to the physical SRS by the
frame conversions in `src/map/illumination.ts`. The eye sits behind the
center along the optical axis at the view distance. The near and far
planes scale with the eye's height above the terrain and its distance
from the center.

The modelview matrix is pure rotation: draw sites subtract the eye
from world coordinates before transforming to avoid using large numbers
which could cause numerical instability. The projection matrix follows the
parameters above, and the frustum planes come from their product, so culling
follows the lens parameters too. The camera answers the visibility queries,
which are conservative box and point-set tests against those planes, and the
scale query: how many normalized device units a metre spans at a
distance, which drives the texel size of tile selection and the size of
labels.

## Frame roles

The view camera, `map.camera`, is what a frame is drawn from: the
renderer's frame buffers, the rigs, the labels and the depth hitmap.
The selection camera, `map.selectionCamera`, is what tile selection
culls and sizes with, and what the vertical exaggeration's view extent
comes from. Outside freeze mode both are the same object.

Freeze mode, the inspector's Shift+Z, makes the selection camera a
clone: a still copy of the definition, the projection parameters and
the terrain height that is never updated. The view keeps moving while
the selection stays, which shows what the traversal chose from the
frozen viewpoint. The two passes that draw from the selection camera,
the elevation pass and the frustum capture, install it in the renderer
for their duration through `Map.withSelectionCamera`; everything else
reads the view camera.

## Terrain and constraints

The terrain heights come from the elevation store. The camera keeps
nine positions registered with the map, from the center to the eye's
footprint, at a resolution of a quarter of the view extent: coarse on
purpose, so a panning camera follows the terrain's average and not
every bump. Once per tick, before the frame is drawn, the camera
accepts the heights the store has answered so far, and a position
without an answer keeps the height last accepted for it, so the
geometry is constant for the frame and a moving camera never loses its
height. A changed center height marks the map dirty and fires
`map-position-fixed-height-changed`.

`constrain` keeps the camera within the limits the browser configures:
the view extent inside its range, the tilt within what the distance to
the horizon allows far from the planet, and the eye clear of the
terrain under it. The clearance rule reads the accepted heights of
the nine positions, each being the footprint of the eye at one pitch
between straight down and the current one, and picks the least steep
pitch that clears the terrain by the required distance, interpolated
between neighbouring positions. While a position has no height yet the
rule stands down.
