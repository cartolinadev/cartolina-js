# The map camera

The map has one camera object, `MapCamera` in `src/map/camera.ts`,
owned by `Map` as `map.camera`. It holds what a position encodes,
derives the geometry the renderer and the tile selection need, and is
the only thing the control modes, the autopilot and the public API move.


## Definition and conventions

The definition is the set of values a position encodes: a center in the
navigation SRS, an altitude with the reference it is measured from, the
three angles of the optical axis, the vertical view extent at the
center, and the vertical field of view.

The angles follow the aeronautic convention with the optical axis as the
nose. Yaw is the heading of the axis in degrees clockwise from north.
Pitch is its elevation: -90 looks straight down, 0 at the horizon. Roll
turns the image about the axis, positive turning the screen's up toward
its right.

The altitude reference is `datum` or `terrain`. `datum` is the ellipsoid
of the navigation SRS on a geocentric frame, so the altitude is the
geodetic height, and the SRS's own Z axis on a projected frame; it is
never a geoid. `terrain` measures from the terrain height under the
center. Switching the reference keeps the eye where it is.

The view distance, from the eye to the center, is the distance at which
the view extent fills the frame vertically.

## Positions are data

A position is plain data in one of the formats the public API accepts,
and the camera knows none of them. `src/map/position-codecs.ts` holds a
codec per format; the legacy vts ten-part array is the one in use. Its
`fix` height mode is the `datum` reference and `float` the `terrain`
one. The legacy `subj` view mode has no counterpart and is refused with
a console warning.

`Viewer.getCamera` and `Viewer.jumpTo` expose the definition itself,
and `Viewer.flyTo` animates toward a definition or a position. Flights
interpolate definitions; see [trajectory-behavior.md](trajectory-behavior.md).

## Projection parameters

The camera also carries projection parameters that no position
encodes: the aspect ratio of the render target, whether the projection
is orthographic, a lens shift and a crop factor. They stay outside the
definition so that positions, flights and events never see them.

The lens shift displaces the frame over the image plane, in fractions
of the frame's own width and height. The crop factor shrinks the frame:
a factor of 2 halves it in each direction at twice the image scale,
the shift placing it. Together they render a large image as a grid of
tiles: a crop factor of the grid size and a shift of half a frame per
tile give four quarter-frames that stitch into the single render pixel
for pixel, because the definition, and with it the lighting, stay
those of the whole image. Labels and overlays are still placed per tile,
leading to gaps at seams.

Under an orthographic projection the frame is the view extent high at
every depth, and the camera's scale query scales every depth alike.

## Geometry

The geometry is the physical-SRS derivation of the definition, the
projection parameters, the terrain height under the center and the
vertical exaggeration. The vertical exaggeration belongs to the map,
so the map hands the camera what it needs of it each tick; the camera
reads nothing outside itself.

The modelview matrix is pure rotation: draw sites subtract the eye
from world coordinates before transforming, because large coordinates
lose precision in single-precision matrices. The frustum planes come
from the product of the matrices, so culling follows the lens
parameters too.

## Frame roles

The view camera, `map.camera`, is what a frame is drawn from. The
selection camera, `map.selectionCamera`, is what tile selection culls
and sizes with, and what the vertical exaggeration's view extent comes
from. Outside freeze mode both are the same object.

Freeze mode, the inspector's Shift+Z, makes the selection camera a
still clone. The view keeps moving while the selection stays, which
shows what the traversal chose from the frozen viewpoint. A pass that
draws from the selection camera installs it in the renderer for its
duration through `Map.withSelectionCamera`.

## Terrain and constraints

The terrain heights come from the elevation store, through nine probes
the camera keeps registered from the center to the eye's footprint. The
probes ask for a quarter of the view extent: coarse on purpose, so a
panning camera moves over the terrain's average and not every bump,
and the surface it moves over does not depend on how the terrain has
loaded. A probe without an answer keeps the height last accepted for
it, so a moving camera never loses its height.

`constrain` keeps the camera within the limits the browser configures:
the view extent inside its range, the tilt within what the distance to
the horizon allows far from the planet, and the eye clear of the
terrain under it. The clearance rule reads the nine probes as the eye's
footprint at nine pitches between straight down and the current one,
and takes the least steep pitch that clears the terrain. While a probe
has no height yet the rule stands down.
