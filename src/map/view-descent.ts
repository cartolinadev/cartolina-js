/*
 * view-descent.ts - the descent of a pass that follows the view
 */

import type MapCamera from './camera';
import type MapSurfaceTile from './surface-tile';
import type MapMetanode from './metanode';
import type { TerrainDescent } from './draw-traversal';
import type { vec3 } from '../utils/math';


/**
 * The descent of the passes that draw what the selection camera sees:
 * a tile is culled when its box lies outside the frustum, finer tiles
 * are wanted while the tile's texel size exceeds the fit, and loading
 * is one switch for the whole pass.
 *
 * `wantsFiner` reads the tile's texel size, which the traversal updates
 * for every tile that passes the cull.
 */
export class ViewDescent implements TerrainDescent {

    /**
     * @param selection the camera tiles are culled and sized against
     * @param texelSizeFit the texel size at which a tile fits the view
     * @param loads whether the pass may request tile resources
     */
    constructor(selection: MapCamera, texelSizeFit: number, loads: boolean) {

        this.eye = selection.geometry.eye;
        this.texelSizeFit = texelSizeFit;
        this.loads = loads;
    }

    culled(tile: MapSurfaceTile, node: MapMetanode): boolean {

        return !tile.bboxVisible(tile.id, this.eye, node);
    }

    /**
     * Geometry-bearing nodes use measured screen-space error. Geometry-less
     * nodes use the structural estimate against a fraction of the normal fit
     * threshold. A zero brake makes that threshold zero, so structural descent
     * remains unbounded.
     */
    wantsFiner(tile: MapSurfaceTile, _node: MapMetanode): boolean {

        if (tile.texelSize !== Infinity)
            return tile.texelSize > this.texelSizeFit;

        const brake = tile.map.config.mapStructuralDescentBrake;
        return tile.fallbackTexelSize > this.texelSizeFit * brake;
    }

    mayLoad(_tile: MapSurfaceTile): boolean {

        return this.loads;
    }

    private readonly eye: vec3;
    private readonly texelSizeFit: number;
    private readonly loads: boolean;
}

export default ViewDescent;
