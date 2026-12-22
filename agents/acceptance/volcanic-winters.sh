#!/usr/bin/env bash
# Volcanic winters: now and then a large eruption cools the planet, the climate recovers within a
# million years, and species die out in the cold, so that diversity no longer only creeps upwards.
#
# Exit 0: the feature works. Exit 1: it is missing. Exit 2: the check could not run.

report=$(cargo run --release --quiet -p sim-cli -- run --preset earth --seed 1 --level 3 --myr 45 --every 0.01 --json) || exit 2

verdict=$(jq -s '
  [.[].meanTemperature] as $t
  | [.[].livingSpecies] as $n
  # Colder by 1.5 K than 20,000 years before, and back within 0.5 K of that within a million years.
  | [range(2; $t | length)
      | select($t[. - 2] - $t[.] >= 1.5 and ($t[. + 1:. + 101] | max) >= $t[. - 2] - 0.5)] as $cold
  # Samples of one winter lie close together.
  | ([$cold | to_entries[] | select(.key == 0 or .value - $cold[.key - 1] > 50)] | length) as $winters
  # Largest fall of living species below their highest count so far, once there are 50.
  | (reduce $n[] as $x ({peak: 0, fall: 0};
      .peak = ([.peak, $x] | max)
      | if .peak >= 50 then .fall = ([.fall, 1 - $x / .peak] | max) else . end)
    | .fall) as $fall
  | {winters: $winters, speciesFall: $fall, ok: ($winters >= 2 and $fall >= 0.08)}
' <<<"$report") || exit 2

echo "$verdict"
jq -e '.ok' <<<"$verdict" >/dev/null || exit 1
