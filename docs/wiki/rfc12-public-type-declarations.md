# RFC 12: Ship the public type declarations

**Status:** Draft
**Opened:** 2026-08-17
**Related:** [backlog.md](backlog.md) entries 42, 48, 12,
[api-and-lifecycle.md](api-and-lifecycle.md),
[architecture.md](architecture.md)


## Motivation

The library is authored in TypeScript and its public surface is fully
typed. `Viewer` carries 68 JSDoc blocks over a flat method surface,
`StyleSpecification` in [style-schema.ts](../../src/map/style-schema.ts)
describes the only authored map contract, and the config catalogue in
[viewer-config.ts](../../src/viewer-config.ts) documents each public key.
None of that reaches an application.

Two separate things stand in the way.

The published bundle carries no `.d.ts`. A TypeScript application that
loads `cartolina.min.esm.js` sees `any`, so it writes its own
declarations for the parts it uses. Hand-written declarations are not
checked against the library: when a signature changes, the application
still compiles and fails at runtime instead.

The entry point also exports almost no types.
[src/viewer/index.ts](../../src/viewer/index.ts) exports `map()`,
`runtimeOptionsFromUrl`, and the type alias `Map`. `StyleSpecification`
is not among them. An application assembling a style object therefore
has no name for the thing it is assembling, and shipping declarations
alone would not give it one.

The result is that the two best-documented files in the repository are
unreadable from outside it, while the contract they describe is the only
way to author a map at all — a state that dates from RFC 11, which
removed the second runtime map model.


## What the declaration emit already produces

Running `tsc --emitDeclarationOnly` over both public entries reports 67
declaration errors, all of them TS9005 or TS9006 on legacy JavaScript
modules with no nameable type. That count is the reason backlog 42
recorded this work as blocked on the JavaScript-to-TypeScript migration.

The emit runs anyway, and what it produces for the public surface is
complete. `viewer.d.ts` types every public method, preserves the JSDoc,
and contains no `any`. `Viewer.Config` survives intact, including
`style: string | StyleSchema.StyleSpecification` and
`options?: viewerConfig.PublicConstructionConfig`.
`style-schema.d.ts` likewise contains no `any`.

What a consumer cannot use is the graph around those files. The emitted
declarations import modules whose own declaration was never written, so
type resolution fails on twelve distinct specifiers:

| Module | State |
|---|---|
| `map/camera`, `map/credit` | sidecar in `src` |
| `map/legacy-map`, `map/surface-tree` | sidecar in `src` |
| `map/position`, `map/srs`, `map/texture` | no declaration |
| `inspector/inspector` | `Map` field |
| `viewer/ui/ui`, `viewer/autopilot/autopilot` | public getter |
| `viewer/presenter/presenter` | public getter |
| `viewer/control-mode/control-mode` | private field |

The four sidecars are absent from the output for a mechanical reason:
`tsc` does not copy a source `.d.ts` into `outDir`. Backlog 42 names
this and it needs a copy step, not authorship.

Five of the remaining eight are reachable only because a class holds
the object as a member. `controlMode` is private and `inspector` is a
`Map` field; neither belongs in a published declaration. `ui`,
`autopilot`, and `presenter` are public getters returning legacy
objects — the public sub-objects that
[architecture.md](architecture.md) already rules out for new API, and
which backlog 12 tracks for flattening into `Viewer` methods.

That leaves `position`, `srs`, and `texture` as the modules whose types
an application genuinely observes; `getPosition()` returns a
`MapPosition`.

The measured obstacle is therefore a copy step, three declarations, and
a boundary decision about five members — not the migration.


## Design

### 1. The entries export their public types

`src/viewer/index.ts` re-exports the types an application names when it
calls the library: `StyleSpecification` and the specification types
below it, `PublicConstructionConfig`, `PublicRuntimeConfig`,
`PositionInput`, `TransformRequestCallback`, `VisibilityProfile`,
`ViewerEventMap`, `OverlaySpec`, and `VerticalExaggerationSpec`. Most
already exist as aliases in the `Viewer` namespace; the export list is
what is missing.

`src/compat/index.ts` does the same for the converter's option and
result types.

The exported set is the public contract. A type not exported from an
entry is internal, whatever its source visibility.

### 2. The declaration graph closes

Three changes, in order of how much they decide:

