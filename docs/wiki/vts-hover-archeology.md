# VTS geodata hover archeology

See [index.md](index.md) for the wiki table of contents.

The remaining geodata hover and selection code comes from vts-browser-js.
Its historical input contract was application-driven: applications called
the map's hover/click methods with canvas coordinates and subscribed to
feature events. Default navigation controls did not initiate hover.

## History and demo coverage

- March 2017: [201da0ca] implemented geodata hover/click events.
- July 2017: [5cf4d620] fixed events and added an advanced-hover demo.
  The demo registered mouse movement/leave handlers, called `map.hover`,
  and listened for feature enter/leave/hover events.
- October 2017: [642e8cab] added selection styling and a click demo.
- April 2026: [af696bc6] replaced the browser interface with `Viewer`.
  The old public map access was removed; hover/click were not promoted
  to flat `Viewer` methods.
- May 2026: [e4c27d58] removed `MapInterface`, retaining the underlying
  hover/click and selection methods on the legacy map.
- July 2026: [7289d7a8] retained feature events in the typed event bus.
  [2453d76e] subsequently deleted the legacy demo tree.

The hover and selection demos authored a single overlay with explicit
feature IDs such as `blue-line` and `red-line`. The advanced-hover demo
also used an explicit `some-line` ID for geometry lookup. These examples
avoided ID collisions between unrelated features in different tiles.
They demonstrate intended use of the API, not correct identity handling
across server-generated tiles. The inspected history supplies no test
establishing that tiled hover worked correctly.

## What remains usable

[Viewer](../../src/viewer/viewer.ts) exposes subscriptions to
`geo-feature-enter`, `geo-feature-leave`, `geo-feature-hover`, and
`geo-feature-click`. The hit-testing, queued event handling, and
hover/selection styling remain in
[LegacyMap](../../src/map/legacy-map.js) and
[renderer drawing](../../src/renderer/draw.js).

The current public API has no method to initiate geodata hover/click,
set selected feature IDs, or look up tile-exported geometry. Pointer
controls do not call the internal geodata hover/click methods. Testing
these interactions therefore requires a temporary internal diagnostic;
event subscriptions alone do not enable them. Authored geometry lookup
through `viewer.createGeodata().extractGeometry(id)` remains public.

## Identity requirements and the limits of the demos

The feature's top-level `id` is exposed to styles as `#id`. Internal
hover transitions compare that identity, hover/selection appearance
matches it, and exported geometry is indexed by it. These consumers
require identities that distinguish unrelated loaded features and remain
stable for the same feature across tiles. Label placement and collision
handling do not automatically use it; hysteresis uses the key supplied
by the style.

The tileserver's JSON output uses a generated layer-name-plus-counter
ID, restarting the counter for each loaded source layer in each tile.
Unrelated features can share `place-0`; the same feature can receive
different IDs in different tiles. The authored overlays in the historical
demos avoided this problem, so their existence does not establish that
hover identity was reliable on tiled JSON geodata.

[201da0ca]: https://github.com/cartolinadev/cartolina-js/commit/201da0ca
[5cf4d620]: https://github.com/cartolinadev/cartolina-js/commit/5cf4d620
[642e8cab]: https://github.com/cartolinadev/cartolina-js/commit/642e8cab
[af696bc6]: https://github.com/cartolinadev/cartolina-js/commit/af696bc6
[e4c27d58]: https://github.com/cartolinadev/cartolina-js/commit/e4c27d58
[7289d7a8]: https://github.com/cartolinadev/cartolina-js/commit/7289d7a8
[2453d76e]: https://github.com/cartolinadev/cartolina-js/commit/2453d76e
