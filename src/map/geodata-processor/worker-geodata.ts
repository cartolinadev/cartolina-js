/*
 * worker-geodata.ts - decode delivered geodata into the worker's own form
 */

import * as mvt from './worker-mvt';


/**
 * Reads JSON geodata or decodes an MVT payload. JSON's opening brace
 * may follow any whitespace allowed by JSON.
 *
 * @param buffer the payload bytes
 * @returns JSON text or decoded planar geodata
 */
export function decodeRaw(buffer: ArrayBuffer): string | Geodata {

    const bytes = new Uint8Array(buffer);
    let index = 0;

    while (bytes[index] === 0x20 || bytes[index] === 0x09
        || bytes[index] === 0x0A || bytes[index] === 0x0D) index++;

    if (bytes[index] === 0x7B) return new TextDecoder().decode(buffer);

    return mvt.decode(buffer);
}


/**
 * Turns a delivered geodata document into the form the builders and the
 * heightcoding jobs read, in place: a version 1 group keeps its `bbox`
 * and its coordinates become offsets from the box's lower corner in
 * physical units; a planar group (no `bbox`) is left as delivered.
 *
 * @param geodata the parsed document
 * @returns the same document, decoded
 */
export function decode(geodata: Geodata): Geodata {

    for (const group of geodata.groups ?? []) {

        const bbox = group.bbox;
        if (!bbox) continue;

        const resolution = group.resolution ?? 4096;
        const scale = [0, 1, 2].map(
            (axis) => (bbox[1][axis] - bbox[0][axis]) / resolution);

        for (const feature of group.points ?? [])
            for (const point of feature.points ?? [])
                dequantize(point, 0, scale);

        for (const feature of group.lines ?? [])
            for (const line of feature.lines ?? [])
                for (const point of line) dequantize(point, 0, scale);

        for (const feature of group.polygons ?? []) {

            const vertices = feature.vertices ?? [];
            for (let index = 0; index + 2 < vertices.length; index += 3)
                dequantize(vertices, index, scale);
        }

        delete group.resolution;
    }

    return geodata;
}


function dequantize(target: number[], offset: number, scale: number[]): void {

    for (let axis = 0; axis < 3; axis++)
        target[offset + axis] *= scale[axis];
}


/** A geodata document: delivered, or decoded by `decode`. */
export type Geodata = {
    version?: number;
    groups?: GeodataGroup[];
};


/**
 * A group. A version 1 group carries a 3D `bbox`; once decoded its
 * coordinates are physical offsets from `bbox[0]`, before that integers
 * against `resolution`. A planar (version 2) group carries no `bbox`: a
 * tiled layer's is quantized against its tile's extents, a monolithic
 * layer's carries navigation-SRS coordinates.
 */
export type GeodataGroup = {
    id?: string;
    bbox?: [number[], number[]];
    resolution?: number;
    points?: { points?: number[][] }[];
    lines?: { lines?: number[][][] }[];
    polygons?: { vertices?: number[] }[];
    heightcoding?: ([number, number, number] | null)[];
};
