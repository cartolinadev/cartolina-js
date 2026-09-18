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
 * module supplies the register allocation, indentation, and per-layer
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
 * Cache key from the layer-stack shape.
 */
export function layerSignature(
    layers: LayerDesc[],
): string {

    const parts: string[] = [];

    for (const layer of layers) {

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

        if (layer.flagMask)
            key += `f${layer.flagMask}`;

        parts.push(key);
    }

    return parts.join('|');
}


/** Build expansion data without assembling GLSL expressions or statements. */
export function specializeFragmentSource(layers: LayerDesc[]): string {

    let colorDepth = 0;
    let normalDepth = 1;
    let maxColorDepth = 0;
    let maxNormalDepth = 1;
    const records = layers.map((layer, idx): ShaderTemplate.Data => {

        const depth = layer.target === 'color' ? colorDepth : normalDepth;
        const register = layer.target === 'color' ? 'c' : 'n';
        const popped = layer.source === 'pop';
        const operand = popped
            ? { popped: {}, popReg: `${register}${depth - 1}` }
            : { direct: {} };
        const source: ShaderTemplate.Data = {};
        const operation: ShaderTemplate.Data = {};

        source[layer.source] = {};
        if (layer.source === 'shade') {

            source.shade = {
                nTop: `n${normalDepth - 1}`,
                specular: layer.srcShadeType === 'specular',
            };
        }
        if (layer.source === 'texture') {

            source.texture = {
                texIdx: layer.srcTextureIdx!,
                maskIdx: layer.srcTextureMaskIdx !== undefined
                    && layer.srcTextureMaskIdx >= 0
                    ? layer.srcTextureMaskIdx : -1,
                normalSampling: layer.srcTextureSampling === 'normal',
                [layer.srcTextureUVs === 'internal'
                    ? 'internal' : 'external']: {},
            };
        }

        if (layer.operation === 'push')
            operation.push = { reg: `${register}${depth}` };
        if (layer.operation === 'blend') {

            const mode = layer.opBlendMode!;
            operation.blend = {
                base: `${register}${depth - (popped ? 2 : 1)}`,
                ...(mode === 'specular-multiply'
                    ? { [mode]: operand }
                    : { standard: { [mode]: operand } }),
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

        return {
            idx, source, operation,
            ind: layer.flagMask ? '        ' : '    ',
            guardOpen: layer.flagMask ? { flagMask: layer.flagMask } : [],
            guardClose: layer.flagMask ? {} : [],
            whitewash: layer.target === 'color' ? {} : [],
        };
    });

    // declare all stack registers at function scope; normal
    // registers start at flatNormal so a runtime-skipped push
    // (a flag-gated normal layer) leaves the stack top at the
    // flat normal, matching the interpreter's runtime stack
    return template.expand({
        normalRegisters: Array.from(
            { length: maxNormalDepth }, (_, depth) => ({ depth })),
        colorRegisters: Array.from(
            { length: maxColorDepth }, (_, depth) => ({ depth })),
        layers: records,
        color: colorDepth >= 1 ? { index: colorDepth - 1 } : [],
        black: colorDepth >= 1 ? [] : {},
    });
}


const template = new ShaderTemplate(specializerTemplate);
