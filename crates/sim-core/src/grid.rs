//! Geodesic sphere: the vertices of a subdivided icosahedron, each one a hexagonal cell
//! (twelve are pentagons). Level 5 has 10,242 cells.

use std::collections::HashMap;

use crate::math::{asinf, atan2f};

pub struct Grid {
    pub level: u32,
    /// Unit vectors; the rotation axis is +y.
    pub positions: Vec<[f32; 3]>,
    /// In order around the cell. Pentagons repeat their own index last.
    pub neighbours: Vec<[u32; 6]>,
}

impl Grid {
    pub const LEVELS: std::ops::RangeInclusive<u32> = 1..=7;

    pub fn new(level: u32) -> Self {
        assert!(Self::LEVELS.contains(&level), "grid level {level}");
        let (points, faces) = in_face_order(subdivided_icosahedron(level));
        let neighbours = ordered_neighbours(points.len(), &faces);
        let positions = points.iter().map(|p| p.map(|x| x as f32)).collect();
        Self {
            level,
            positions,
            neighbours,
        }
    }

    pub fn len(&self) -> usize {
        self.positions.len()
    }

    pub fn is_empty(&self) -> bool {
        self.positions.is_empty()
    }

    /// Neighbours without a pentagon's repeated entry.
    pub fn around(&self, cell: usize) -> impl Iterator<Item = usize> + '_ {
        self.neighbours[cell]
            .iter()
            .map(|&n| n as usize)
            .filter(move |&n| n != cell)
    }

    /// (latitude, longitude) in degrees.
    pub fn lat_lon(&self, cell: usize) -> (f32, f32) {
        let [x, y, z] = self.positions[cell];
        (asinf(y).to_degrees(), atan2f(z, x).to_degrees())
    }

    pub fn dot(&self, a: usize, b: usize) -> f32 {
        let (p, q) = (self.positions[a], self.positions[b]);
        p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
    }
}

type Point = [f64; 3];

fn normalise([x, y, z]: Point) -> Point {
    let length = (x * x + y * y + z * z).sqrt();
    [x / length, y / length, z / length]
}

fn subdivided_icosahedron(level: u32) -> (Vec<Point>, Vec<[u32; 3]>) {
    let g = (1.0 + 5.0f64.sqrt()) / 2.0;
    let mut points: Vec<Point> = [
        [-1.0, g, 0.0],
        [1.0, g, 0.0],
        [-1.0, -g, 0.0],
        [1.0, -g, 0.0],
        [0.0, -1.0, g],
        [0.0, 1.0, g],
        [0.0, -1.0, -g],
        [0.0, 1.0, -g],
        [g, 0.0, -1.0],
        [g, 0.0, 1.0],
        [-g, 0.0, -1.0],
        [-g, 0.0, 1.0],
    ]
    .map(normalise)
    .to_vec();
    let mut faces: Vec<[u32; 3]> = vec![
        [0, 11, 5],
        [0, 5, 1],
        [0, 1, 7],
        [0, 7, 10],
        [0, 10, 11],
        [1, 5, 9],
        [5, 11, 4],
        [11, 10, 2],
        [10, 7, 6],
        [7, 1, 8],
        [3, 9, 4],
        [3, 4, 2],
        [3, 2, 6],
        [3, 6, 8],
        [3, 8, 9],
        [4, 9, 5],
        [2, 4, 11],
        [6, 2, 10],
        [8, 6, 7],
        [9, 8, 1],
    ];
    for _ in 0..level {
        let mut middles = HashMap::new();
        let mut middle = |a: u32, b: u32, points: &mut Vec<Point>| {
            *middles.entry((a.min(b), a.max(b))).or_insert_with(|| {
                let (p, q) = (points[a as usize], points[b as usize]);
                points.push(normalise([p[0] + q[0], p[1] + q[1], p[2] + q[2]]));
                points.len() as u32 - 1
            })
        };
        let mut next = Vec::with_capacity(faces.len() * 4);
        for [a, b, c] in faces {
            let ab = middle(a, b, &mut points);
            let bc = middle(b, c, &mut points);
            let ca = middle(c, a, &mut points);
            next.extend([[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]);
        }
        faces = next;
    }
    (points, faces)
}

/// Renumbers the points in the order the faces use them. Faces are listed patch by patch, so
/// neighbouring cells end up close to each other in memory.
fn in_face_order((points, mut faces): (Vec<Point>, Vec<[u32; 3]>)) -> (Vec<Point>, Vec<[u32; 3]>) {
    let mut new_index = vec![u32::MAX; points.len()];
    let mut ordered = Vec::with_capacity(points.len());
    for corner in faces.iter_mut().flatten() {
        let old = *corner as usize;
        if new_index[old] == u32::MAX {
            new_index[old] = ordered.len() as u32;
            ordered.push(points[old]);
        }
        *corner = new_index[old];
    }
    (ordered, faces)
}

fn ordered_neighbours(cells: usize, faces: &[[u32; 3]]) -> Vec<[u32; 6]> {
    // For each cell, the edges of its faces that do not touch it: walking them gives the ring.
    let mut edges = vec![Vec::with_capacity(6); cells];
    for &[a, b, c] in faces {
        edges[a as usize].push((b, c));
        edges[b as usize].push((c, a));
        edges[c as usize].push((a, b));
    }
    edges
        .iter()
        .enumerate()
        .map(|(cell, edges)| {
            let mut ring = [cell as u32; 6];
            let mut at = edges[0].0;
            for slot in ring.iter_mut().take(edges.len()) {
                *slot = at;
                at = edges
                    .iter()
                    .find(|edge| edge.0 == at)
                    .expect("faces around a cell form a ring")
                    .1;
            }
            ring
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_is_a_closed_symmetric_mesh() {
        let grid = Grid::new(3);
        assert_eq!(grid.len(), 642);
        let mut pentagons = 0;
        for cell in 0..grid.len() {
            let around: Vec<_> = grid.around(cell).collect();
            pentagons += usize::from(around.len() == 5);
            for &n in &around {
                assert!(grid.around(n).any(|back| back == cell), "{cell} <-> {n}");
                assert!(grid.dot(cell, n) > 0.97);
            }
        }
        assert_eq!(pentagons, 12);
        assert_eq!(Grid::new(5).len(), 10_242);
    }
}
