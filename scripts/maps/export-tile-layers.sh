#!/usr/bin/env bash
# Export the layers the launch-region map needs, as GeoJSON sequence, for the PMTiles builder.
#
# This is the ONLY part of the tile pipeline that needs osmium, so it runs in a throwaway Debian
# container (Alpine does not package osmium-tool, and the repository has no other reason to build it).
# Everything after it — projection, clipping, encoding, the archive — is Node, on the host.
#
# WHY these layers (and why not buildings): the PWA's map places a pin and follows a provider, so it
# needs the roads a driver orients by and the places a map names. Buildings are ~90% of the region's
# geometry and would make the archive an order of magnitude larger for geometry nobody reads.
#
# USAGE: bash scripts/maps/export-tile-layers.sh
# REQUIRES: data/maps/region.osm.pbf (pnpm maps:download) and Docker.
# Export the layers the launch-region map needs, as GeoJSON sequence, for the PMTiles builder.
#
# Two filters, deliberately narrow:
#   - highway ways          : the roads the map draws and the driver orients by
#   - place nodes           : city / town / village / suburb labels
#   - motorway_junction     : exits, which is how an A1 user finds their interchange
#   - amenity=fuel          : fuel stations, which the objective names as a destination source
#
# The region extract is already bbox-clipped by scripts/maps/download-region.sh, so this filters by
# tag only. `osmium tags-filter w/... r/...` keeps the matching elements; osmium export then writes
# GeoJSON sequence (RFC 8142: records separated by an ASCII RS).
set -e
apt-get update -qq >/dev/null 2>&1
apt-get install -y --no-install-recommends osmium-tool >/dev/null 2>&1

mkdir -p /out
osmium tags-filter /data/region.osm.pbf \
  w/highway=primary,motorway,trunk,secondary,tertiary,residential,unclassified,service,motorway_link,trunk_link,primary_link,secondary_link,tertiary_link,living_street,pedestrian,track,path \
  n/place=city,town,village,hamlet,suburb,neighbourhood,isolated_dwelling \
  n/highway=motorway_junction \
  n/amenity=fuel \
  -o /out/tile-layers.osm.pbf --overwrite

osmium export /out/tile-layers.osm.pbf -o /out/tile-layers.geojsonseq --overwrite -f geojsonseq
echo "tile-layers: $(wc -l < /out/tile-layers.geojsonseq) records"
echo "--- geometry types ---"
node -e "
const fs=require('node:fs');
const recs=fs.readFileSync('/out/tile-layers.geojsonseq','utf8').split('\u001e').flatMap(c=>c.split('\n')).map(s=>s.trim()).filter(Boolean).map(l=>JSON.parse(l));
const by={};
for (const r of recs){ by[r.geometry?.type]=(by[r.geometry?.type]??0)+1; }
console.log(JSON.stringify(by));
const highways={};
for (const r of recs){ const h=r.properties?.highway; if(h) highways[h]=(highways[h]??0)+1; }
console.log('highway kinds:', JSON.stringify(highways));
const places={};
for (const r of recs){ const p=r.properties?.place; if(p) places[p]=(places[p]??0)+1; }
console.log('place kinds:', JSON.stringify(places));
console.log('fuel stations:', recs.filter(r=>r.properties?.amenity==='fuel').length);
console.log('motorway junctions:', recs.filter(r=>r.properties?.highway==='motorway_junction').length);
"
