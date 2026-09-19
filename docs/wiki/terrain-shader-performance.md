# Terrain color shader performance

Why the terrain color stage was specialized. This is the design record
of the problem that specialization solved: the shape of the cost, why a
general per-fragment interpreter was the wrong tool for the hot path,
and the reasoning that led to baking the layer stack into straight-line
code.

It supersedes the earlier raw profiling notes in
[tile-render-rig-profiling.md](tile-render-rig-profiling.md), which
measured the pre-specialization shader and is kept only as the original
diagnostic record.

## The terrain color stage

The final color of a terrain pixel is a composition of styled
contributions: a base color, one or more textures, illumination from
the surface normal, bump and normal-map detail, atmosphere, and shadow.
The style decides which contributions apply and how they combine. That
description is fixed for a given style and is handed to the renderer per
draw, carrying the dynamic values a draw needs — texture transforms,
blend strengths, constant colors.

## The original approach and its cost

The first implementation executed that description at the wrong time.
One fragment shader read the encoded composition and carried it out per
fragment: it walked the list of contributions, branched on each one's
role, selected textures by a runtime index, and held intermediate
results on a small stack inside the shader. In effect the shader was a
general interpreter for the style's layer stack, running once per pixel.

The trouble is that this generality has a cost the shading math does
not. The shader pays for being able to run any stack, on every fragment,
no matter how simple the actual stack is. Three parts of that generality
are particularly expensive on a GPU:

- **The in-shader stack.** The hardware cannot address its registers by
  a value computed at runtime. A stack indexed by a running depth
  therefore cannot live in registers; it is emulated by a chain of
  comparisons on every read and every write, and it spills the working
  set out of the register file.
- **Texture selection by runtime index.** Choosing which bound texture
  to sample from a runtime index is the same emulation — a comparison
  chain over all the bound textures on every sample.
- **The per-fragment interpretation itself.** The branch on each
  contribution's role, and the re-reading of the encoded description,
  are repeated for every pixel.

Measurement bore this out. On a plain single-surface view the frame is
fill-bound: roughly half of it is the irreducible cost of writing the
pixels once, and the rest is shading. Within the shading, each
individual feature — lighting, normals, atmosphere — is cheap on its
own. The interpreter machinery is a separate slice on top of that,
about a sixth of the shading frame, and its cost profile points at the
register pressure from the emulated stack rather than at heavy
arithmetic. A separate and larger finding sat alongside it: a reachable
discard in the shader defeated the depth and multisample fast paths and
cost far more than the small test it guarded, on the order of a third of
that view's frame.

## The reasoning to specialization

The key observation is that the composition is chosen per style, not per
fragment. Every pixel of a given draw runs the same stack in the same
order. Interpreting that stack anew for each pixel repeats a decision
that was already settled before the draw began.

So the interpretation belongs at the moment the shader is built, not
inside the fragment loop. Bake the fixed structure — which
contributions, in which order, combined how — into straight-line code,
and keep only the genuinely per-draw values in the uniform buffer. The
shader stops being a general machine and becomes the specific program
the style actually needs.

Once the structure is constant, the expensive parts of the generality
disappear on their own. The stack depth is known at each step, so the
in-shader stack becomes ordinary named values in registers and its
emulated indexing vanishes. The texture index is known, so its selection
collapses to a direct sample. The role branches fold away, leaving only
the path each contribution actually takes. None of this changes the
shading math or the per-draw dynamic values; it removes the cost of
deciding, per pixel, what was already fixed per style.

## Outcome

Specialization was implemented on this basis: the renderer builds a
straight-line shader for the structural shape of a style's layer stack
and caches it, while the uniform buffer continues to carry the dynamic
values. On heavily composited views this removed the interpreter cost
described above.

It also clarified the ceiling. On label-heavy, high-oblique views the
terrain color stage is no longer the frame's limiter; the cost there
sits in the geodata and label pipeline instead. That analysis lives in
[geodata-rendering-profiling.md](geodata-rendering-profiling.md).

## Related

- [rendering-architecture.md](rendering-architecture.md) — the
  map/renderer boundary and where terrain composition sits.
