/*
 * worker-mvt.ts - decode a Mapbox vector tile into planar geodata
 */

import * as pbf from 'pbf';
import * as vectorTile from '@mapbox/vector-tile';


/**
 * Decodes a Mapbox vector tile into a version 2 geodata document of
 * planar tile groups: one group per MVT layer with the layer's extent
 * as resolution, integer coordinates in tile space with y turned to
 * grow upward, and properties as delivered. Polygon features are left
 * out until the client triangulates them.
 *
 * @param buffer the tile bytes
 * @returns the geodata document
 */
export function decode(buffer: ArrayBuffer): Geodata {

    const tile = new vectorTile.VectorTile(
        new pbf.PbfReader(new Uint8Array(buffer)));
    const groups: Group[] = [];

    for (const layer of Object.values(tile.layers)) {

        const group: Group = {
            id: layer.name,
            resolution: layer.extent,
            points: [],
            lines: [],
        };

        for (let index = 0; index < layer.length; index++) {

            const feature = layer.feature(index);
            const properties = { ...feature.properties };
            const paths = feature.loadGeometry().map((path) =>
                path.map((point) => [point.x, layer.extent - point.y]));

            if (feature.type === 1)
                group.points.push({ properties, points: paths[0] ?? [] });

            if (feature.type === 2)
                group.lines.push({ properties, lines: paths });
        }

        groups.push(group);
    }

    return { version: 2, groups };
}


type Properties = Record<string, number | string | boolean>;


type Group = {
    id: string;
    resolution: number;
    points: { properties: Properties; points: number[][] }[];
    lines: { properties: Properties; lines: number[][][] }[];
};


type Geodata = {
    version: 2;
    groups: Group[];
};
