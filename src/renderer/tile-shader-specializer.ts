/*
 * tile-shader-specializer.ts — assemble the tile fragment shader
 * for a given layer stack
 *
 * A style's layer stack is fixed per draw, not per fragment, so
 * the composition it describes is baked into straight-line GLSL
 * whose opcodes are compile-time constants. The generated main()
 * flattens the layer stack into scope-level registers and calls
 * the shared opcode helper functions. The UBO still carries the
 * per-draw dynamic values (texture transforms, blend alphas,
 * constant colors), so no per-tile recompilation is needed —
 * programs are keyed by the structural shape of the layer stack.
 *
 * The template owns GLSL structure and expression composition. This
 * module supplies the register allocation and per-layer
 * expansion data.
 */


import ShaderTemplate from './shader-template';
import specializerTemplate from './shaders/tile.frag.template.glsl';


/** Structural description of one active layer. */
export type LayerDesc = {
    target: 'color' | 'normal';
    source:
        | 'constant' | 'texture' | 'shade' | 'pop'
        | 'atm-density' | 'none' | 'normal-flat';
    operation:
        | 'push' | 'blend' | 'atm-color' | 'shadows';

    srcShadeType?: 'diffuse' | 'specular';
    srcTextureUVs?: 'internal' | 'external';
    srcTextureSampling?: 'raw' | 'normal';
    srcTextureMaskIdx?: number;

    opBlendMode?:
        | 'overlay' | 'add' | 'multiply'
        | 'specular-multiply';

    srcTextureIdx?: number;
    flagMask: number;
}


/**
 * Cache key from the layer-stack shape and the render flags the
 * stack refers to.
 * @param renderFlags the frame's `Renderer.RenderFlags` bits
 */
export function layerSignature(
    layers: LayerDesc[], renderFlags: number,
): string {

    const parts: string[] = [];

    for (const layer of layers) {

        // a layer left out of the program contributes no shape
        if (!isActive(layer, renderFlags)) {

            parts.push('-');
            continue;
        }

        let key =
            `${layer.target[0]}`
            + `${layer.source[0]}`
            + `${layer.operation[0]}`;

        if (layer.source === 'shade')
            key += layer.srcShadeType![0];

        if (layer.source === 'texture') {
            key += layer.srcTextureUVs![0]
            + layer.srcTextureSampling![0];
            key += layer.srcTextureIdx;
            if (layer.srcTextureMaskIdx! >= 0)
            key += `m${layer.srcTextureMaskIdx}`;
        }

        if (layer.operation === 'blend')
            key += layer.opBlendMode![0];

        parts.push(key);
    }

    return parts.join('|');
}


/**
 * Build expansion data without assembling GLSL expressions or statements.
 * A layer whose `flagMask` bits are not all set in `renderFlags` is left
 * out of the program.
 * @param renderFlags the frame's `Renderer.RenderFlags` bits
 */
export function specializeFragmentSource(
    layers: LayerDesc[], discard: boolean, renderFlags: number,
): string {

    let colorDepth = 0;
    let normalDepth = 1;
    let maxColorDepth = 0;
    let maxNormalDepth = 1;
    const records = layers.flatMap((layer, idx): ShaderTemplate.Data[] => {

        // idx stays the layer's index in the layer ubo
        if (!isActive(layer, renderFlags)) return [];

        const depth = layer.target === 'color' ? colorDepth : normalDepth;
        const register = layer.target === 'color' ? 'c' : 'n';
        const popped = layer.source === 'pop';
        const source: ShaderTemplate.Data = {};
        const operation: ShaderTemplate.Data = {};

        source[layer.source] = {};
        if (popped) source.pop = { popReg: `${register}${depth - 1}` };
        if (layer.source === 'shade') source.shade = {
            nTop: `n${normalDepth - 1}`,
            specular: layer.srcShadeType === 'specular',
        };
        if (layer.source === 'texture') source.texture = {
            texIdx: layer.srcTextureIdx!,
            maskIdx: layer.srcTextureMaskIdx !== undefined
                && layer.srcTextureMaskIdx >= 0
                ? layer.srcTextureMaskIdx : -1,
            normalSampling: layer.srcTextureSampling === 'normal',
            coordinates: {
                [layer.srcTextureUVs === 'internal'
                    ? 'internal' : 'external']: {},
            },
        };

        if (layer.operation === 'push')
            operation.push = { reg: `${register}${depth}` };
        if (layer.operation === 'blend') {

            const mode = layer.opBlendMode!;
            operation.blend = {
                base: `${register}${depth - (popped ? 2 : 1)}`,
                method: mode === 'specular-multiply'
                    ? { [mode]: {} }
                    : { standard: { mode: { [mode]: {} } } },
            };
        }
        if (layer.operation === 'atm-color' || layer.operation === 'shadows')
            operation[layer.operation] = { reg: `c${colorDepth - 1}` };

        if (layer.operation === 'push') {

            if (layer.target === 'color') colorDepth++;
            if (layer.target === 'normal') normalDepth++;
        }
        if (popped) {

            if (layer.target === 'color') colorDepth--;
            if (layer.target === 'normal') normalDepth--;
        }
        maxColorDepth = Math.max(maxColorDepth, colorDepth);
        maxNormalDepth = Math.max(maxNormalDepth, normalDepth);

        return [{
            idx, source, operation,
            whitewash: layer.target === 'color' ? {} : [],
        }];
    });

    // declare all stack registers at function scope; n0 holds the
    // flat normal, the bottom of the normal stack
    return template.expand({
        maskUniforms: discard ? {} : [],
        discard: discard ? {} : [],
        normalRegisters: Array.from(
            { length: maxNormalDepth }, (_, depth) => ({ depth })),
        colorRegisters: Array.from(
            { length: maxColorDepth }, (_, depth) => ({ depth })),
        layers: records,
        finalColor: colorDepth >= 1
            ? { color: { index: colorDepth - 1 } } : { black: {} },
    });
}


/** True when every render flag the layer requires is set. */
function isActive(layer: LayerDesc, renderFlags: number): boolean {

    return (renderFlags & layer.flagMask) === layer.flagMask;
}


const template = new ShaderTemplate(specializerTemplate);
