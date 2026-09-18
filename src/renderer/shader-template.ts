/* shader-template.ts - expand hierarchical shader snippets. */

/**
 * A shader template with hierarchical, data-driven snippets. Control tags
 * disappear; literal text and substituted scalar values are kept verbatim.
 * Parse once, then expand for each structural shader variant.
 */
class ShaderTemplate {

    constructor(source: string) {

        // Join authored continuations before recognizing expansion sites.
        source = source.replace(/\\\n[ \t]*/g, '');
        const tokens = new RegExp(
            String.raw`^[ \t]*(?:#pragma[ \t]+|//%)(snippet|end)\b`
            + String.raw`([^\n]*)(?:\n|$)`
            + String.raw`|/\*%(snippet|end)\b([\s\S]*?)(?:\*/|$)`
            + String.raw`|\$\{([^}]+)\}`, 'gm');
        const stack = [{ name: '<root>', nodes: this.nodes_ }];
        let offset = 0;

        for (const match of source.matchAll(tokens)) {

            const current = stack[stack.length - 1];
            current.nodes.push(source.slice(offset, match.index));
            offset = match.index! + match[0].length;

            if (match[5] !== undefined) {

                current.nodes.push({ kind: 'scalar', name: match[5] });
                continue;
            }

            if (match[3] && !match[0].endsWith('*/'))
                throw new Error(`Unclosed shader tag: ${match[0]}`);

            const command = match[1] ?? match[3];
            const name = (match[2] ?? match[4]).trim();
            if (!/^[\w.-]+$/.test(name))
                throw new Error(`Invalid shader snippet tag: ${match[0]}`);

            if (command === 'snippet') {

                const nodes: ShaderTemplate.Node[] = [];
                current.nodes.push({ kind: 'snippet', name, nodes });
                stack.push({ name, nodes });
            }

            if (command === 'end') {

                if (stack.length === 1 || current.name !== name)
                    throw new Error(
                        `Shader snippet '${current.name}' closed by '${name}'`);
                stack.pop();
            }
        }

        if (stack.length !== 1)
            throw new Error(
                `Unclosed shader snippet '${stack[stack.length - 1].name}'`);
        this.nodes_.push(source.slice(offset));
    }

    /** Expand children locally; scalar values inherit from ancestor records. */
    expand(data: ShaderTemplate.Data): string {

        const output: string[] = [];
        const scopes: ShaderTemplate.Data[] = [];
        const visit = (
            nodes: ShaderTemplate.Node[], record: ShaderTemplate.Data,
        ): void => {

            scopes.unshift(record);
            for (const node of nodes) {

                if (typeof node === 'string') {

                    output.push(node);
                    continue;
                }

                if (node.kind === 'scalar') {

                    const scope = scopes.find(s =>
                        Object.prototype.hasOwnProperty.call(s, node.name));
                    const value = scope?.[node.name];
                    if (__DEV__ && (value === undefined
                        || typeof value === 'object'))
                        throw new Error(`Missing shader scalar '${node.name}'`);
                    output.push(String(value));
                }

                if (node.kind === 'snippet') {

                    const child = Object.prototype.hasOwnProperty.call(
                        record, node.name)
                        ? record[node.name] : undefined;
                    if (child === undefined) continue;
                    if (__DEV__ && (child === null || typeof child !== 'object'))
                        throw new Error(`Invalid shader child '${node.name}'`);
                    const records = Array.isArray(child) ? child : [child];
                    for (const entry of records)
                        visit(node.nodes, entry as ShaderTemplate.Data);
                }
            }
            scopes.shift();
        };

        visit(this.nodes_, data);
        return output.join('');
    }

    private readonly nodes_: ShaderTemplate.Node[] = [];
}

namespace ShaderTemplate {

    export type Data = {
        [name: string]: string | number | boolean | Data | Data[] | undefined;
    };

    export type Node = string
        | { kind: 'scalar'; name: string }
        | { kind: 'snippet'; name: string; nodes: Node[] };
}

export default ShaderTemplate;