- [geodata-rendering-profiling.md](geodata-rendering-profiling.md) —
  the pipeline that limits label-heavy views.
- [tile-render-rig-profiling.md](tile-render-rig-profiling.md) — the
  original pre-specialization profiling record, superseded by this page.
- [backlog.md](backlog.md) — the rig-execution split (36) that carries
  specialization toward a general executor.

## Authoring specialized shaders

The tile fragment template owns statement order, GLSL expressions and
register allocation. The specializer supplies a hierarchical expansion
record; per-draw values remain uniforms. The template follows the shader's
execution order so source selection and the operation consuming its result
can be read together.

The whole file is the implicit root snippet. Blocks use
`#pragma snip name(parameters)` and `#pragma end name`; `//%snip` and
`//%end` are equivalent spellings. Names on closing directives must match.
There are no references between snippets. Directive lines can separate
GLSL tokens within an expression, so expressions use the same syntax as
statement blocks. A directive inside a block comment is rejected, so
commenting a region out leaves no snippet behind.

A declaration without a modifier requires exactly one instance. `optional`
allows zero or one, `multi` allows zero or more, and `multi required`
requires at least one. A `choice` requires exactly one selected direct
child; its alternatives are ordinary single-instance snippets. Choice
bodies contain only alternatives and whitespace.

Data records contain declared scalar parameters and child records. A
record means one instance; an array repeats it in array order. Omission
means zero instances, subject to the declared cardinality. Sibling order
comes from the template. `${name}` refers to a declared parameter in the
current snippet or an ancestor. Child data never inherits. Parameter
shadowing and parameter/child name collisions are rejected.

A template can declare integer counters with `#pragma counter name
initial`, at the top level only. Each expansion starts them at their
initial values. A snippet declaration may carry counter clauses after its
parameter list: `counter(alias = name++)` gives the alias the counter's
value and then increments it, `counter(alias = --name)` decrements it and
gives the alias the result, and `counter(alias = name - 1)` gives the alias
the value minus one and leaves the counter unchanged. `name` is a counter,
or a parameter whose value is a counter's name. The alias is used like a
parameter but is not a data key.
Clauses take effect when the snippet is emitted, in template order, with
`multi` instances in array order; a snippet that is not emitted changes
nothing. An alias value below zero is an expansion error.

`name(index) loop max(counter)` repeats its body with `index` running from
zero up to the largest value the counter reached during the expansion. It
takes no data and contains no snippets. It may precede the snippets that
change the counter.

The tile template keeps its two register stacks this way. Counters `c` and
`n` hold the depth of the color and the normal stack, and the register
declarations are loops over them. Each stack has its own push and pop
snippet (`pushc`, `pushn`, `popc`, `popn`), which the specializer selects
from the layer's target. Blend is the same arithmetic on either stack, so
it is one snippet that receives the stack's counter name as a parameter.
The specializer supplies no register names and no depths; a layer stack
that pops more than it pushed fails expansion.

Contracts are checked in all builds. Template construction checks nesting,
names, cardinalities, and parameter declarations and uses. Expansion checks
the entire selected data tree before emitting source, rejecting unexpected
keys, missing parameters, invalid value shapes, and incorrect instance
counts. Errors identify the snippet path; template errors also include the
line in the parsed template. A parameter used only by an unselected branch
remains valid because it is used within its declared scope.

Template authors control indentation and line breaks. Control lines are
removed; other text is preserved and substitutions are literal. The
specializer supplies no indentation, and the expander does not reformat
GLSL or interpret substituted values as template syntax.

Render flags are resolved when the program is built. A layer carries the
flags it requires; when one of them is off in the frame, the layer is left
out of the program, so the stack depth at every statement is known. The
program cache key records, per layer, whether it is present. Changing a
flag that the stack refers to compiles one more program. The shading-mode
flags and the normal-map flag read inside `srcShade` remain runtime tests;
they do not change the stack.

Mask coverage is a structural shader choice. The discard variant includes
mask uniforms and the coverage test; the discard-free variant contains
neither. Both variants remain separately cached, and mask enablement within
the discard variant remains a per-draw uniform.
