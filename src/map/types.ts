/*
 * types.ts — transitional scaffolding, not a permanent home.
 *
 * This file has no legitimate long-term residents. Each type below
 * belongs to a feature module that is not yet typed and is parked here
 * only until that module can receive it. The file is expected to
 * disappear once the migration below lands.
 *
 * Do not add new residents. Domain-neutral type-level utilities also
 * get narrowly named modules rather than extending this catch-all.
 *
 * Parked group and its destination:
 *
 *   - Measure group — Lod, NodeInformation and its private Vec2/Vec3.
 *     Move into map/measure when that module is typed.
 */

import type MapSrs from './srs';


// Measure group (see file header).

/**
 * Level-of-detail hint for coordinate conversions and height sampling.
 * A higher value requests a finer terrain mesh.
 */
export type Lod = number;

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/**
 * Result of `MapMeasure.getNodeInformation()` for one spatial division
 * node.
 */
export type NodeInformation = {
    id: Vec3;
    height: number;
    srs: MapSrs;
    extents: {
        ll: Vec2;
        ur: Vec2;
    };
    physicalCorners: {
        ul: Vec3;
        ur: Vec3;
        lr: Vec3;
        ll: Vec3;
    };
    divisionNode: unknown;
    upVector: Vec3;
};
