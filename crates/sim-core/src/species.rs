//! The family tree: living species in a table indexed by handle, extinct ones in a pruned archive.

use serde::{Deserialize, Serialize};

use crate::{
    cause::{Cause, Decline},
    population::{Energy, Handle, Medium, Population, Traits, UNNAMED},
};

/// Extinct species kept for the tree of life. Reaching the limit prunes back to the lower number.
const ARCHIVE_LIMIT: usize = 4000;
const ARCHIVE_KEEP: usize = 3000;
/// Extinct species that lived shorter than this and left no descendants are forgotten at once.
const NOTABLE_YEARS: u64 = 1_000_000;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeciesRecord {
    pub id: u32,
    /// 0 for the founders.
    pub parent: u32,
    pub born_year: u64,
    pub died_year: Option<u64>,
    /// Why it died out; `None` while it lives, and if an older build did not record it.
    pub cause: Option<Cause>,
    pub energy: Energy,
    pub medium: Medium,
    /// Traits at the time the species was named.
    pub traits: Traits,
    /// Gt C, now and at its peak.
    pub biomass: f64,
    pub peak_biomass: f64,
    /// Cells occupied now.
    pub cells: u32,
}

#[derive(Clone, Default)]
pub struct SpeciesTable {
    /// By handle; `None` is free.
    pub living: Vec<Option<SpeciesRecord>>,
    pub extinct: Vec<SpeciesRecord>,
    pub next_id: u32,
    /// By handle.
    pub declines: Vec<Decline>,
    /// Species that ever died out, by [`Cause`], including those that were forgotten.
    pub extinctions: [u32; Cause::COUNT],
    /// Copy of the living species' traits for the parallel part of a step.
    pub origins: Vec<Traits>,
}

impl SpeciesTable {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            ..Default::default()
        }
    }

    pub fn get(&self, handle: Handle) -> &SpeciesRecord {
        self.living[handle as usize]
            .as_ref()
            .expect("populations refer to living species")
    }

    pub fn iter(&self) -> impl Iterator<Item = (Handle, &SpeciesRecord)> {
        self.living
            .iter()
            .enumerate()
            .filter_map(|(h, s)| Some((h as Handle, s.as_ref()?)))
    }

    pub fn count(&self) -> usize {
        self.iter().count()
    }

    pub fn id_of(&self, handle: Handle) -> u32 {
        self.get(handle).id
    }

    pub fn handle_of(&self, id: u32) -> Option<Handle> {
        self.iter().find(|(_, s)| s.id == id).map(|(h, _)| h)
    }

    /// Names a species after its first population, with `biomass` in Gt C. `None` when every handle
    /// is taken.
    pub fn add(
        &mut self,
        parent: u32,
        year: u64,
        first: &Population,
        biomass: f64,
    ) -> Option<Handle> {
        let handle = self
            .living
            .iter()
            .position(Option::is_none)
            .unwrap_or(self.living.len());
        if handle >= UNNAMED as usize {
            return None;
        }
        if handle == self.living.len() {
            self.living.push(None);
            self.origins.push(first.traits);
            self.declines.push(Decline::default());
        }
        let record = SpeciesRecord {
            id: self.next_id,
            parent,
            born_year: year,
            died_year: None,
            cause: None,
            energy: first.energy,
            medium: first.medium,
            traits: first.traits,
            biomass,
            peak_biomass: biomass,
            cells: 1,
        };
        self.next_id += 1;
        self.origins[handle] = first.traits;
        self.declines[handle] = Decline::default();
        self.living[handle] = Some(record);
        Some(handle as Handle)
    }

    /// Records each species' biomass (Gt C) and range, and retires those that are gone.
    pub fn census(&mut self, year: u64, biomass: &[f64], cells: &[u32]) {
        for (h, slot) in self.living.iter_mut().enumerate() {
            let Some(species) = slot else { continue };
            let decline = &mut self.declines[h];
            decline.census(species.cells, cells[h]);
            species.biomass = biomass[h];
            species.cells = cells[h];
            species.peak_biomass = species.peak_biomass.max(biomass[h]);
            if cells[h] == 0 {
                species.died_year = Some(year);
                species.cause = decline.cause();
                if let Some(cause) = species.cause {
                    self.extinctions[cause as usize] += 1;
                }
                let species = slot.take().expect("checked above");
                self.extinct.push(species);
            }
        }
        self.forget_unremarkable(year);
        if self.extinct.len() > ARCHIVE_LIMIT {
            self.prune();
        }
    }

    fn forget_unremarkable(&mut self, year: u64) {
        let is_parent = self.parents();
        let forgettable = |s: &SpeciesRecord| {
            s.died_year == Some(year)
                && year - s.born_year < NOTABLE_YEARS
                && is_parent.binary_search(&s.id).is_err()
        };
        self.extinct.retain(|s| !forgettable(s));
    }

    fn parents(&self) -> Vec<u32> {
        let mut parents: Vec<u32> = self
            .iter()
            .map(|(_, s)| s.parent)
            .chain(self.extinct.iter().map(|s| s.parent))
            .collect();
        parents.sort_unstable();
        parents.dedup();
        parents
    }

    /// Drops the extinct species that mattered least and links their children to the grandparent.
    fn prune(&mut self) {
        let mut order: Vec<usize> = (0..self.extinct.len()).collect();
        let weight = |s: &SpeciesRecord| {
            (s.died_year.unwrap_or(s.born_year) - s.born_year) as f64
                * crate::math::log10(1.0 + s.peak_biomass * 1e6)
        };
        order.sort_by(|&a, &b| {
            let (a, b) = (&self.extinct[a], &self.extinct[b]);
            weight(b).total_cmp(&weight(a)).then(a.id.cmp(&b.id))
        });
        let mut dropped: Vec<(u32, u32)> = order[ARCHIVE_KEEP..]
            .iter()
            .map(|&i| (self.extinct[i].id, self.extinct[i].parent))
            .collect();
        dropped.sort_unstable();
        let find = |id: u32| {
            dropped
                .binary_search_by_key(&id, |d| d.0)
                .ok()
                .map(|i| dropped[i].1)
        };
        // Parents have smaller ids than their children, so this ends.
        let survivor = |mut id: u32| {
            while let Some(parent) = find(id) {
                id = parent;
            }
            id
        };
        self.extinct.retain(|s| find(s.id).is_none());
        for species in self
            .extinct
            .iter_mut()
            .chain(self.living.iter_mut().flatten())
        {
            species.parent = survivor(species.parent);
        }
    }
}