`ui`, `autopilot`, and `presenter` stop being public getters. Backlog
12 already proposes promoting their capabilities to flat `Viewer`
methods; this RFC makes that a precondition rather than a cleanup,
because a published declaration cannot describe a legacy object without
either petrifying it in a sidecar or degrading it to `any`.

`controlMode` and `inspector` leave the declaration surface. Both are
internal ownership, and neither is named by any public signature.

`position`, `srs`, and `texture` get declarations. These are legacy
JavaScript modules whose types an application observes, so a sidecar is
the accurate description of what exists today; writing one does not
commit to keeping the module.

The four existing sidecars are copied into the emit output by the build.

### 3. Distribution and versioning

Types ship as a package, because TypeScript resolves declarations from
disk and never from a runtime `import()` URL. Backlog 42 records two
options and prefers a type-only package consumed as a devDependency
while the runtime bundle still loads from the CDN by profile. This RFC
adopts that, since it fits the loading model the project already uses
and does not require the runtime bundle to move.

The version a consumer pins must mean something. The current
`package.json` version is `2.50.30-feature_body_defaults.d9362fb8` — a
branch name and a commit hash, generated by the version-bump hook. That
is a build identifier, not a version. This RFC defines a release
version distinct from the build identifier, and states what a breaking
change to the style specification is, so `version: 2` in a style has a
stated relationship to the library version that reads it.

### 4. The reference is generated from the declarations

The published reference for the style specification, the config keys,
and the `Viewer` API is generated from the same declarations this RFC
ships. It is not written by hand.

This is a design decision, not a convenience. A hand-written reference
and the types it describes diverge, and the divergence is invisible to
both. Generation makes the reference unable to claim anything the
declarations do not say.

It also fixes where the reference lives. Generated reference is
user-facing and belongs with the public documentation, not in this
wiki, which is contributor documentation about the design and its
reasons.

The reference generator, its output format, and the site integration
are not specified here.


## Alternatives considered

**Finish the JavaScript-to-TypeScript migration first.** This is what
backlog 42 concluded. The measurement above shows the public surface
does not depend on it: `viewer.d.ts` is already complete and free of
`any`. The migration is also explicitly opportunistic —
[architecture.md](architecture.md) moves `LegacyMap` behaviour into
`Map` "when feature work already touches that area" — so it has no
completion date to wait for.

**Ship a full npm package containing bundle and types.** Rejected for
now: applications load the runtime bundle from a CDN URL selected by
profile, and a full package would either duplicate that or replace a
working delivery path as a side effect of shipping types. The
type-only package leaves the runtime path alone. Nothing here prevents
a full package later.

**Hand-write the public declaration file.** A single curated `.d.ts`
would sidestep the graph problem entirely. Rejected: it is a second
copy of the public surface, maintained by hand, with the same failure
mode as a consumer's hand-written shim — it compiles when it is wrong.

**Give the unnameable legacy modules opaque `any` placeholders.**
Rejected for the modules an application observes, since the result
types nothing. Accepted implicitly for modules that leave the
declaration surface under section 2, where the point is that they are
not described at all.

**Split this into two changes, types and documentation.** Rejected.
The two share a source, and separating them is how the reference ends
up hand-written: whoever writes it will not have the declarations in
front of them.


## Migration

No application changes. The library gains exports and an artifact;
nothing existing changes meaning.

Steps, in dependency order:

1. Define the release version scheme and what breaks a style.
2. Promote `ui`, `autopilot`, and `presenter` to `Viewer` methods
   (backlog 12); remove `controlMode` and `inspector` from the
   declaration surface.
3. Write sidecars for `position`, `srs`, and `texture`.
4. Add the declaration emit and the sidecar copy step to the build.
5. Export the public types from both entries.
6. Publish the type-only package.
7. Generate and publish the reference.

Steps 1 through 6 deliver a usable typed artifact. Step 7 depends on
them and may follow separately.

Backlog 48 (withdraw the global build) is independent and blocked on
deployment; it is not a step here.


## Open questions

- Does the release version track the style specification version, or
  are they versioned separately?
- Do the generated reference and the type-only package share a release
  cadence, or does the reference publish from `main`?
- Do `position`, `srs`, and `texture` warrant sidecars, or is any of
  the three close enough to TypeScript conversion that converting it
  is the cheaper answer?
