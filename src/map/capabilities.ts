/*
 * capabilities.ts - the client capabilities advertised to the tileserver
 */

import * as viewerConfig from '../viewer-config';


/**
 * Returns the query string that advertises this client's capabilities on
 * a layer document request, or an empty string when there is nothing to
 * advertise. The tileserver answers with tile URLs tailored to the set.
 *
 * The names are sorted so the string is the same for every client with
 * the same capabilities: it is part of the CDN cache key.
 *
 * @param config viewer configuration
 * @returns `?caps=<name>,<name>...` or `''`
 */
export function capsQuery(config: viewerConfig.ViewerConfig): string {

    const caps: string[] = [];

    // heightcoding.client: the elevation store heightcodes delivered
    // geodata, so the tileserver serves planar tiles
    if (config.mapHeightcoding === 'store') caps.push('heightcoding.client');

    if (caps.length === 0) return '';
    return '?caps=' + caps.sort().join(',');
}
