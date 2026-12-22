# Backlog

Small features for the agent loop, one per session. Run one with

```
curl -H 'Content-Type: application/json' -d '{"item": "volcanic-winters"}' http://localhost:5174/backlog
```

Each heading is `slug: Title`. Whoever builds an item removes it from this list.

## seasons: Seasons that favour hardy species

Give every cell a yearly temperature swing that grows with latitude and with distance from liquid. A population suffers for the part of the swing outside its thermal niche. Presets set the axial tilt; a tidally locked world has none.

Seen in: mean `tempTolerance` rises towards the poles; an earth run with the tilt set to 0 ends with different `livingSpecies`.

## volcanic-winters: Volcanic winters

Rare large eruptions, drawn from the seeded random numbers, cool the world for some thousand years and add CO₂. Presets set the rate. Each one appears in the event log.

Seen in: `run --json` prints dips in `meanTemperature` that recover; a new event code `volcanicWinter`.

## sexual-selection: Mates choose colour

In large-bodied populations the hue gene drifts away from that of close relatives in the same cell, so that sister species stop looking alike. Hue costs nothing else.

Seen in: the spread of `hue` between species of one genus grows over an earth run; close-up creatures of related species are told apart by eye.

## reefs: Reefs

Light users above a size threshold in warm shallow liquid build reefs: a per-cell reef height that grows slowly, erodes, and raises the room for species of small bodies. New saved array, default 0.

Seen in: `meanRichness` of warm shallow cells goes up; reef cells show as a pale fringe on the globe.

## flier-migration: Fliers follow the food

Populations in the air send more of their spreading biomass to the neighbour with the most prey or light per competitor, instead of equal shares.

Seen in: species in the air occupy more cells after 50 Myr than before the change; their range overlay moves with the climate.

## soil: Soil builds up on land

Dead biomass on land leaves soil that raises the nutrients of the cell, up to a limit, and washes away with rain on steep ground. New saved array, default 0.

Seen in: `biomassByMedium[1]` keeps growing for several Myr after land is settled, instead of levelling off at once.

## fire: Wildfire

When the oxidant is plentiful, dry cells with a lot of land biomass burn: a share of it returns to the atmosphere at once. The chance rises steeply with the oxidant's partial pressure.

Seen in: the oxidant settles at a lower ceiling in long earth runs; grassland holds less biomass than forest at the same rainfall.

## island-dwarfs: Island dwarfs and giants

On land areas of a few cells, mutants closer to a middling body size take hold more easily, as large animals run out of food and small ones out of enemies.

Seen in: mean `logMass` of consumers on islands lies closer to the middle than on continents.

## dormancy: Spores wait out bad times

Small populations that would die out leave dormant biomass, which wakes when the cell's temperature returns to the niche. It decays over about 100,000 years. New saved array, default 0.

Seen in: `occupied` recovers faster after a large asteroid on the same seed.

## solar-brightening: The star grows brighter

The star's output rises by a preset-defined share per Gyr, about 8% for a Sun-like star and almost nothing for a red dwarf.

Seen in: `meanTemperature` without life drifts upwards over 200 Myr; weathering pulls the carbon gas down in response.

## record-holders: Record holders panel

A small panel lists the living species that are largest, oldest and most widespread, and highlights one on the globe when clicked.

Seen in: the page; a new Playwright spec finds three rows with names after a short run.
