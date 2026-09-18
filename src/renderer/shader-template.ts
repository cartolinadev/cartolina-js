/* shader-template.ts - validate and expand hierarchical shader snippets. */

/**
 * Parses authored snippet contracts once and checks expansion data before
 * emitting GLSL. Parameters have lexical scope; children use local data.
 * Formatting belongs to the template and is preserved during expansion.
 */
class ShaderTemplate {

    /** Parse block directives and validate every branch's parameter scope. */
    constructor(source: string) {

        const stack = [this.root_];
        const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const declaration = new RegExp(
            '^([A-Za-z_][\\w-]*)(?:\\(([^)]*)\\))?'
            + '(?:[ \\t]+(optional|multi(?: required)?|choice))?$');

        lines.forEach((text, index) => {

            const line = index + 1;
            const parent = stack[stack.length - 1];
            const path = stack.map(node => node.name).join('.');
            const fail = (message: string): never => {
                throw new Error(`${path} (line ${line}): ${message}`);
            };
            const directive = text.trimEnd().match(
                /^\s*(?:#pragma[ \t]+|\/\/%)(snip\w*|end)\b(.*)$/);

            if (directive) {

                const [, command, argument] = directive;
                if (command === 'end') {

                    if (stack.length === 1 || argument.trim() !== parent.name)
                        fail(`unexpected end '${argument.trim()}'`);
                    stack.pop();
                }

                if (command !== 'end') {

                    const match = argument.trim().match(declaration);
                    if (command !== 'snip' || !match)
                        fail(`invalid snippet declaration '${text.trim()}'`);
                    const [, name, parameters, mode] = match!;
                    const snippet: ShaderTemplate.Snippet = {
                        name, line, parts: [],
                        parameters: parameters?.trim()
                            ? parameters.split(',').map(name => name.trim())
                            : [],
                        mode: (mode ?? 'one') as ShaderTemplate.Mode,
                    };
                    parent.parts.push(snippet);
                    stack.push(snippet);
                }
                return;
            }

            // Substitutions are parsed once; their values are never reparsed.
            let offset = 0;
            for (const match of text.matchAll(/\$\{([^}]*)\}/g)) {

                parent.parts.push(text.slice(offset, match.index));
                parent.parts.push({ parameter: match[1], line });
                offset = match.index! + match[0].length;
            }
            const tail = text.slice(offset);
            if (tail.includes('${')) fail('unclosed parameter substitution');
            parent.parts.push(tail);
        });

        if (stack.length !== 1) {

            const node = stack[stack.length - 1];
            throw new Error(
                `${stack.map(node => node.name).join('.')} `
                + `(line ${node.line}): unclosed snippet`);
        }
        this.checkTemplate(this.root_, new Map(), 'root');
    }

    /** Validate the complete selected tree before emitting any shader text. */
    expand(data: ShaderTemplate.Data): string {

        this.checkData(this.root_, data, 'root');
        const output: string[] = [];
        const emit = (
            node: ShaderTemplate.Snippet,
            record: ShaderTemplate.Data,
            inherited: ShaderTemplate.Data,
        ): void => {

            const scope = { ...inherited, ...record };
            for (const part of node.parts) {

                if (typeof part === 'string') output.push(part);
                if (typeof part !== 'string' && 'parameter' in part)
                    output.push(String(scope[part.parameter]));
                if (typeof part !== 'string' && 'parts' in part) {

                    const value = Object.prototype.hasOwnProperty.call(
                        record, part.name) ? record[part.name] : undefined;
                    for (const child of this.instances(value))
                        emit(part, child as ShaderTemplate.Data, scope);
                }
            }
        };

        emit(this.root_, this.instances(data)[0] as ShaderTemplate.Data, {});
        return output.join('');
    }

    private checkTemplate(
        node: ShaderTemplate.Snippet,
        inherited: Map<string, { used: boolean }>,
        path: string,
    ): void {

        const fail = (message: string, line = node.line): never => {
            throw new Error(`${path} (line ${line}): ${message}`);
        };
        const bindings = new Map(inherited);
        for (const name of node.parameters) {

            if (!/^[A-Za-z_]\w*$/.test(name))
                fail(`invalid parameter '${name}'`);
            if (bindings.has(name))
                fail(`parameter '${name}' already declared`);
            bindings.set(name, { used: false });
        }

        const children = new Set<string>();
        for (const part of node.parts) {

            if (typeof part === 'string') {

                if (node.mode === 'choice' && part.trim())
                    fail('choice may contain only alternatives and whitespace');
                continue;
            }
            if ('parameter' in part) {

                if (node.mode === 'choice')
                    fail('choice cannot contain substitutions', part.line);
                const binding = bindings.get(part.parameter);
                if (!binding) fail(`undeclared '${part.parameter}'`, part.line);
                binding!.used = true;
            }
            if ('parts' in part) {

                if (children.has(part.name) || bindings.has(part.name))
                    fail(`conflicting child '${part.name}'`, part.line);
                if (node.mode === 'choice' && part.mode !== 'one')
                    fail('choice alternatives must be single instances',
                        part.line);
                children.add(part.name);
                this.checkTemplate(part, bindings, `${path}.${part.name}`);
            }
        }
        if (node.mode === 'choice' && !children.size)
            fail('choice requires alternatives');
        for (const name of node.parameters) {
            if (!bindings.get(name)!.used) fail(`unused parameter '${name}'`);
        }
    }

    private checkData(
        node: ShaderTemplate.Snippet,
        value: ShaderTemplate.Value | undefined,
        path: string,
    ): void {

        const fail = (message: string): never => {
            throw new Error(`${path}: ${message}`);
        };
        const records = this.instances(value);
        const count = records.length;
        if ((node.mode === 'one' || node.mode === 'choice') && count !== 1)
            fail(`expected exactly one instance, got ${count}`);
        if (node.mode === 'optional' && count > 1)
            fail(`expected zero or one instance, got ${count}`);
        if (node.mode === 'multi required' && count === 0)
            fail('expected at least one instance, got 0');

        const children = node.parts.filter(
            (part): part is ShaderTemplate.Snippet =>
                typeof part !== 'string' && 'parts' in part);
        const keys = new Set([...node.parameters,
            ...children.map(child => child.name)]);

        for (const [index, record] of records.entries()) {

            const at = node.mode.startsWith('multi')
                ? `${path}[${index}]` : path;
            const error = (message: string): never => {
                throw new Error(`${at}: ${message}`);
            };
            if (record === null || typeof record !== 'object'
                || Array.isArray(record)) error('expected a data record');
            const data = record as ShaderTemplate.Data;
            for (const name of Object.keys(data)) {
                if (!keys.has(name)) error(`unexpected key '${name}'`);
            }
            for (const name of node.parameters) {

                const scalar = Object.prototype.hasOwnProperty.call(data, name)
                    ? data[name] : undefined;
                if (typeof scalar !== 'string' && typeof scalar !== 'number'
                    && typeof scalar !== 'boolean')
                    error(`expected scalar parameter '${name}'`);
            }

            const supplied = (name: string): ShaderTemplate.Value | undefined =>
                Object.prototype.hasOwnProperty.call(data, name)
                    ? data[name] : undefined;
            if (node.mode === 'choice') {

                const selected = children.filter(child =>
                    this.instances(supplied(child.name)).length > 0);
                if (selected.length !== 1)
                    error(`expected exactly one child, got ${selected.length}`);
                const child = selected[0];
                this.checkData(child, supplied(child.name),
                    `${at}.${child.name}`);
            }
            if (node.mode !== 'choice') {

                for (const child of children)
                    this.checkData(child, supplied(child.name),
                        `${at}.${child.name}`);
            }
        } // records
    }

    private instances(
        value: ShaderTemplate.Value | undefined,
    ): ShaderTemplate.Value[] {

        if (value === undefined) return [];
        return Array.isArray(value) ? value : [value];
    }

    private readonly root_: ShaderTemplate.Snippet = {
        name: 'root', line: 1, mode: 'one', parameters: [], parts: [],
    };
}

namespace ShaderTemplate {

    export type Value = string | number | boolean | Data | Data[];
    export type Data = { [name: string]: Value | undefined };
    export type Mode =
        'one' | 'optional' | 'multi' | 'multi required' | 'choice';
    export type Snippet = {
        name: string;
        line: number;
        mode: Mode;
        parameters: string[];
        parts: (string | { parameter: string; line: number } | Snippet)[];
    };
}

export default ShaderTemplate;
